/**
 * Benchmark: the same task family run as a pixel-style baseline (estimated),
 * interpreted with deltas, replayed as a compiled habit, broken by a UI change
 * (deopt + patch), and replayed again.
 *
 *   npm run bench                       # offline, scripted policy (no API key needed)
 *   npm run bench -- --policy claude    # real model; needs Anthropic credentials
 *   npm run bench -- --policy claude --effort low --replays 5
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SkillLibrary } from "../src/compiler/library.js";
import { ClaudeExtractor, ClaudePolicy, type Effort } from "../src/policy/claude.js";
import type { Extractor, Policy } from "../src/policy/policy.js";
import { FnExtractor, ScriptedPolicy } from "../src/policy/scripted.js";
import { Runtime, type RunReport } from "../src/runtime.js";
import { BrowserSubstrate } from "../src/substrate/browser.js";
import type { Task } from "../src/types.js";
import { startFixtureServer } from "./fixture-server.js";
import { contactIdFrom, createContactPlan, createContactTask } from "./tasks.js";

const { values: args } = parseArgs({
  options: {
    policy: { type: "string", default: "scripted" },
    model: { type: "string" },
    effort: { type: "string" },
    replays: { type: "string", default: "3" },
    headed: { type: "boolean", default: false },
    verbose: { type: "boolean", short: "v", default: false },
  },
});

/** Typical fixed wait used by screenshot agents after each action. */
const BASELINE_SLEEP_MS = 1500;

const PEOPLE: [string, string, string][] = [
  ["Barbara Liskov", "barbara@mit.edu", "Globex"],
  ["Donald Knuth", "don@taocp.org", "Initech"],
  ["Frances Allen", "fran@ibm.com", "Acme"],
  ["John Backus", "john@fortran.org", "Umbrella"],
  ["Margaret Hamilton", "mh@apollo.space", "Globex"],
  ["Ken Thompson", "ken@unix.org", "Initech"],
  ["Radia Perlman", "radia@stp.net", "Acme"],
  ["Tim Berners-Lee", "tbl@w3.org", "Umbrella"],
];

async function main() {
  const server = await startFixtureServer();
  const sub = new BrowserSubstrate({ headless: !args.headed });
  await sub.launch();
  const dir = await mkdtemp(join(tmpdir(), "scu-bench-"));
  const lib = new SkillLibrary(dir);
  let current: Task = createContactTask(server.url, ...PEOPLE[0]!);

  const live = args.policy === "claude";
  const makePolicy = (): Policy =>
    live
      ? new ClaudePolicy({ model: args.model, effort: args.effort as Effort | undefined })
      : new ScriptedPolicy(createContactPlan(current));
  const extractor: Extractor = live
    ? new ClaudeExtractor({ model: args.model })
    : new FnExtractor((obs) => contactIdFrom(obs));
  const rt = new Runtime(sub, lib, makePolicy, extractor, {
    log: args.verbose ? (s) => console.log(`    ${s}`) : undefined,
  });

  const rows: { label: string; r: RunReport }[] = [];
  let person = 0;
  const run = async (label: string) => {
    current = createContactTask(server.url, ...PEOPLE[person++ % PEOPLE.length]!);
    if (args.verbose) console.log(`  ${label}: ${current.params.name}`);
    const r = await rt.run(current);
    rows.push({ label, r });
    return r;
  };

  try {
    console.log(`policy=${live ? "claude" : "scripted"}  fixture=${server.url}\n`);
    await run("1. interpreted (first time)");
    const replays = Number(args.replays);
    for (let i = 0; i < replays; i++) await run(`2. compiled replay #${i + 1}`);
    server.setVariant(2);
    await run("3. UI changed → deopt + patch");
    await run("4. patched replay");
  } finally {
    await sub.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }

  const first = rows[0]!.r;
  // A screenshot agent takes one action per screenshot, plus a final turn to answer.
  const SCREENSHOT_TOKENS = Math.ceil((1280 * 800) / 750);
  const baseline = {
    turns: first.actions + 1,
    obsTokens: (first.actions + 1) * SCREENSHOT_TOKENS,
    waitMs: first.actions * BASELINE_SLEEP_MS,
  };

  const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  const head = ["run", "ok", "mode", "model calls", "actions", "obs tokens sent", "wait ms", "wall ms", live ? "cost $" : ""];
  const table: string[][] = [
    [
      "0. screenshot agent (estimated)",
      "",
      "pixels + fixed sleeps",
      String(baseline.turns),
      String(first.actions),
      fmt(baseline.obsTokens),
      fmt(baseline.waitMs),
      "",
      "",
    ],
    ...rows.map(({ label, r }) => [
      label,
      r.success ? "✓" : "✗",
      r.mode + (r.deopt ? ` @${r.deopt.at + 1}` : ""),
      String(r.usage.modelCalls),
      String(r.actions),
      fmt(r.usage.observationTokensEst),
      fmt(r.settleMs),
      fmt(r.wallMs),
      live ? fmt(r.costUSD, 4) : "",
    ]),
  ];
  const widths = head.map((h, i) => Math.max(h.length, ...table.map((row) => row[i]!.length)));
  const line = (cells: string[]) => "| " + cells.map((c, i) => c.padEnd(widths[i]!)).join(" | ") + " |";
  console.log(line(head));
  console.log("|" + widths.map((w) => "-".repeat(w + 2)).join("|") + "|");
  for (const row of table) console.log(line(row));

  const replaysOnly = rows.filter((r) => r.label.startsWith("2.")).map((r) => r.r);
  if (replaysOnly.length) {
    const avg = (f: (r: RunReport) => number) => replaysOnly.reduce((s, r) => s + f(r), 0) / replaysOnly.length;
    console.log(
      `\nreplay vs first run: model calls ${fmt(first.usage.modelCalls)} → ${fmt(avg((r) => r.usage.modelCalls), 1)}, ` +
        `wall ${fmt(first.wallMs)}ms → ${fmt(avg((r) => r.wallMs))}ms` +
        (live ? `, cost $${fmt(first.costUSD, 4)} → $${fmt(avg((r) => r.costUSD), 4)}` : ""),
    );
    console.log(
      `first run vs screenshot baseline: observation tokens ${fmt(baseline.obsTokens)} → ${fmt(first.usage.observationTokensEst)} ` +
        `(${fmt(baseline.obsTokens / Math.max(1, first.usage.observationTokensEst), 1)}x), ` +
        `waiting ${fmt(baseline.waitMs)}ms → ${fmt(first.settleMs)}ms`,
    );
  }
  if (!live) console.log("\n(scripted policy: model calls are policy decisions; run with --policy claude for real tokens and cost)");

  await mkdir(".runs", { recursive: true });
  const out = join(".runs", `bench-${Date.now()}.json`);
  await writeFile(out, JSON.stringify({ policy: args.policy, baseline, rows }, null, 2));
  console.log(`\nfull report: ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
