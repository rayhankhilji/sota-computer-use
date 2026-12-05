/**
 * WebVoyager runner.
 *
 *   npx tsx eval/run.ts --agents scu,claude-computer-use,browser-use --per-site 3 --concurrency 6
 *
 * Every (task, agent) pair runs once, interleaved so agents meet the live web
 * at the same time. Results land in eval/.runs/<run>/<agent>/<taskId>/
 * (result.json, judge.json, screenshots); finished pairs are skipped on
 * re-run, so a crashed run resumes where it stopped.
 */
import Anthropic from "@anthropic-ai/sdk";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AgentResult, EvalAgent, EvalContext, EvalTask } from "./agents/common.js";
import { BrowserUseAgent } from "./agents/browser-use.js";
import { ClaudeComputerUseAgent } from "./agents/claude-computer-use.js";
import { ScuAgent } from "./agents/scu.js";
import { judge, type Verdict } from "./judge.js";
import { loadWebVoyager, sample } from "./webvoyager.js";

const { values: a } = parseArgs({
  options: {
    agents: { type: "string", default: "scu,claude-computer-use,browser-use" },
    "per-site": { type: "string", default: "3" },
    tasks: { type: "string" },
    run: { type: "string", default: "webvoyager" },
    concurrency: { type: "string", default: "6" },
    model: { type: "string", default: "claude-opus-5-5" },
    "judge-model": { type: "string", default: "claude-opus-5-5" },
    effort: { type: "string", default: "medium" },
    "max-turns": { type: "string", default: "30" },
    "deadline-min": { type: "string", default: "8" },
    seed: { type: "string", default: "42" },
    "rejudge": { type: "boolean", default: false },
  },
});

const AGENTS: Record<string, () => EvalAgent> = {
  scu: () => new ScuAgent(),
  "claude-computer-use": () => new ClaudeComputerUseAgent(),
  "browser-use": () => new BrowserUseAgent(),
};

export const RUNS_DIR = new URL("./.runs/", import.meta.url).pathname;

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

process.on("unhandledRejection", (e) => console.error("unhandled rejection (ignored):", e instanceof Error ? e.message : e));

async function main() {
  const { tasks: all, stats } = await loadWebVoyager();
  let tasks: EvalTask[];
  if (a.tasks) {
    const ids = new Set(a.tasks.split(","));
    tasks = all.filter((t) => ids.has(t.id));
  } else tasks = sample(all, Number(a["per-site"]), Number(a.seed));
  const agentNames = a.agents!.split(",").map((s) => s.trim());
  for (const n of agentNames) if (!AGENTS[n]) throw new Error(`unknown agent ${n}`);

  const runDir = join(RUNS_DIR, a.run!);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "config.json"),
    JSON.stringify({ ...a, taskIds: tasks.map((t) => t.id), datasetStats: stats, startedAt: new Date().toISOString() }, null, 2),
  );
  console.log(`dataset: ${JSON.stringify(stats)}`);
  console.log(`running ${tasks.length} tasks x ${agentNames.length} agents -> ${runDir}`);

  const client = new Anthropic();
  const jobs = tasks.flatMap((task) => agentNames.map((agent) => ({ task, agent })));
  let next = 0;
  let done = 0;

  const worker = async () => {
    while (next < jobs.length) {
      const { task, agent } = jobs[next++]!;
      const outDir = join(runDir, agent, task.id);
      const resultPath = join(outDir, "result.json");
      const judgePath = join(outDir, "judge.json");
      let result = await readJson<AgentResult & { task: EvalTask }>(resultPath);
      if (!result) {
        const ctx: EvalContext = {
          outDir,
          deadlineMs: Number(a["deadline-min"]) * 60_000,
          maxTurns: Number(a["max-turns"]),
          model: a.model!,
          effort: a.effort as EvalContext["effort"],
        };
        // Start clean: an interrupted earlier attempt may have left screenshots the judge would read.
        await rm(outDir, { recursive: true, force: true });
        await mkdir(outDir, { recursive: true });
        try {
          // Infrastructure failures (the browser never started) are retried, not scored.
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              result = { ...(await AGENTS[agent]!().run(task, ctx)), task };
            } catch (e) {
              if (attempt === 2 || !String(e instanceof Error ? e.message : e).startsWith("infra:")) throw e;
              result = undefined;
            }
            if (result && !result.error?.startsWith("infra:")) break;
            await rm(outDir, { recursive: true, force: true });
            await mkdir(outDir, { recursive: true });
            await new Promise((r) => setTimeout(r, 5000));
          }
          if (result!.error?.startsWith("infra:")) throw new Error(result!.error);
        } catch (e) {
          // A harness crash is recorded as a failed task, not retried silently.
          result = {
            task, taskId: task.id, agent, answer: null, history: [], turns: 0, actions: 0,
            usage: { modelCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, observationTokensEst: 0 },
            costUSD: 0, wallMs: 0, screenshots: 0, error: `harness: ${e instanceof Error ? e.message : String(e)}`,
          } as AgentResult & { task: EvalTask };
        }
        await writeFile(resultPath, JSON.stringify(result, null, 2));
      }
      if (!result) continue;
      let verdict = a.rejudge ? undefined : await readJson<Verdict>(judgePath);
      if (!verdict) {
        for (let attempt = 0; attempt < 3 && !verdict; attempt++) {
          verdict = await judge(client, a["judge-model"]!, task.question, result.answer, outDir).catch((e) => {
            console.error(`judge error ${agent}/${task.id}: ${e instanceof Error ? e.message : e}`);
            return undefined;
          });
        }
        if (verdict) await writeFile(judgePath, JSON.stringify(verdict, null, 2));
      }
      done++;
      console.log(
        `[${done}/${jobs.length}] ${agent.padEnd(20)} ${task.id.padEnd(22)} ${verdict?.success ? "PASS" : "fail"}  ` +
          `$${result.costUSD.toFixed(3)}  ${(result.wallMs / 1000).toFixed(0)}s  turns=${result.turns}` +
          (result.error ? `  (${result.error.slice(0, 80)})` : ""),
      );
    }
  };
  await Promise.all(Array.from({ length: Number(a.concurrency) }, worker));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
