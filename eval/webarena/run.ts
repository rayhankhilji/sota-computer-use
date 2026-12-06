/**
 * WebArena-Verified runner (ServiceNow's audited release of WebArena).
 *
 *   # sites run as local Docker containers; the dataset and prompts come from the official package/repo
 *   npx tsx eval/webarena/run.ts --tasks-file hard.json --prompts-dir <webarena-verified>/examples/prompts \
 *       --sites shopping_admin,reddit,shopping --run wav-hard
 *
 * Per task:
 *   - the site is reset to its pristine image whenever the previous task sent a state-changing request;
 *   - the agent gets the official prompt (examples/prompts/<sites>.md) with the task's intent and start URLs;
 *   - the browser records a HAR; the agent's final JSON goes to agent_response.json;
 *   - the official evaluator (`webarena-verified eval-tasks`) scores it: deterministic, no LLM judge.
 * Finished tasks are skipped on re-run, so a crashed run resumes.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { SkillLibrary } from "../../src/compiler/library.js";
import { ClaudeExtractor, ClaudePolicy } from "../../src/policy/claude.js";
import { Runtime } from "../../src/runtime.js";
import { BrowserSubstrate } from "../../src/substrate/browser.js";
import { ClaudeComputerUseAgent } from "../agents/claude-computer-use.js";
import { LIVE_SETTLE } from "../agents/scu.js";

const exec = promisify(execFile);

const { values: a } = parseArgs({
  options: {
    "tasks-file": { type: "string" },
    "prompts-dir": { type: "string" },
    evaluator: { type: "string", default: "webarena-verified" },
    sites: { type: "string", default: "shopping_admin,reddit,shopping" },
    ids: { type: "string" },
    limit: { type: "string" },
    run: { type: "string", default: "wav" },
    agent: { type: "string", default: "scu" },
    model: { type: "string", default: "claude-opus-5-5" },
    effort: { type: "string", default: "medium" },
    "max-turns": { type: "string", default: "50" },
    "deadline-min": { type: "string", default: "15" },
    "no-reset": { type: "boolean", default: false },
    /** v1 behaviour: no write receipts and no final review. */
    plain: { type: "boolean", default: false },
  },
});

interface Site {
  key: string;
  placeholder: string;
  image: string;
  container: string;
  ports: string[];
  base: string;
  health: string;
  headers: Record<string, string>;
}

/** Local test instances only: these are the benchmark's published demo credentials. */
const SITES: Record<string, Site> = {
  shopping_admin: {
    key: "shopping_admin",
    placeholder: "__SHOPPING_ADMIN__",
    image: "am1n3e/webarena-verified-shopping_admin",
    container: "wa-shopping_admin",
    ports: ["7780:80", "7781:8877"],
    base: "http://localhost:7780/admin",
    health: "http://localhost:7780/",
    headers: { "X-M2-Admin-Auto-Login": "admin:admin1234" },
  },
  shopping: {
    key: "shopping",
    placeholder: "__SHOPPING__",
    image: "am1n3e/webarena-verified-shopping",
    container: "wa-shopping",
    ports: ["7770:80", "7771:8877"],
    base: "http://localhost:7770",
    health: "http://localhost:7770/customer/account/login",
    headers: { "X-M2-Customer-Auto-Login": "emma.lopez@gmail.com:Password.123" },
  },
  reddit: {
    key: "reddit",
    placeholder: "__REDDIT__",
    image: "am1n3e/webarena-verified-reddit",
    container: "wa-reddit",
    ports: ["9999:80", "9998:8877"],
    base: "http://localhost:9999",
    health: "http://localhost:9999/login",
    headers: { "X-Postmill-Auto-Login": "MarvelsGrantMan136:test1234" },
  },
};

interface WaTask {
  task_id: number;
  sites: string[];
  start_urls: string[];
  intent: string;
  intent_template_id: number;
  eval: { expected?: { task_type?: string } }[];
}

const RUNS_DIR = new URL("../.runs/", import.meta.url).pathname;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function exists(p: string) {
  return stat(p).then(
    () => true,
    () => false,
  );
}

async function healthy(site: Site): Promise<boolean> {
  try {
    const r = await fetch(site.health, { headers: site.headers, redirect: "manual", signal: AbortSignal.timeout(10000) });
    return r.status < 500;
  } catch {
    return false;
  }
}

