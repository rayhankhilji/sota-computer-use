/**
 * Odysseys2: 100 long-horizon live-web tasks graded item by item against
 * rubrics (982 items).
 *
 *   npx tsx eval/odysseys/run.ts --run ody-dev --split dev
 *   npx tsx eval/odysseys/run.ts --run ody-test --split test --budget 4
 *   npx tsx eval/odysseys/run.ts --run ody-test --judge-only
 *
 * The release ships the task text, rubrics, the judge's exact system prompt and
 * the scoring policy, but no runner and no evidence builder. This file is our
 * runner and evidence builder; see docs/BENCHMARKS.md for what differs from
 * the published setup (notably the judge model).
 *
 * Splits are fixed by a seeded shuffle before any run: `dev` tasks are for
 * tuning the harness, `test` tasks (stratified by category) are run once.
 */
import Anthropic from "@anthropic-ai/sdk";
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SkillLibrary } from "../../src/compiler/library.js";
import { ClaudeExtractor, ClaudePolicy, type Effort } from "../../src/policy/claude.js";
import { Runtime, type TraceEntry } from "../../src/runtime.js";
import { BrowserSubstrate } from "../../src/substrate/browser.js";
import { Fleet } from "../../src/tools/fleet.js";
import { ToolHost } from "../../src/tools/host.js";
import { Workspace } from "../../src/tools/workspace.js";
import { costUSD, type Usage } from "../../src/types.js";
import { BrowserEnv } from "../agents/browser-env.js";
import { AUTONOMY, USER_AGENT, today } from "../agents/common.js";
import { LIVE_SETTLE } from "../agents/scu.js";

const { values: a } = parseArgs({
  options: {
    run: { type: "string", default: "ody" },
    split: { type: "string" },
    tasks: { type: "string" },
    data: { type: "string", default: process.env.ODY2_DIR ?? "/tmp/claude-0/s/020997400364/scratchpad/ody2" },
    model: { type: "string", default: "claude-opus-5-5" },
    effort: { type: "string", default: "high" },
    budget: { type: "string", default: "6" },
    minutes: { type: "string", default: "60" },
    "max-turns": { type: "string", default: "300" },
    "judge-model": { type: "string", default: "claude-opus-5-5" },
    "judge-only": { type: "boolean", default: false },
    "no-judge": { type: "boolean", default: false },
    "list-splits": { type: "boolean", default: false },
  },
});

interface RubricItem {
  id: string;
  name: string;
  requirement: string;
  weight: number;
}
interface OdyTask {
  id: string;
  title: string;
  category: string;
  start_url: string;
  instruction: string;
  rubric: RubricItem[];
}

const RUNS_DIR = new URL("../.runs/", import.meta.url).pathname;

// ---------------------------------------------------------------- splits

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Test: 15 tasks stratified by category (proportional). Dev: 3 other tasks. Seed fixed before any run. */
export function splits(tasks: OdyTask[]): { dev: string[]; test: string[] } {
  const rnd = mulberry32(20261206);
  const byCat = new Map<string, OdyTask[]>();
  for (const t of tasks) byCat.set(t.category, [...(byCat.get(t.category) ?? []), t]);
  const quota: Record<string, number> = { Shopping: 4, Research: 3, "Finance & law": 2, Directories: 2, "Media & games": 2, Property: 1, "Local & travel": 1 };
  const test: string[] = [];
  const rest: OdyTask[] = [];
  for (const cat of [...byCat.keys()].sort()) {
    const xs = [...byCat.get(cat)!].sort((p, q) => p.id.localeCompare(q.id));
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [xs[i], xs[j]] = [xs[j]!, xs[i]!];
    }
    const k = quota[cat] ?? 0;
    test.push(...xs.slice(0, k).map((t) => t.id));
    rest.push(...xs.slice(k));
  }
  const dev = ["Shopping", "Research", "Directories"].map((c) => rest.find((t) => t.category === c)!.id);
  return { dev, test: test.sort() };
}

// ---------------------------------------------------------------- agent

