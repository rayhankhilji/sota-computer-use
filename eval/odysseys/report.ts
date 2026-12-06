/**
 * Compare an Odysseys2 run with the published per-task scores on the same tasks.
 *
 *   npx tsx eval/odysseys/report.ts --run ody-test [--out eval/results/ody2-test.md]
 *
 * Tasks where the agent recorded that the task's primary source blocked it
 * (blocked.txt in the task folder, written by hand after reading the trace)
 * are reported both ways, because the rubrics give credit for documenting a
 * block honestly, and our container's IP is blocked more often than the
 * published runs' cloud browsers.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({
  options: {
    run: { type: "string" },
    out: { type: "string" },
    data: { type: "string", default: process.env.ODY2_DIR ?? "/tmp/claude-0/s/020997400364/scratchpad/ody2" },
  },
});
const RUNS_DIR = new URL("../.runs/", import.meta.url).pathname;
const BASELINES = [
  "Opus 5.5 (BrowserCode, high)",
  "GPT-6 Astra (default effort)",
  "Grok 4.7 (BrowserCode, high)",
  "GPT-5.6 Luna (BrowserCode, high)",
];

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n") row.push(cell), rows.push(row), (row = []), (cell = "");
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  const [h, ...body] = rows;
  return body.filter((r) => r.length === h!.length).map((r) => Object.fromEntries(h!.map((k, i) => [k, r[i]!])));
}

async function main() {
  const tasks = JSON.parse(await readFile(join(a.data!, "odysseys2-tasks.json"), "utf8")).tasks as { id: string; title: string; category: string }[];
  const pub = new Map<string, Map<string, { score: number; minutes: number }>>();
  for (const r of parseCsv(await readFile(join(a.data!, "odysseys2-scores.csv"), "utf8"))) {
    if (!pub.has(r.task_id!)) pub.set(r.task_id!, new Map());
    pub.get(r.task_id!)!.set(r.model!, { score: Number(r.final_score), minutes: Number(r.minutes) });
  }
  const dir = join(RUNS_DIR, a.run!);
  const rows: { id: string; title: string; cat: string; ours: number; met: string; cost: number; judgeCost: number; min: number; blocked: string | null; base: (number | null)[] }[] = [];
  for (const id of (await readdir(dir)).sort()) {
    const j = JSON.parse(await readFile(join(dir, id, "judge.json"), "utf8").catch(() => "null"));
    if (!j) continue;
    const r = JSON.parse(await readFile(join(dir, id, "run.json"), "utf8"));
    const blocked = (await readFile(join(dir, id, "blocked.txt"), "utf8").catch(() => "")).trim() || null;
    const t = tasks.find((x) => x.id === id)!;
    rows.push({
      id,
      title: t.title,
      cat: t.category,
      ours: j.score.finalScore,
      met: `${j.score.met}/${j.score.total}${j.score.zeroed ? " zeroed" : ""}`,
      cost: r.costUSD,
      judgeCost: j.judge.costUSD,
      min: r.wallMs / 60000,
      blocked,
      base: BASELINES.map((b) => pub.get(id)?.get(b)?.score ?? null),
    });
  }
  const lines: string[] = [];
  const say = (s = "") => (lines.push(s), console.log(s));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
  const median = (xs: number[]) => { const s = [...xs].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)]! : NaN; };
  const f = (x: number | null) => (x === null || Number.isNaN(x) ? "–" : x.toFixed(1));

  say(`| Task | Category | scu (ours) | Items met | ${BASELINES.join(" | ")} | Our $ | Our min | Blocked |`);
  say(`|---|---|---|---|${BASELINES.map(() => "---").join("|")}|---|---|---|`);
  for (const r of rows)
    say(`| ${r.id} ${r.title} | ${r.cat} | **${f(r.ours)}** | ${r.met} | ${r.base.map(f).join(" | ")} | $${r.cost.toFixed(2)} | ${r.min.toFixed(0)} | ${r.blocked ? "yes" : ""} |`);

  const summary = (label: string, rs: typeof rows) => {
    if (!rs.length) return;
    say(`\n**${label}** (n = ${rs.length})\n`);
    say("| | Mean score | Perfect (100) | Median minutes |");
    say("|---|---|---|---|");
    say(`| scu (ours) | **${f(mean(rs.map((r) => r.ours)))}** | ${rs.filter((r) => r.ours === 100).length} | ${f(median(rs.map((r) => r.min)))} |`);
    BASELINES.forEach((b, i) => {
      const xs = rs.map((r) => r.base[i]).filter((x): x is number => x !== null);
      const mins = rs.map((r) => pub.get(r.id)?.get(b)?.minutes).filter((x): x is number => x !== undefined && !Number.isNaN(x));
      say(`| ${b} | ${f(mean(xs))} | ${xs.filter((x) => x === 100).length} | ${mins.length ? f(median(mins)) : "–"} |`);
    });
    const d = rs.map((r) => r.base[0] == null ? null : r.ours - r.base[0]!).filter((x): x is number => x !== null);
    const sd = Math.sqrt(mean(d.map((x) => (x - mean(d)) ** 2)) * (d.length / Math.max(1, d.length - 1)));
    say(`\nPaired difference vs ${BASELINES[0]}: ${f(mean(d))} points (SD ${f(sd)}, ~95% CI ±${f((1.96 * sd) / Math.sqrt(d.length))}); ours higher on ${d.filter((x) => x > 0).length}, lower on ${d.filter((x) => x < 0).length}, tied on ${d.filter((x) => x === 0).length}.`);
  };
  summary("All tasks", rows);
  summary("Excluding tasks where the primary source blocked us", rows.filter((r) => !r.blocked));
  say(`\nAgent cost: $${rows.reduce((s, r) => s + r.cost, 0).toFixed(2)} total, $${mean(rows.map((r) => r.cost)).toFixed(2)}/task. Judge cost: $${rows.reduce((s, r) => s + r.judgeCost, 0).toFixed(2)}.`);
  for (const r of rows.filter((r) => r.blocked)) say(`- ${r.id} blocked: ${r.blocked}`);
  if (a.out) await writeFile(a.out, lines.join("\n") + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
