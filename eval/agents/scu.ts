/** Our agent: semantic perception with deltas, element-id actions, event-driven settle. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillLibrary } from "../../src/compiler/library.js";
import { ClaudeExtractor, ClaudePolicy } from "../../src/policy/claude.js";
import { Runtime } from "../../src/runtime.js";
import { BrowserSubstrate } from "../../src/substrate/browser.js";
import { BrowserEnv } from "./browser-env.js";
import { AUTONOMY, USER_AGENT, today, type AgentResult, type EvalAgent, type EvalContext, type EvalTask } from "./common.js";

export const LIVE_SETTLE = { quietMs: 250, maxDomWaitMs: 2000, timeoutMs: 6000 };
export { USER_AGENT } from "./common.js";

export class ScuAgent implements EvalAgent {
  readonly name = "scu";

  async run(task: EvalTask, ctx: EvalContext): Promise<AgentResult> {
    const t0 = performance.now();
    const env = new BrowserEnv(ctx.outDir);
    await env.start();
    const sub = new BrowserSubstrate({ settle: LIVE_SETTLE, userAgent: USER_AGENT, cdpUrl: env.cdpUrl });
    const libDir = await mkdtemp(join(tmpdir(), "scu-eval-"));
    await sub.launch();
    env.track(sub.context);
    try {
      const rt = new Runtime(
        sub,
        new SkillLibrary(libDir),
        () => new ClaudePolicy({ model: ctx.model, effort: ctx.effort }),
        new ClaudeExtractor({ model: ctx.model }),
        {
          compile: false, // every benchmark task is unique; this measures the interpreter path
          maxTurns: ctx.maxTurns,
          deadlineMs: ctx.deadlineMs,
        },
      );
      const goal = `${task.question}\n(Today is ${today()}. Start from ${task.startUrl}. When finished, call done with the complete answer.)\n${AUTONOMY}`;
      const r = await rt.run({ template: goal, params: {}, startUrl: task.startUrl });
      await env.stop(); // final frame for the judge
      return {
        taskId: task.id,
        agent: this.name,
        answer: r.success ? r.result : null,
        history: r.history,
        turns: r.turns,
        actions: r.actions,
        usage: r.usage,
        costUSD: r.costUSD,
        wallMs: performance.now() - t0,
        screenshots: env.shots.n,
        error: r.success ? undefined : r.result,
      };
    } finally {
      await env.stop();
      await sub.close().catch(() => {});
      await rm(libDir, { recursive: true, force: true });
    }
  }
}