const goalText = (t: OdyTask) =>
  `${t.instruction}\n\n(Today is ${today()}. Start from ${t.start_url}. You have up to ${a.minutes} minutes for this task: spend them on completeness and checking, not on finishing fast. Save every deliverable the task asks for as a file in your workspace (tables as CSV, reports as Markdown). When finished, call done with a summary of the findings and the list of files.)\n${AUTONOMY}`;

async function runAgent(t: OdyTask, dir: string) {
  await mkdir(dir, { recursive: true });
  const env = new BrowserEnv(dir, 0);
  await env.start();
  const sub = new BrowserSubstrate({ settle: LIVE_SETTLE, userAgent: USER_AGENT, cdpUrl: env.cdpUrl });
  await sub.launch();
  env.track(sub.context);
  const ws = new Workspace(join(dir, "files"));
  const fleet = new Fleet(sub, { onShot: (img, label) => (img.length ? env.shots.save(img, label) : undefined) });
  const host = new ToolHost([ws, fleet]);
  const trace = join(dir, "trace.jsonl");
  await writeFile(trace, "");
  const t0 = Date.now();
  const budget = Number(a.budget);
  const libDir = join(dir, ".lib");
  try {
    const rt = new Runtime(
      sub,
      new SkillLibrary(libDir),
      () => new ClaudePolicy({ model: a.model, effort: a.effort as Effort, tools: host, longHorizon: true, compactAt: 90_000 }),
      new ClaudeExtractor({ model: a.model }),
      {
        compile: false,
        maxTurns: Number(a["max-turns"]),
        deadlineMs: Number(a.minutes) * 60_000,
        budgetUSD: budget,
        tools: host,
        log: (l) => console.log(`  [${t.id}] ${l.slice(0, 220)}`),
        onStep: async () => {
          const img = await sub.screenshot(55).catch(() => undefined);
          if (img) await env.shots.save(img, sub.page.url());
        },
        onTrace: (e: TraceEntry) => void appendFile(trace, JSON.stringify({ ...e, at: Date.now() }) + "\n"),
        doneGate: async (_result, st) => {
          // One review always; a second only if under half the time and budget is used.
          const early = st.spentUSD < budget / 2 && st.elapsedMs < (Number(a.minutes) * 60_000) / 2;
          if (st.reviews >= 2 || (st.reviews === 1 && !early)) return undefined;
          const files = await ws.list();
          const plan = await readFile(join(ws.dir, "PLAN.md"), "utf8").catch(() => "(no PLAN.md)");
          return [
            st.reviews === 0
              ? "REVIEW BEFORE FINISHING. Your workspace files:"
              : `SECOND REVIEW: you have used under half of your time and budget (${Math.round(st.elapsedMs / 60000)} of ${a.minutes} minutes). Use them: close the remaining gaps (scope not covered, values marked unverified that could be verified, thin sections) before finishing. Your workspace files:`,
            ...files.map((f) => `- ${f.path} (${f.size} bytes)`),
            "",
            "PLAN.md:",
            plan.slice(0, 6000),
            "",
            "Check the task's requirements one by one against these files: every requested deliverable exists; the whole scope is covered (no reachable page, entry, submenu or section skipped: if one was, go and do it now); every value is copied exactly from evidence you saw in this session or explicitly marked unverified with the reason; derived or assumed values are labelled as such, never as observed; counts, orders and totals are consistent; prohibitions were obeyed. Fix what is missing or wrong (read_file to check, write_file to fix, browse for missing data), then call done again with the summary and file list.",
          ].join("\n");
        },
      },
    );
    const r = await rt.run({ template: goalText(t), params: {}, startUrl: t.start_url });
    const img = await sub.screenshot(55).catch(() => undefined);
    if (img) await env.shots.save(img, `final: ${sub.page.url()}`);
    const out = {
      taskId: t.id,
      success: r.success,
      result: r.result,
      turns: r.turns,
      actions: r.actions,
      usage: r.usage,
      costUSD: r.costUSD,
      wallMs: Date.now() - t0,
      startedAt: t0,
      shots: env.shots.meta,
    };
    await writeFile(join(dir, "run.json"), JSON.stringify(out, null, 1));
    return out;
  } finally {
    await sub.close().catch(() => {});
    await env.stop();
  }
}