/** Recreate the container from its image: a pristine site. */
async function reset(site: Site): Promise<number> {
  const t0 = performance.now();
  await exec("docker", ["rm", "-f", site.container]).catch(() => {});
  await exec("docker", ["run", "-d", "--name", site.container, ...site.ports.flatMap((p) => ["-p", p]), site.image]);
  // This kernel has no IPv6: drop nginx's [::] listeners, then (re)start nginx.
  for (let i = 0; i < 30; i++) {
    const r = await exec("docker", ["exec", site.container, "sh", "-c",
      'f=$(grep -rl "listen \\[::\\]" /etc/nginx/ 2>/dev/null); for x in $f; do sed -i "/listen \\[::\\]/d" $x; done; ' +
      "supervisorctl start nginx 2>/dev/null || supervisorctl -s unix:///run/supervisord.sock start nginx 2>/dev/null || true"]).catch(() => undefined);
    if (r) break;
    await sleep(1000);
  }
  for (let i = 0; i < 180; i++) {
    if (await healthy(site)) {
      await sleep(3000);
      return performance.now() - t0;
    }
    if (i % 20 === 19) {
      await exec("docker", ["exec", site.container, "sh", "-c", "supervisorctl start nginx 2>/dev/null || true"]).catch(() => {});
    }
    await sleep(2000);
  }
  throw new Error(`site ${site.key} did not come up`);
}

/** One review before the answer is accepted: what was actually written, and the answer's form. */
function finalReview(writes: string[]): string {
  return [
    "REVIEW BEFORE FINISHING (once). Write requests this task sent to the server:",
    writes.length ? writes.slice(-25).join("\n") : "NONE: no form was submitted and nothing was saved.",
    "",
    "- If the task asked for a change: check that the list above contains it, on the right record, with exactly the requested values (no empty or leftover fields), and that the page now shows it. If it is missing or wrong, make it now through the page's own form, then answer.",
    "- If the task asked for information: check that values are copied exactly as shown, in full; that only what was asked is returned; that the list is complete (every page, every match) and has no accidental duplicates; and that a search with no match is reported as NOT_FOUND_ERROR, not SUCCESS with empty data.",
    "- If the task cannot or must not be done, say so with the matching error status.",
    "Then give your final answer again (same format).",
  ].join("\n");
}

/** Render the official prompt template for a task (the Jinja loop over start URLs, done by hand). */
function renderPrompt(template: string, task: WaTask): string {
  const urls = task.start_urls.map((u) => {
    for (const s of Object.values(SITES)) if (u.startsWith(s.placeholder)) return s.base + u.slice(s.placeholder.length);
    return u;
  });
  return template
    .replace(/\{%\s*for start_url in START_URLS\s*%\}[\s\S]*?\{%\s*endfor\s*%\}/, urls.map((u) => `  - ${u}`).join("\n"))
    .replace("{{INTENT}}", task.intent);
}

/** The agent's final answer, as the JSON object the evaluator expects. */
function parseResponse(answer: string): unknown {
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s);
      return v && typeof v === "object" && ("task_type" in v || "performed_operation" in v) ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const direct = tryParse(answer.trim());
  if (direct) return direct;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(answer);
  if (fenced && tryParse(fenced[1]!)) return tryParse(fenced[1]!);
  // The last balanced {...} block that parses.
  for (let end = answer.lastIndexOf("}"); end >= 0; end = answer.lastIndexOf("}", end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (answer[i] === "}") depth++;
      else if (answer[i] === "{" && --depth === 0) {
        const v = tryParse(answer.slice(i, end + 1));
        if (v) return v;
        break;
      }
    }
  }
  return { task_type: "RETRIEVE", status: "UNKNOWN_ERROR", retrieved_data: null, error_details: `unparseable final answer: ${answer.slice(0, 500)}` };
}

/** Did the agent send anything that could change server state? */
async function wroteState(harPath: string, sites: Site[]): Promise<boolean> {
  try {
    const har = JSON.parse(await readFile(harPath, "utf8")) as { log: { entries: { request: { method: string; url: string } }[] } };
    const hosts = sites.map((s) => new URL(s.base).host);
    return har.log.entries.some((e) => e.request.method !== "GET" && e.request.method !== "HEAD" && hosts.includes(new URL(e.request.url).host));
  } catch {
    return true;
  }
}

const GOAL_SUFFIX = "\n\nWhen you are finished, call done with exactly the final response JSON as the answer.";

const startUrlOf = (task: WaTask, sites: Site[]) => {
  const start = task.start_urls[0]!;
  for (const s of sites) if (start.startsWith(s.placeholder)) return s.base + start.slice(s.placeholder.length);
  return start;
};

