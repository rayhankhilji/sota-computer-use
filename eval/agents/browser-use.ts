/**
 * Baseline: Browser Use (open source, 1.x) running Claude. The harness launches
 * Chromium with a CDP port, Browser Use attaches to it, and the harness records
 * a screenshot every few seconds for the judge (Browser Use only screenshots
 * when it chooses to).
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { emptyUsage, costUSD, type Usage } from "../../src/types.js";
import { AUTONOMY, Shots, today, type AgentResult, type EvalAgent, type EvalContext, type EvalTask } from "./common.js";
import { USER_AGENT } from "./scu.js";

const PYTHON = process.env.BROWSER_USE_PYTHON ?? "/home/user/bu-venv/bin/python";
const CHROME = process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const SCRIPT = new URL("./browser_use_agent.py", import.meta.url).pathname;
const SHOT_EVERY_MS = 3000;

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

export class BrowserUseAgent implements EvalAgent {
  readonly name = "browser-use";

  async run(task: EvalTask, ctx: EvalContext): Promise<AgentResult> {
    const t0 = performance.now();
    await mkdir(ctx.outDir, { recursive: true });
    const shots = new Shots(ctx.outDir);
    const port = await freePort();
    const profile = await mkdtemp(join(tmpdir(), "bu-profile-"));
    const chrome = spawn(
      CHROME,
      [
        "--headless=new",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        "--window-size=1280,800",
        `--user-agent=${USER_AGENT}`,
        "--no-first-run",
        "--no-default-browser-check",
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    let watcher: Browser | undefined;
    let timer: NodeJS.Timeout | undefined;
    let error: string | undefined;
    let out: Record<string, unknown> = {};
    try {
      // Wait for the CDP endpoint, then attach a screenshot recorder.
      for (let i = 0; i < 50 && !watcher; i++) {
        watcher = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
        if (!watcher) await new Promise((r) => setTimeout(r, 200));
      }
      if (!watcher) throw new Error("infra: chromium did not start");
      const snap = async () => {
        try {
          const pages = watcher!.contexts().flatMap((c) => c.pages()).filter((p) => !p.url().startsWith("about:"));
          const p = pages[pages.length - 1];
          if (p) await shots.save(await p.screenshot({ type: "jpeg", quality: 60, timeout: 5000 }));
        } catch {
          // page mid-navigation or closed; the next tick retries
        }
      };
      timer = setInterval(() => void snap(), SHOT_EVERY_MS);

      const spec = join(ctx.outDir, "spec.json");
      const outFile = join(ctx.outDir, "browser_use_out.json");
      await writeFile(
        spec,
        JSON.stringify({
          task: `${task.question}\n${AUTONOMY}`,
          start_url: task.startUrl,
          cdp_url: `http://127.0.0.1:${port}`,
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
      clearInterval(timer);
      await snap();
      out = JSON.parse(await readFile(outFile, "utf8").catch(() => "{}"));
      if (out.error) error = String(out.error);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      if (timer) clearInterval(timer);
      await watcher?.close().catch(() => {});
      chrome.kill("SIGKILL");
      await rm(profile, { recursive: true, force: true }).catch(() => {});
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
      screenshots: shots.n,
      error: answer ? undefined : (error ?? String(out.status ?? "no answer")),
    };
  }
}
