/** Our agent: semantic perception with deltas, element-id actions, event-driven settle. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillLibrary } from "../../src/compiler/library.js";
import { ClaudeExtractor, ClaudePolicy } from "../../src/policy/claude.js";
import { Runtime } from "../../src/runtime.js";
import { BrowserSubstrate } from "../../src/substrate/browser.js";
import { AUTONOMY, Shots, today, type AgentResult, type EvalAgent, type EvalContext, type EvalTask } from "./common.js";

export const LIVE_SETTLE = { quietMs: 250, maxDomWaitMs: 2000, timeoutMs: 6000 };
export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

export class ScuAgent implements EvalAgent {
  readonly name = "scu";

  async run(task: EvalTask, ctx: EvalContext): Promise<AgentResult> {
    const t0 = performance.now();
    const shots = new Shots(ctx.outDir);
    const sub = new BrowserSubstrate({ settle: LIVE_SETTLE, userAgent: USER_AGENT });
    const libDir = await mkdtemp(join(tmpdir(), "scu-eval-"));
    await sub.launch();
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
          onStep: async () => {
            await shots.save(await sub.screenshot()).catch(() => {});
          },
        },
      );
      const goal = `${task.question}\n(Today is ${today()}. Start from ${task.startUrl}. When finished, call done with the complete answer.)\n${AUTONOMY}`;
      const r = await rt.run({ template: goal, params: {}, startUrl: task.startUrl });
      // Final state, so the judge sees where the agent ended.
      await shots.save(await sub.screenshot()).catch(() => {});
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
        screenshots: shots.n,
        error: r.success ? undefined : r.result,
      };
    } finally {
      await sub.close();
      await rm(libDir, { recursive: true, force: true });
    }
  }
}
