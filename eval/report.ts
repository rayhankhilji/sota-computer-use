/**
 * Summarise a run:  npx tsx eval/report.ts --run wv-main
 * Writes eval/results/<run>.md and eval/results/<run>.json.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AgentResult, EvalTask } from "./agents/common.js";
import type { Verdict } from "./judge.js";

const { values: a } = parseArgs({ options: { run: { type: "string", default: "wv-main" } } });
const RUN_DIR = join(new URL("./.runs/", import.meta.url).pathname, a.run!);
const OUT_DIR = new URL("./results/", import.meta.url).pathname;

type Row = AgentResult & { task: EvalTask; verdict?: Verdict };

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
/** Wilson score interval, 95%. */
function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
/** Exact two-sided McNemar (binomial on discordant pairs). */
function mcnemar(b: number, c: number): number {
  const n = b + c;
  if (!n) return 1;
  const k = Math.min(b, c);
  let p = 0;
  let coef = 1;
  for (let i = 0; i <= n; i++) {
    if (i > 0) coef = (coef * (n - i + 1)) / i;
    if (i <= k) p += coef;
  }
  return Math.min(1, (2 * p) / 2 ** n);
}
/** Registrable-ish domain: the last two labels (three for co.uk-style suffixes). */
const site = (u: string) => {
  try {
    const h = new URL(u).hostname.replace(/^www\./, "").split(".");
    return h.slice(h.length > 2 && h[h.length - 2]!.length <= 3 ? -3 : -2).join(".");
  } catch {
    return "";
  }
};
/** Did the agent leave the task's site, or fetch over raw HTTP instead of the browser? */
function offSite(r: Row): { offSite: boolean; rawHttp: boolean } {
  const home = site(r.task.startUrl);
  const urls = r.history.join(" ").match(/https?:\/\/[^\s"'\\)]+/g) ?? [];
  return {
    offSite: urls.some((u) => site(u) !== "" && site(u) !== home),
    rawHttp: r.history.some((h) => /http_get\(|requests\.get\(|urllib|fetch\(/.test(h)),
  };
}
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const usd = (x: number) => `$${x.toFixed(3)}`;
const sec = (ms: number) => `${(ms / 1000).toFixed(0)}s`;

async function load(): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  for (const agent of await readdir(RUN_DIR, { withFileTypes: true })) {
    if (!agent.isDirectory() && !agent.isSymbolicLink()) continue;
    const rows: Row[] = [];
    for (const t of await readdir(join(RUN_DIR, agent.name))) {
      const dir = join(RUN_DIR, agent.name, t);
      const r = await readFile(join(dir, "result.json"), "utf8").then(JSON.parse).catch(() => undefined);
      if (!r) continue;
      const v = await readFile(join(dir, "judge.json"), "utf8").then(JSON.parse).catch(() => undefined);
      rows.push({ ...r, verdict: v });
    }
    out.set(agent.name, rows);
  }
  return out;
}

async function main() {
  const data = await load();
  const config = JSON.parse(await readFile(join(RUN_DIR, "config.json"), "utf8"));
  // Only tasks every agent finished (and the judge scored) are compared.
  const agents = [...data.keys()].sort((x, y) => (x === "scu" ? -1 : y === "scu" ? 1 : x.localeCompare(y)));
  const scored = (r: Row) => r.verdict !== undefined;
  const common = [...new Set(data.get(agents[0]!)!.filter(scored).map((r) => r.taskId))].filter((id) =>
    agents.every((ag) => data.get(ag)!.some((r) => r.taskId === id && scored(r))),
  );
  const pick = (ag: string) => data.get(ag)!.filter((r) => common.includes(r.taskId));

  const summary = agents.map((ag) => {
    const rows = pick(ag);
    const k = rows.filter((r) => r.verdict!.success).length;
    const tokIn = rows.map((r) => r.usage.inputTokens + r.usage.cacheReadTokens + r.usage.cacheWriteTokens);
    return {
      agent: ag,
      n: rows.length,
      passed: k,
      successRate: k / rows.length,
      ci95: wilson(k, rows.length),
      costTotal: rows.reduce((s, r) => s + r.costUSD, 0),
      costMean: mean(rows.map((r) => r.costUSD)),
      costMedian: median(rows.map((r) => r.costUSD)),
      costPerSuccess: rows.reduce((s, r) => s + r.costUSD, 0) / Math.max(1, k),
      wallMean: mean(rows.map((r) => r.wallMs)),
      wallMedian: median(rows.map((r) => r.wallMs)),
      turnsMean: mean(rows.map((r) => r.turns)),
      actionsMean: mean(rows.map((r) => r.actions)),
      inputTokensMean: mean(tokIn),
      outputTokensMean: mean(rows.map((r) => r.usage.outputTokens)),
      noAnswer: rows.filter((r) => !r.answer).length,
      offSite: rows.filter((r) => offSite(r).offSite).length / rows.length,
      rawHttp: rows.filter((r) => offSite(r).rawHttp).length / rows.length,
      fewShots: rows.filter((r) => r.screenshots < 3).length,
      harnessErrors: rows.filter((r) => r.error?.startsWith("harness")).length,
    };
  });

  const sites = [...new Set(pick(agents[0]!).map((r) => r.task.site))].sort();
  const bySite = sites.map((site) => ({
    site,
    ...Object.fromEntries(
      agents.map((ag) => {
        const rows = pick(ag).filter((r) => r.task.site === site);
        return [ag, `${rows.filter((r) => r.verdict!.success).length}/${rows.length}`];
      }),
    ),
  }));

  const pairs = agents.slice(1).map((other) => {
    let onlyScu = 0, onlyOther = 0;
    const speed: number[] = [], cost: number[] = [];
    for (const id of common) {
      const s = pick("scu").find((r) => r.taskId === id)!;
      const o = pick(other).find((r) => r.taskId === id)!;
      if (s.verdict!.success && !o.verdict!.success) onlyScu++;
      if (!s.verdict!.success && o.verdict!.success) onlyOther++;
      if (s.verdict!.success && o.verdict!.success) {
        speed.push(o.wallMs / s.wallMs);
        cost.push(o.costUSD / Math.max(1e-9, s.costUSD));
      }
    }
    const geo = (xs: number[]) => (xs.length ? Math.exp(mean(xs.map(Math.log))) : NaN);
    return { other, onlyScu, onlyOther, p: mcnemar(onlyScu, onlyOther), bothPassed: speed.length, speedupGeo: geo(speed), costRatioGeo: geo(cost) };
  });

  // Bot walls (CAPTCHA / Cloudflare / "unusual traffic") hit agents at random from this network.
  // Secondary score: drop every task where any agent's answer says it met one.
  const WALL = /captcha|verify you are human|not a robot|unusual traffic|human[- ]verification|robot check|bot (check|detection|challenge)|cloudflare/i;
  const walled = common.filter((id) => agents.some((ag) => WALL.test(pick(ag).find((r) => r.taskId === id)!.answer ?? "")));
  const clean = common.filter((id) => !walled.includes(id));
  const cleanSummary = agents.map((ag) => {
    const rows = pick(ag).filter((r) => clean.includes(r.taskId));
    const k = rows.filter((r) => r.verdict!.success).length;
    return { agent: ag, n: rows.length, passed: k, successRate: k / Math.max(1, rows.length), ci95: wilson(k, rows.length) };
  });

  const judgeCost = [...data.values()].flat().reduce(
    (s, r) => s + (r.verdict ? (r.verdict.usage.input * 4 + r.verdict.usage.output * 20 + r.verdict.usage.cacheRead * 0.2 + r.verdict.usage.cacheWrite * 5) / 1e6 : 0),
    0,
  );

  const L: string[] = [];
  L.push(`# WebVoyager results: \`${a.run}\``, "");
  L.push(
    `All agents: model \`${config.model}\`, effort \`${config.effort}\`, max ${config["max-turns"]} model calls, ` +
      `${config["deadline-min"]}-minute deadline per task, same headless Chromium, user agent and network, run concurrently on the same tasks. ` +
      `Judge: WebVoyager's official auto-eval prompt (last 3 screenshots + final answer) with \`${config["judge-model"]}\` instead of GPT-4V; identical for every agent.`,
    "",
  );
  L.push(
    `Tasks: ${common.length} (${config.tasks ? "explicit task list" : `seeded per-site sample, seed ${config.seed}`}), from ${config.datasetStats.eligible} eligible of ${config.datasetStats.total}.`,
    "",
  );
  L.push("| Agent | Success | 95% CI | Mean $/task | $/success | Median time | Mean time | Model calls | Actions | Input tok/task | Output tok/task |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const s of summary)
    L.push(
      `| **${s.agent}** | ${s.passed}/${s.n} (${pct(s.successRate)}) | ${pct(s.ci95[0])}–${pct(s.ci95[1])} | ${usd(s.costMean)} | ${usd(s.costPerSuccess)} | ${sec(s.wallMedian)} | ${sec(s.wallMean)} | ${s.turnsMean.toFixed(1)} | ${s.actionsMean.toFixed(1)} | ${Math.round(s.inputTokensMean).toLocaleString()} | ${Math.round(s.outputTokensMean).toLocaleString()} |`,
    );
  L.push("", "### How agents got their answers", "");
  L.push("| Agent | Left the task's site | Used raw HTTP from code | Runs with <3 judge screenshots |", "|---|---|---|---|");
  for (const s of summary) L.push(`| ${s.agent} | ${pct(s.offSite)} | ${pct(s.rawHttp)} | ${s.fewShots} |`);
  L.push("", `### Excluding ${walled.length} tasks where any agent reported a bot wall`, "");
  L.push("| Agent | Success | 95% CI |", "|---|---|---|");
  for (const s of cleanSummary) L.push(`| ${s.agent} | ${s.passed}/${s.n} (${pct(s.successRate)}) | ${pct(s.ci95[0])}–${pct(s.ci95[1])} |`);
  if (walled.length) L.push("", `Walled tasks: ${walled.join(", ")}`);
  L.push("", "## Head to head (paired, same tasks)", "");
  L.push("| scu vs | scu passed, other failed | other passed, scu failed | McNemar p | Both passed | Other is N× slower (geo-mean) | Other costs N× more (geo-mean) |");
  L.push("|---|---|---|---|---|---|---|");
  for (const p of pairs)
    L.push(`| ${p.other} | ${p.onlyScu} | ${p.onlyOther} | ${p.p.toFixed(3)} | ${p.bothPassed} | ${p.speedupGeo.toFixed(2)}× | ${p.costRatioGeo.toFixed(2)}× |`);
  L.push("", "## By site", "", `| Site | ${agents.join(" | ")} |`, `|---|${agents.map(() => "---").join("|")}|`);
  for (const r of bySite) L.push(`| ${r.site} | ${agents.map((ag) => (r as Record<string, string>)[ag]).join(" | ")} |`);
  L.push("", `Total agent spend: ${usd(summary.reduce((s, x) => s + x.costTotal, 0))}; judge spend: ${usd(judgeCost)}.`);
  L.push("", "## Per task", "", `| Task | ${agents.join(" | ")} |`, `|---|${agents.map(() => "---").join("|")}|`);
  for (const id of common.sort())
    L.push(
      `| ${id} | ${agents
        .map((ag) => {
          const r = pick(ag).find((x) => x.taskId === id)!;
          return `${r.verdict!.success ? "✅" : "❌"} ${usd(r.costUSD)} ${sec(r.wallMs)}`;
        })
        .join(" | ")} |`,
    );

  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, `${a.run}.md`), L.join("\n") + "\n");
  await writeFile(join(OUT_DIR, `${a.run}.json`), JSON.stringify({ config, tasks: common, summary, walled, cleanSummary, pairs, bySite, judgeCost }, null, 2));
  console.log(L.slice(0, L.indexOf("## Per task")).join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