/** Baseline: Claude's computer use toolset (screenshots + coordinates), same prompt, headers and HAR. */
async function runTaskCU(task: WaTask, sites: Site[], template: string, outDir: string) {
  await mkdir(outDir, { recursive: true });
  const har = join(outDir, "network.har");
  const headers = Object.assign({}, ...sites.map((s) => s.headers)) as Record<string, string>;
  const t0 = performance.now();
  const res = await new ClaudeComputerUseAgent().run(
    { id: String(task.task_id), site: sites[0]!.key, question: `${renderPrompt(template, task)}\n\nWhen you are finished, reply with exactly the final response JSON.`, startUrl: startUrlOf(task, sites) },
    {
      outDir,
      deadlineMs: Number(a["deadline-min"]) * 60_000,
      maxTurns: Number(a["max-turns"]),
      model: a.model!,
      effort: a.effort as "medium",
      contextOptions: { extraHTTPHeaders: headers, recordHar: { path: har, content: "embed" } },
    },
  );
  const r = { success: res.answer !== null, result: res.answer ?? res.error ?? "no answer", turns: res.turns, actions: res.actions, usage: res.usage, costUSD: res.costUSD, history: res.history };
  const response = r.success ? parseResponse(r.result) : { task_type: "RETRIEVE", status: "UNKNOWN_ERROR", retrieved_data: null, error_details: `agent did not finish: ${r.result.slice(0, 300)}` };
  await writeFile(join(outDir, "agent_response.json"), JSON.stringify(response, null, 2));
  await writeFile(join(outDir, "run.json"), JSON.stringify({ taskId: task.task_id, ...r, answer: r.result, wallMs: performance.now() - t0 }, null, 2));
  return { r, har };
}

async function runTask(task: WaTask, sites: Site[], template: string, outDir: string) {
  if (a.agent === "claude-computer-use") return runTaskCU(task, sites, template, outDir);
  await mkdir(outDir, { recursive: true });
  const har = join(outDir, "network.har");
  const headers = Object.assign({}, ...sites.map((s) => s.headers)) as Record<string, string>;
  const sub = new BrowserSubstrate({
    settle: LIVE_SETTLE,
    contextOptions: { extraHTTPHeaders: headers, recordHar: { path: har, content: "embed" } },
  });
  const libDir = await mkdtemp(join(tmpdir(), "scu-wa-"));
  const t0 = performance.now();
  await sub.launch();
  let r;
  try {
    const rt = new Runtime(sub, new SkillLibrary(libDir), () => new ClaudePolicy({ model: a.model, effort: a.effort as "medium" }), new ClaudeExtractor({ model: a.model }), {
      compile: false,
      maxTurns: Number(a["max-turns"]),
      deadlineMs: Number(a["deadline-min"]) * 60_000,
      writeReceipts: !a.plain,
      doneGate: a.plain ? undefined : async (_result, st) => (st.reviews ? undefined : finalReview(st.writes)),
    });
    r = await rt.run({ template: renderPrompt(template, task) + GOAL_SUFFIX, params: {}, startUrl: startUrlOf(task, sites) });
  } finally {
    await sub.close().catch(() => {});
    await rm(libDir, { recursive: true, force: true });
  }
  const response = r.success ? parseResponse(r.result) : { task_type: "RETRIEVE", status: "UNKNOWN_ERROR", retrieved_data: null, error_details: `agent did not finish: ${r.result.slice(0, 300)}` };
  await writeFile(join(outDir, "agent_response.json"), JSON.stringify(response, null, 2));
  await writeFile(
    join(outDir, "run.json"),
    JSON.stringify({ taskId: task.task_id, success: r.success, answer: r.result, turns: r.turns, actions: r.actions, usage: r.usage, costUSD: r.costUSD, wallMs: performance.now() - t0, history: r.history }, null, 2),
  );
  return { r, har };
}

async function evaluate(runDir: string, configPath: string, id: number): Promise<{ score: number; status: string } | undefined> {
  await exec(a.evaluator!, ["eval-tasks", "--task-ids", String(id), "--output-dir", runDir, "--config", configPath], { maxBuffer: 64 << 20 }).catch((e) => {
    console.error(`evaluator error on ${id}: ${String(e.stderr ?? e).slice(-400)}`);
  });
  try {
    return JSON.parse(await readFile(join(runDir, String(id), "eval_result.json"), "utf8"));
  } catch {
    return undefined;
  }
}

process.on("unhandledRejection", (e) => console.error("unhandled rejection (ignored):", e instanceof Error ? e.message : e));

