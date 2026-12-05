/**
 * Workflow benchmark: a repeated, multi-step business workflow, the kind a
 * person does a hundred times a week. Onboard N contacts into the CRM, each
 * with a note (7 UI actions per contact; 50 contacts = 350 UI steps).
 *
 *   1. teach      item 1 through the UI, by the interpreter (model or scripted policy)
 *   2. UI replay  a few items through the compiled UI habit (the old fast path)
 *   3. API batch  everything else through the induced API program, 8 at a time
 *   4. redesign   the UI is redesigned: the API tier does not notice
 *   5. API break  the endpoint moves (/api -> /api/v2): guard trips, one item goes
 *                 back through the UI, the API is re-learned, the rest batch again
 *
 * Every created record is checked against the server's state at the end.
 *
 *   npm run bench:workflow                          # offline, scripted policy
 *   npm run bench:workflow -- --policy claude       # real model for the teach step
 *   npm run bench:workflow -- --n 200 --concurrency 16
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SkillLibrary } from "../src/compiler/library.js";
import { ApiLibrary } from "../src/network/library.js";
import { ClaudeExtractor, ClaudePolicy, type Effort } from "../src/policy/claude.js";
import type { Extractor, Policy } from "../src/policy/policy.js";
import { FnExtractor, ScriptedPolicy } from "../src/policy/scripted.js";
import { Runtime, type Mode, type RunReport } from "../src/runtime.js";
import { BrowserSubstrate } from "../src/substrate/browser.js";
import type { Task } from "../src/types.js";
import { startFixtureServer } from "./fixture-server.js";
import { contactIdFrom, onboardPlan, onboardTask } from "./tasks.js";

const { values: args } = parseArgs({
  options: {
    policy: { type: "string", default: "scripted" },
    model: { type: "string" },
    effort: { type: "string" },
    n: { type: "string", default: "50" },
    replays: { type: "string", default: "3" },
    concurrency: { type: "string", default: "8" },
    latency: { type: "string", default: "40" },
    headed: { type: "boolean", default: false },
    verbose: { type: "boolean", short: "v", default: false },
  },
});

/**
 * Per-turn averages measured on our own WebVoyager held-out run
 * (eval/results/wv-holdout-final.json, same model for every agent).
 * Long tasks grow the context every turn, so these are lower bounds.
 */
const MEASURED = {
  "Claude computer use": { usdPerTurn: 0.0176, secPerTurn: 7.37, actionsPerTurn: 14.83 / 6 },
  "Browser Use": { usdPerTurn: 0.0102, secPerTurn: 7.08, actionsPerTurn: 4.5 / 5.27 },
};

const COMPANIES = ["Acme", "Globex", "Initech", "Umbrella"];
const FIRST = ["Ada", "Grace", "Alan", "Katherine", "Edsger", "Barbara", "Donald", "Frances", "John", "Margaret", "Ken", "Radia", "Tim", "Leslie", "Hedy", "Claude"];
const LAST = ["Abel", "Bose", "Curie", "Dirac", "Euler", "Fermi", "Gauss", "Hertz", "Itô", "Joule", "Kepler", "Lorentz", "Maxwell", "Noether", "Ohm", "Pascal"];

const person = (base: string, i: number): Task => {
  const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]} ${i}`;
  return onboardTask(base, name, `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@example.com`, COMPANIES[i % COMPANIES.length]!, `Intro call #${i}: wants a demo`);
};

interface Phase {
  label: string;
  items: number;
  wallMs: number;
  reports: RunReport[];
}

