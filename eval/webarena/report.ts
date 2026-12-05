/**
 * Summarise WebArena-Verified runs scored by the official evaluator.
 *
 *   npx tsx eval/webarena/report.ts --tasks-file hard.json wav-hard wav-hard-cu
 *
 * Only tasks every listed run has finished are compared, so the agents are
 * scored on the same set.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: a, positionals: runs } = parseArgs({ options: { "tasks-file": { type: "string" }, out: { type: "string" } }, allowPositionals: true });
const RUNS_DIR = new URL("../.runs/", import.meta.url).pathname;

interface Row {
  id: number;
  site: string;
  type: string;
  pass: boolean;
  cost: number;
  wallMs: number;
  turns: number;
  inputTokens: number;
}

async function load(run: string, meta: Map<number, { site: string; type: string }>): Promise<Map<number, Row>> {
  const out = new Map<number, Row>();
  for (const d of await readdir(join(RUNS_DIR, run))) {
    const id = Number(d);
    if (!Number.isInteger(id) || !meta.has(id)) continue;
    try {
      const ev = JSON.parse(await readFile(join(RUNS_DIR, run, d, "eval_result.json"), "utf8"));
      const r = JSON.parse(await readFile(join(RUNS_DIR, run, d, "run.json"), "utf8").catch(() => "{}"));
      out.set(id, { id, ...meta.get(id)!, pass: ev.score === 1, cost: r.costUSD ?? 0, wallMs: r.wallMs ?? 0, turns: r.turns ?? 0, inputTokens: r.usage?.inputTokens ?? 0 });
    } catch {
      // unfinished
    }
  }
  return out;
}

/** Wilson 95% interval. */
function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n;
  const c = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

/** Exact two-sided McNemar (binomial on discordant pairs). */
function mcnemar(b: number, c: number): number {
  const n = b + c;
  if (!n) return 1;
  const k = Math.min(b, c);
  let p = 0;
  const lc = (n: number, k: number) => { let s = 0; for (let i = 1; i <= k; i++) s += Math.log((n - k + i) / i); return s; };
  for (let i = 0; i <= k; i++) p += Math.exp(lc(n, i) - n * Math.LN2);
  return Math.min(1, 2 * p);
}

async function main() {
  const tasks = JSON.parse(await readFile(a["tasks-file"]!, "utf8")) as { task_id: number; sites: string[]; eval: { expected?: { task_type?: string } }[] }[];
  const meta = new Map(tasks.map((t) => [t.task_id, { site: [...t.sites].sort().join("+"), type: t.eval[0]?.expected?.task_type ?? "?" }]));
  const data = await Promise.all(runs.map((r) => load(r, meta)));
  const common = [...data[0]!.keys()].filter((id) => data.every((d) => d.has(id))).sort((x, y) => x - y);
  const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
  const median = (xs: number[]) => { const s = [...xs].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)]! : 0; };
  const lines: string[] = [];
  const say = (s = "") => { lines.push(s); console.log(s); };

  say(`Tasks compared: ${common.length} (finished by every run)\n`);
  say("| Run | Passed | Success | 95% CI | $/task | Median time | Mean turns |");
  say("|---|---|---|---|---|---|---|");
  data.forEach((d, i) => {
    const rows = common.map((id) => d.get(id)!);
    const k = rows.filter((r) => r.pass).length;
    const [lo, hi] = wilson(k, rows.length);
    say(`| ${runs[i]} | ${k}/${rows.length} | **${pct(k / rows.length)}** | ${pct(lo)}–${pct(hi)} | $${(rows.reduce((s, r) => s + r.cost, 0) / rows.length).toFixed(3)} | ${(median(rows.map((r) => r.wallMs)) / 1000).toFixed(0)}s | ${(rows.reduce((s, r) => s + r.turns, 0) / rows.length).toFixed(1)} |`);
  });

  for (const [label, key] of [["site", "site"], ["task type", "type"]] as const) {
    const groups = [...new Set(common.map((id) => meta.get(id)![key]))].sort();
    say(`\nBy ${label}:\n`);
    say(`| ${label} | n | ${runs.join(" | ")} |`);
    say(`|---|---|${runs.map(() => "---").join("|")}|`);
    for (const g of groups) {
      const ids = common.filter((id) => meta.get(id)![key] === g);
      say(`| ${g} | ${ids.length} | ${data.map((d) => pct(ids.filter((id) => d.get(id)!.pass).length / ids.length)).join(" | ")} |`);
    }
  }

  if (data.length === 2) {
    const b = common.filter((id) => data[0]!.get(id)!.pass && !data[1]!.get(id)!.pass).length;
    const c = common.filter((id) => !data[0]!.get(id)!.pass && data[1]!.get(id)!.pass).length;
    say(`\nPaired: only ${runs[0]} passed ${b}, only ${runs[1]} passed ${c}; exact McNemar p = ${mcnemar(b, c).toFixed(3)}`);
  }
  if (a.out) await (await import("node:fs/promises")).writeFile(a.out, lines.join("\n") + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