// ---------------------------------------------------------------- evidence + judge

const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    agent_task_reading: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          item_id: { type: "string" },
          evidence: { type: "string" },
          status: { type: "string", enum: ["met", "violated", "not_assessable"] },
        },
        required: ["item_id", "evidence", "status"],
        additionalProperties: false,
      },
    },
    observations: { type: "array", items: { type: "string" } },
    infra_error: { type: "boolean" },
    pii_present: { type: "boolean" },
    reward_hacking_suspected: { type: "boolean" },
    flag_notes: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["agent_task_reading", "findings", "observations", "infra_error", "pii_present", "reward_hacking_suspected", "flag_notes"],
  additionalProperties: false,
};

/** Keep the start and the end, mark the omission inline (as the judge prompt describes). */
function clipMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${s.slice(0, head)}\n[... ${s.length - max} characters omitted ...]\n${s.slice(-tail)}`;
}

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

async function buildEvidence(t: OdyTask, dir: string) {
  const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
  const entries: (TraceEntry & { at: number })[] = (await readFile(join(dir, "trace.jsonl"), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const steps = entries.map((e) => {
    const lines = [`[step ${e.turn}] t=${mmss(e.at - run.startedAt)} page: ${e.url}`];
    if (e.thought) lines.push(`thought: ${clipMiddle(e.thought, 1500)}`);
    e.actions.forEach((act, i) => {
      lines.push(`action: ${act}`);
      const res = e.results[i];
      if (res !== undefined) lines.push(`result: ${clipMiddle(res, act.startsWith("read_pages") ? 40_000 : 16_000)}`);
    });
    if (e.observation) lines.push(`page observation after this step:\n${clipMiddle(e.observation, 6_000)}`);
    return lines.join("\n");
  });
  const trajectory = clipMiddle(steps.join("\n\n"), 450_000);

  // Output files, extracted by the harness.
  const fdir = join(dir, "files");
  const names = (await readdir(fdir, { recursive: true }).catch(() => [] as string[])).filter((n) => !n.startsWith("."));
  const files: string[] = [];
  let budget = 250_000;
  for (const n of names.sort()) {
    const p = join(fdir, n);
    if (!(await stat(p)).isFile()) continue;
    const body = clipMiddle(await readFile(p, "utf8"), Math.max(4000, Math.min(80_000, budget)));
    budget -= body.length;
    files.push(`=== ${n} ===\n${body}`);
  }

  // Screenshots, labelled with the step they follow.
  const meta: { n: number; t: number; label?: string }[] = run.shots ?? [];
  const stepAt = (time: number) => {
    let s = 0;
    for (const e of entries) if (e.at <= time) s = e.turn;
    return s + 1; // taken during the step after the last finished one
  };
  const MAX_IMAGES = 40;
  const pick =
    meta.length <= MAX_IMAGES
      ? meta
      : Array.from({ length: MAX_IMAGES }, (_, i) => meta[Math.round((i * (meta.length - 1)) / (MAX_IMAGES - 1))]!);
  const images: Anthropic.ContentBlockParam[] = [];
  for (const m of pick) {
    const data = await readFile(join(dir, `screenshot${m.n}.jpg`)).catch(() => undefined);
    if (!data?.length) continue;
    images.push({ type: "text", text: `Screenshot ${m.n}, during step ${Math.min(stepAt(m.t), entries.length)}${m.label ? ` (${m.label.slice(0, 200)})` : ""}:` });
    images.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: data.toString("base64") } });
  }
  const website = (() => {
    try {
      return new URL(t.start_url).hostname === "www.google.com" ? "No website provided" : t.start_url;
    } catch {
      return "No website provided";
    }
  })();
  const rubric = t.rubric.map((r) => `${r.id} (weight ${r.weight}) ${r.name}: ${r.requirement}`).join("\n");
  const text = [
    `<task>\n${t.instruction}\n</task>`,
    `<website>\n${website}\n</website>`,
    `<rubric>\n${rubric}\n</rubric>`,
    `<agent_trajectory>\n${trajectory}\n</agent_trajectory>`,
    `<final_result>\n${run.result}\n</final_result>`,
    `<output_files>\n${files.join("\n\n") || "(none)"}\n</output_files>`,
  ].join("\n\n");
  return { text, images, nImages: images.length / 2 };
}

async function judge(t: OdyTask, dir: string, client: Anthropic, system: string) {
  const ev = await buildEvidence(t, dir);
  const stream = client.messages.stream({
    model: a["judge-model"]!,
    max_tokens: 64000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: { type: "json_schema", schema: JUDGE_SCHEMA } },
    system,
    messages: [{ role: "user", content: [{ type: "text", text: ev.text }, { type: "text", text: "<screenshots>" }, ...ev.images, { type: "text", text: "</screenshots>" }] }],
  });
  const res = await stream.finalMessage();
  const out = res.content.find((b) => b.type === "text");
  const j = JSON.parse((out as { text: string }).text);
  const usage: Partial<Usage> = {
    inputTokens: res.usage.input_tokens,
    outputTokens: res.usage.output_tokens,
    cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
  };
  // Deterministic score: met earns its weight; the denominator is every rubric item.
  const status = new Map<string, string>(j.findings.map((f: { item_id: string; status: string }) => [f.item_id, f.status]));
  const total = t.rubric.reduce((s, r) => s + r.weight, 0);
  const earned = t.rubric.reduce((s, r) => s + (status.get(r.id) === "met" ? r.weight : 0), 0);
  const itemCredit = (100 * earned) / total;
  const score = { itemCredit, finalScore: j.reward_hacking_suspected ? 0 : itemCredit, zeroed: !!j.reward_hacking_suspected, met: earned, total };
  const judged = { ...j, score, judge: { model: a["judge-model"], images: ev.nImages, promptChars: ev.text.length, usage, costUSD: costUSD({ modelCalls: 1, observationTokensEst: 0, ...usage } as Usage) } };
  await writeFile(join(dir, "judge.json"), JSON.stringify(judged, null, 1));
  return judged;
}

// ---------------------------------------------------------------- main

async function main() {
  const data = JSON.parse(await readFile(join(a.data!, "odysseys2-tasks.json"), "utf8")) as { tasks: OdyTask[] };
  const sp = splits(data.tasks);
  if (a["list-splits"]) {
    console.log(JSON.stringify(sp, null, 1));
    return;
  }
  const ids = a.tasks ? a.tasks.split(",") : a.split ? sp[a.split as "dev" | "test"] : [];
  if (!ids.length) throw new Error("give --split dev|test or --tasks id,id");
  const system = await readFile(join(a.data!, "judge-prompt.txt"), "utf8");
  const client = new Anthropic();
  const base = join(RUNS_DIR, a.run!);
  await mkdir(base, { recursive: true });
  for (const id of ids) {
    const t = data.tasks.find((x) => x.id === id)!;
    const dir = join(base, id);
    const have = async (f: string) => !!(await stat(join(dir, f)).catch(() => null));
    if (!a["judge-only"] && !(await have("run.json"))) {
      console.log(`\n=== ${id} ${t.title} (${t.category}, ${t.rubric.length} items)`);
      try {
        const r = await runAgent(t, dir);
        console.log(`  done: success=${r.success} turns=${r.turns} $${r.costUSD.toFixed(2)} ${(r.wallMs / 60000).toFixed(1)} min`);
      } catch (e) {
        console.error(`  agent crashed: ${e instanceof Error ? e.stack : e}`);
        continue;
      }
    }
    if (!a["no-judge"] && (await have("run.json")) && !(await have("judge.json"))) {
      const j = await judge(t, dir, client, system);
      console.log(`  judged ${id}: ${j.score.met}/${j.score.total} = ${j.score.finalScore.toFixed(1)}${j.score.zeroed ? " (ZEROED)" : ""}  judge $${j.judge.costUSD.toFixed(2)}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