async function main() {
  const N = Number(args.n);
  const replays = Math.min(Number(args.replays), N - 1);
  const concurrency = Number(args.concurrency);
  const server = await startFixtureServer();
  server.setLatency(Number(args.latency));
  const sub = new BrowserSubstrate({ headless: !args.headed });
  await sub.launch();
  const dir = await mkdtemp(join(tmpdir(), "scu-workflow-"));
  const skills = new SkillLibrary(join(dir, "skills"));
  const api = new ApiLibrary(join(dir, "api"));

  const live = args.policy === "claude";
  let current: Task = person(server.url, 0);
  const makePolicy = (): Policy =>
    live ? new ClaudePolicy({ model: args.model, effort: args.effort as Effort | undefined }) : new ScriptedPolicy(onboardPlan(current));
  const extractor: Extractor = live ? new ClaudeExtractor({ model: args.model }) : new FnExtractor((obs) => contactIdFrom(obs));
  const log = args.verbose ? (s: string) => console.log(`    ${s}`) : undefined;
  // Same skills, two runtimes: one that may use the network tier, one held to the UI.
  const rt = new Runtime(sub, skills, makePolicy, extractor, { api, log });
  const uiOnly = new Runtime(sub, skills, makePolicy, extractor, { log });

  const phases: Phase[] = [];
  const tasks: Task[] = [];
  let next = 0;
  const take = (k: number) => {
    const out = Array.from({ length: k }, () => person(server.url, next++));
    tasks.push(...out);
    return out;
  };
  const single = async (label: string, runtime: Runtime, ts: Task[]) => {
    const t0 = performance.now();
    const reports: RunReport[] = [];
    for (const t of ts) {
      current = t;
      reports.push(await runtime.run(t));
    }
    phases.push({ label, items: ts.length, wallMs: performance.now() - t0, reports });
  };
  const batch = async (label: string, ts: Task[]) => {
    if (!ts.length) return;
    const t0 = performance.now();
    // The batch teaches through run() with whichever task comes first.
    current = ts[0]!;
    const b = await rt.runBatch(ts, concurrency);
    phases.push({ label, items: ts.length, wallMs: performance.now() - t0, reports: b.reports });
  };

  const rest = N - 1 - replays;
  const redesign = Math.max(0, Math.min(10, Math.floor(rest * 0.2)));
  const broken = Math.max(0, Math.min(10, Math.floor(rest * 0.2)));
  const bulk = rest - redesign - broken;

  try {
    console.log(`policy=${live ? "claude" : "scripted"}  items=${N}  concurrency=${concurrency}  server latency=${args.latency}ms  fixture=${server.url}\n`);
    await single("1. teach: interpreter drives the UI", rt, take(1));
    // UI habit replay: the previous state of the art for repeated work (deterministic, no model).
    if (replays) await single("2. compiled UI replay", uiOnly, take(replays));
    await batch("3. API tier batch", take(bulk));
    server.setVariant(2);
    await batch("4. UI redesigned", take(redesign));
    server.setVariant(1);
    server.setApiVersion(2);
    await batch("5. API moved to /api/v2", take(broken));
  } finally {
    await sub.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }

  // Verify every record against the server.
  const all = phases.flatMap((p) => p.reports);
  let correct = 0;
  const wrong: string[] = [];
  all.forEach((r, i) => {
    const t = tasks[i]!;
    // The task asks for the new contact ID; a model may answer in a sentence.
    const c = server.contacts.find((x) => x.id === r.result.match(/\bC-\d+\b/)?.[0]);
    const ok =
      !!c && c.name === t.params.name && c.email === t.params.email && c.company === t.params.company && c.notes.length === 1 && c.notes[0]!.text === t.params.note;
    if (ok) correct++;
    else wrong.push(`${t.params.name}: ${r.mode} → ${r.result || "(none)"} ${r.deopt ? `[${r.deopt.reason.slice(0, 60)}]` : ""}`);
  });
  const dupes = server.contacts.filter((c) => tasks.some((t) => t.params.email === c.email)).length - tasks.length;

  const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  const sum = (rs: RunReport[], f: (r: RunReport) => number) => rs.reduce((s, r) => s + f(r), 0);
  const tiers = (rs: RunReport[]) => {
    const m = new Map<Mode, number>();
    rs.forEach((r) => m.set(r.mode, (m.get(r.mode) ?? 0) + 1));
    return [...m].map(([k, v]) => `${v} ${k}`).join(", ");
  };

  const head = ["phase", "items", "tiers", "wall", "per item", "model calls", "UI actions", "HTTP requests", live ? "model $" : ""];
  const rows = phases.map((p) => [
    p.label,
    String(p.items),
    tiers(p.reports),
    `${fmt(p.wallMs / 1000, 2)}s`,
    `${fmt(p.wallMs / p.items)}ms`,
    String(sum(p.reports, (r) => r.usage.modelCalls)),
    String(sum(p.reports, (r) => r.actions)),
    String(sum(p.reports, (r) => r.requests ?? 0)),
    live ? fmt(sum(p.reports, (r) => r.costUSD), 4) : "",
  ]);
  const totalWall = sum(phases as unknown as RunReport[], (p) => (p as unknown as Phase).wallMs);
  rows.push([
    "total",
    String(all.length),
    tiers(all),
    `${fmt(totalWall / 1000, 2)}s`,
    `${fmt(totalWall / all.length)}ms`,
    String(sum(all, (r) => r.usage.modelCalls)),
    String(sum(all, (r) => r.actions)),
    String(sum(all, (r) => r.requests ?? 0)),
    live ? fmt(sum(all, (r) => r.costUSD), 4) : "",
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]) => "| " + cells.map((c, i) => c.padEnd(widths[i]!)).join(" | ") + " |";
  console.log(line(head));
  console.log("|" + widths.map((w) => "-".repeat(w + 2)).join("|") + "|");
  rows.forEach((r) => console.log(line(r)));

  console.log(`\nverified against server state: ${correct}/${all.length} records exactly right, ${Math.max(0, dupes)} duplicates`);
  wrong.slice(0, 10).forEach((w) => console.log(`  ✗ ${w}`));

  // What a model-in-the-loop agent would spend on the same workflow.
  const uiActionsPerItem = phases[0]!.reports[0]!.actions;
  const replay = phases.find((p) => p.label.startsWith("2."));
  const apiPhase = phases.find((p) => p.label.startsWith("3."))!;
  const apiPerItem = apiPhase.wallMs / apiPhase.items;
  console.log(`\nper item: ${uiActionsPerItem} UI actions. Agents that drive the UI with a model every turn (measured per-turn averages, lower bounds):`);
  const est: Record<string, { usd: number; sec: number }> = {};
  for (const [name, m] of Object.entries(MEASURED)) {
    const turns = Math.ceil(uiActionsPerItem / m.actionsPerTurn) + 1;
    est[name] = { usd: turns * m.usdPerTurn * all.length, sec: turns * m.secPerTurn * all.length };
    console.log(
      `  ${name.padEnd(20)} ~${turns} turns/item → ${fmt(est[name]!.sec / 60, 1)} min, $${fmt(est[name]!.usd, 2)} for ${all.length} items` +
        `   (scu: ${fmt(totalWall / 1000, 1)}s, ${fmt((est[name]!.sec * 1000) / totalWall, 0)}x faster; ` +
        `${sum(all, (r) => r.usage.modelCalls)} model calls vs ${turns * all.length})`,
    );
  }
  if (replay) {
    const uiPer = replay.wallMs / replay.items;
    console.log(`  compiled UI replay   ${fmt(uiPer)}ms/item → API tier ${fmt(apiPerItem)}ms/item (${fmt(uiPer / apiPerItem, 1)}x faster than our own previous fast path)`);
  }
  if (!live) console.log("\n(scripted policy: the teach step's decisions are scripted; run with --policy claude for a real model and cost)");

  await mkdir(".runs", { recursive: true });
  const out = join(".runs", `workflow-${Date.now()}.json`);
  await writeFile(out, JSON.stringify({ args, phases, correct, total: all.length, estimates: est }, null, 2));
  console.log(`\nfull report: ${out}`);
  if (correct !== all.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
