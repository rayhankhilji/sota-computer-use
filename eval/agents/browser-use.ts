/**
 * Baseline: Browser Use (open source, 1.x) running Claude. The harness launches
 * Chromium with a CDP port, Browser Use attaches to it, and the harness records
 * a screenshot every few seconds for the judge (Browser Use only screenshots
 * when it chooses to).
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { emptyUsage, costUSD, type Usage } from "../../src/types.js";
import { BrowserEnv } from "./browser-env.js";
import { AUTONOMY, today, type AgentResult, type EvalAgent, type EvalContext, type EvalTask } from "./common.js";

const PYTHON = process.env.BROWSER_USE_PYTHON ?? "/home/user/bu-venv/bin/python";
const SCRIPT = new URL("./browser_use_agent.py", import.meta.url).pathname;


export class BrowserUseAgent implements EvalAgent {
  readonly name = "browser-use";

  async run(task: EvalTask, ctx: EvalContext): Promise<AgentResult> {
    const t0 = performance.now();
    await mkdir(ctx.outDir, { recursive: true });
    const env = new BrowserEnv(ctx.outDir);
    let error: string | undefined;
    let out: Record<string, unknown> = {};
    try {
      await env.start();
      // Same protocol as the other agents: the task's website is already open when the agent starts.
      await env.open(task.startUrl);
      const spec = join(ctx.outDir, "spec.json");
      const outFile = join(ctx.outDir, "browser_use_out.json");
      await writeFile(
        spec,
        JSON.stringify({
          task: `${task.question}\n${AUTONOMY}`,
          start_url: task.startUrl,
          cdp_url: env.cdpUrl,
          model: ctx.model,
          reasoning: ctx.effort === "low" || ctx.effort === "medium" || ctx.effort === "high" ? ctx.effort : "high",
          max_steps: ctx.maxTurns,
          timeout_s: Math.round(ctx.deadlineMs / 1000),
          today: today(),
        }),
      );
      await new Promise<void>((resolve) => {
        const py = spawn(PYTHON, [SCRIPT, spec, outFile], {
          stdio: ["ignore", "ignore", "pipe"],
          env: { ...process.env, ANONYMIZED_TELEMETRY: "false", BROWSER_USE_SETUP_LOGGING: "false" },
        });
        let stderr = "";
        py.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
        const kill = setTimeout(() => py.kill("SIGKILL"), ctx.deadlineMs + 60_000);
        py.on("exit", async () => {
          clearTimeout(kill);
          await writeFile(join(ctx.outDir, "browser_use_stderr.log"), stderr).catch(() => {});
          resolve();
        });
      });
      await env.stop(); // final frame for the judge
      out = JSON.parse(await readFile(outFile, "utf8").catch(() => "{}"));
      if (out.error) error = String(out.error);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      await env.stop();
    }
    const u = (out.usage ?? {}) as Record<string, number>;
    // Anthropic reports input excluding cache reads/writes; Pydantic AI's 'input' may include them, so subtract.
    const cacheRead = u.cache_read ?? 0;
    const cacheWrite = u.cache_write ?? 0;
    const usage: Usage = {
      ...emptyUsage(),
      modelCalls: u.requests ?? 0,
      inputTokens: Math.max(0, (u.input ?? 0) - cacheRead - cacheWrite),
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: u.output ?? 0,
    };
    const answer = typeof out.answer === "string" && out.answer.trim() ? out.answer : null;
    return {
      taskId: task.id,
      agent: this.name,
      answer,
      history: (out.history as string[]) ?? [],
      turns: Number(out.steps ?? 0),
      actions: ((out.history as string[]) ?? []).length,
      usage,
      costUSD: costUSD(usage),
      wallMs: performance.now() - t0,
      screenshots: env.shots.n,
      error: answer ? undefined : (error ?? String(out.status ?? "no answer")),
    };
  }
}