async function main() {
  const tasksAll = JSON.parse(await readFile(a["tasks-file"]!, "utf8")) as WaTask[];
  const enabled = new Set(a.sites!.split(","));
  let tasks = tasksAll.filter((t) => t.sites.every((s) => enabled.has(s)));
  if (a.ids) {
    const ids = new Set(a.ids.split(",").map(Number));
    tasks = tasks.filter((t) => ids.has(t.task_id));
  }
  if (a.limit) tasks = tasks.slice(0, Number(a.limit));

  const runDir = join(RUNS_DIR, a.run!);
  await mkdir(runDir, { recursive: true });
  const configPath = join(runDir, "config.json");
  const envs: Record<string, unknown> = {};
  for (const s of Object.values(SITES)) {
    envs[s.placeholder] = { urls: [s.base], active_url_idx: 0, credentials: { username: s.headers[Object.keys(s.headers)[0]!]!.split(":")[0], password: s.headers[Object.keys(s.headers)[0]!]!.split(":")[1] } };
  }
  await writeFile(configPath, JSON.stringify({ environments: envs }, null, 2));
  await writeFile(join(runDir, "run-config.json"), JSON.stringify({ ...a, taskIds: tasks.map((t) => t.task_id), startedAt: new Date().toISOString() }, null, 2));

  // Single-site tasks run per site in parallel; multi-site tasks afterwards, one at a time.
  const groups = new Map<string, WaTask[]>();
  for (const t of tasks) {
    const k = [...t.sites].sort().join("+");
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  console.log(`${tasks.length} tasks: ${[...groups].map(([k, v]) => `${k} ${v.length}`).join(", ")} -> ${runDir}`);

  const dirty = new Set<string>(a["no-reset"] ? [] : Object.keys(SITES).filter((k) => enabled.has(k)));
  const ensure = async (sites: Site[]) => {
    for (const s of sites) {
      if (dirty.has(s.key) || !(await healthy(s))) {
        const ms = await reset(s);
        console.log(`  reset ${s.key} in ${(ms / 1000).toFixed(0)}s`);
        dirty.delete(s.key);
      }
    }
  };

  let done = 0;
  let passed = 0;
  let cost = 0;
  const runGroup = async (key: string, list: WaTask[]) => {
    const sites = key.split("+").map((k) => SITES[k]!);
    const template = await readFile(join(a["prompts-dir"]!, `${key.split("+").sort().join("-")}.md`), "utf8");
    for (const task of list) {
      const outDir = join(runDir, String(task.task_id));
      let ev = (await exists(join(outDir, "eval_result.json"))) ? JSON.parse(await readFile(join(outDir, "eval_result.json"), "utf8")) : undefined;
      let note = "cached";
      let runInfo: { costUSD?: number; wallMs?: number; turns?: number } = {};
      if (!ev) {
        await rm(outDir, { recursive: true, force: true });
        await ensure(sites);
        try {
          const { r, har } = await runTask(task, sites, template, outDir);
          if (await wroteState(har, sites)) sites.forEach((s) => dirty.add(s.key));
          note = r.success ? "" : `(${r.result.slice(0, 70)})`;
        } catch (e) {
          note = `harness: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120);
          sites.forEach((s) => dirty.add(s.key));
          await mkdir(outDir, { recursive: true });
          await writeFile(join(outDir, "agent_response.json"), JSON.stringify({ task_type: "RETRIEVE", status: "UNKNOWN_ERROR", retrieved_data: null, error_details: note }));
        }
        ev = await evaluate(runDir, configPath, task.task_id);
        // Keep the trace small: drop static assets the evaluator ignores.
        await exec(a.evaluator!, ["trim-network-logs", "--input", join(outDir, "network.har"), "--output", join(outDir, "network.har")]).catch(() => {});
      }
      runInfo = await readFile(join(outDir, "run.json"), "utf8").then(JSON.parse, () => ({}));
      done++;
      if (ev?.score === 1) passed++;
      cost += runInfo.costUSD ?? 0;
      const type = task.eval[0]?.expected?.task_type ?? "?";
      console.log(
        `[${done}/${tasks.length}] ${key.padEnd(15)} #${String(task.task_id).padEnd(4)} ${type.padEnd(8)} ${ev?.score === 1 ? "PASS" : "fail"}  ` +
          `$${(runInfo.costUSD ?? 0).toFixed(3)} ${((runInfo.wallMs ?? 0) / 1000).toFixed(0)}s turns=${runInfo.turns ?? 0}  ` +
          `running ${passed}/${done} = ${((100 * passed) / done).toFixed(1)}%  $${cost.toFixed(2)}  ${note}`,
      );
    }
  };

  const single = [...groups].filter(([k]) => !k.includes("+"));
  const multi = [...groups].filter(([k]) => k.includes("+"));
  await Promise.all(single.map(([k, v]) => runGroup(k, v)));
  for (const [k, v] of multi) await runGroup(k, v);
  console.log(`\ndone: ${passed}/${done} = ${((100 * passed) / Math.max(1, done)).toFixed(1)}%, model cost $${cost.toFixed(2)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
