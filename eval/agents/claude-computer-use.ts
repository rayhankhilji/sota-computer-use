/**
 * Baseline: Claude's official computer use toolset (`computer_toolset_20260801`)
 * driving a browser viewport through screenshots and pixel coordinates.
 *
 * Follows the documented agent loop: member tool calls run in order, every
 * result echoes toolset_name, batches halt at the first failure, a screenshot
 * is attached to the last result of each batch, history is append-only (no
 * pruning, as the docs advise for Opus 5.5). Post-action waiting follows the
 * reference implementation (a fixed delay before screenshots). A browser
 * viewport has no address bar, so a small `navigate` tool is added alongside
 * the toolset (combining tools is the documented pattern).
 */
import Anthropic from "@anthropic-ai/sdk";
import { chromium, type Page } from "playwright";
import { addUsage, costUSD, emptyUsage, type Usage } from "../../src/types.js";
import { BrowserEnv } from "./browser-env.js";
import { AUTONOMY, USER_AGENT, today, type AgentResult, type EvalAgent, type EvalContext, type EvalTask } from "./common.js";

const W = 1280;
const H = 800;
/** The reference implementation waits this long after an action before taking a screenshot. */
const SCREENSHOT_DELAY_MS = 2000;
const HALT = "Not executed: an earlier computer action in this turn failed.";

const SYSTEM = (startUrl: string) => `You are operating a Chromium web browser through screenshots, mouse and keyboard to complete the user's task.
The screen is the browser viewport (${W}x${H} pixels). There is no address bar: use the navigate tool to open a URL or to go "back".
Start from ${startUrl}. Today is ${today()}.
Prefer the site's own search and filters. Verify facts on the page before answering; don't answer from memory.
When the task is complete, reply with your final answer as plain text (no tool call). Include every detail the task asks for.`;

const NAVIGATE: Anthropic.Beta.BetaTool = {
  name: "navigate",
  description: 'Open a URL in the browser, or pass "back" to go back in history.',
  strict: true,
  input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
};

const KEYMAP: Record<string, string> = {
  return: "Enter", enter: "Enter", kp_enter: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", space: "Space",
  backspace: "Backspace", delete: "Delete", del: "Delete", home: "Home", end: "End", insert: "Insert",
  page_down: "PageDown", pagedown: "PageDown", page_up: "PageUp", pageup: "PageUp",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  ctrl: "Control", control: "Control", alt: "Alt", shift: "Shift", super: "Meta", cmd: "Meta", meta: "Meta", win: "Meta",
};
const mapKey = (k: string) => KEYMAP[k.trim().toLowerCase()] ?? (k.trim().length === 1 ? k.trim() : k.trim());
const chord = (s: string) => s.split("+").map(mapKey).join("+");

type Block = Anthropic.Beta.BetaToolUseBlock & { toolset_name?: string | null };
type ResultContent = Anthropic.Beta.BetaToolResultBlockParam["content"];

export class ClaudeComputerUseAgent implements EvalAgent {
  readonly name = "claude-computer-use";

  async run(task: EvalTask, ctx: EvalContext): Promise<AgentResult> {
    const t0 = performance.now();
    const env = new BrowserEnv(ctx.outDir);
    await env.start();
    const client = new Anthropic();
    const browser = await chromium.connectOverCDP(env.cdpUrl);
    const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, userAgent: USER_AGENT, locale: "en-US", ...ctx.contextOptions });
    env.track(context);
    let page: Page = await context.newPage();
    context.on("page", (p) => (page = p));
    page.on("dialog", (d) => void d.dismiss().catch(() => {}));
    let cursor: [number, number] = [W / 2, H / 2];
    let dirty = false;
    let usage: Usage = emptyUsage();
    const history: string[] = [];
    let actions = 0;
    let turns = 0;
    let answer: string | null = null;
    let error: string | undefined;

    const screenshot = async (): Promise<Anthropic.Beta.BetaImageBlockParam> => {
      if (dirty) await new Promise((r) => setTimeout(r, SCREENSHOT_DELAY_MS));
      dirty = false;
      const img = await page.screenshot({ type: "jpeg", quality: 75, scale: "css", timeout: 15000 });
      return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: img.toString("base64") } };
    };
    const clamp = (c: unknown): [number, number] => {
      const [x, y] = (Array.isArray(c) ? c : cursor) as number[];
      return [Math.max(0, Math.min(W - 1, Number(x))), Math.max(0, Math.min(H - 1, Number(y)))];
    };
    const withModifiers = async (mods: unknown, fn: () => Promise<void>) => {
      const keys = typeof mods === "string" && mods ? mods.split("+").map(mapKey) : [];
      for (const k of keys) await page.keyboard.down(k);
      try {
        await fn();
      } finally {
        for (const k of keys.reverse()) await page.keyboard.up(k);
      }
    };

    const exec = async (b: Block): Promise<ResultContent> => {
      const i = b.input as Record<string, unknown>;
      if (!b.toolset_name && b.name === "navigate") {
        const url = String(i.url);
        if (url === "back") await page.goBack({ timeout: 30000 }).catch(() => {});
        else await page.goto(/^https?:/i.test(url) ? url : `https://${url}`, { waitUntil: "domcontentloaded", timeout: 45000 });
        dirty = true;
        return `Navigated. Current URL: ${page.url()}`;
      }
      if (b.toolset_name !== "computer") throw new Error(`unknown tool ${b.name}`);
      const click = async (button: "left" | "right" | "middle", clickCount: number) => {
        cursor = clamp(i.coordinate);
        await withModifiers(i.text, () => page.mouse.click(cursor[0], cursor[1], { button, clickCount }));
      };
      switch (b.name) {
        case "screenshot":
          return [await screenshot()];
        case "zoom": {
          const [x0, y0, x1, y1] = (i.region as number[]).map(Number) as [number, number, number, number];
          const clip = { x: Math.max(0, x0), y: Math.max(0, y0), width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
          const img = await page.screenshot({ type: "jpeg", quality: 80, clip, scale: "device" });
          return [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: img.toString("base64") } }];
        }
        case "left_click": await click("left", 1); break;
        case "right_click": await click("right", 1); break;
        case "middle_click": await click("middle", 1); break;
        case "double_click": await click("left", 2); break;
        case "triple_click": await click("left", 3); break;
        case "mouse_move":
          cursor = clamp(i.coordinate);
          await page.mouse.move(cursor[0], cursor[1]);
          break;
        case "left_click_drag": {
          const s = clamp(i.start_coordinate);
          cursor = clamp(i.coordinate);
          await page.mouse.move(s[0], s[1]);
          await page.mouse.down();
          await page.mouse.move(cursor[0], cursor[1], { steps: 12 });
          await page.mouse.up();
          break;
        }
        case "left_mouse_down": await page.mouse.down(); break;
        case "left_mouse_up": await page.mouse.up(); break;
        case "cursor_position": return `X=${Math.round(cursor[0])}, Y=${Math.round(cursor[1])}`;
        case "scroll": {
          if (i.coordinate) cursor = clamp(i.coordinate);
          await page.mouse.move(cursor[0], cursor[1]);
          const n = Number(i.scroll_amount ?? 3) * 100;
          const d = String(i.scroll_direction);
          await withModifiers(i.text, () => page.mouse.wheel(d === "left" ? -n : d === "right" ? n : 0, d === "up" ? -n : d === "down" ? n : 0));
          break;
        }
        case "type": await page.keyboard.type(String(i.text), { delay: 5 }); break;
        case "key": {
          const repeat = Math.min(100, Number(i.repeat ?? 1));
          for (const part of String(i.text).split(" ").filter(Boolean)) for (let r = 0; r < repeat; r++) await page.keyboard.press(chord(part));
          break;
        }
        case "hold_key": {
          const k = chord(String(i.text));
          await page.keyboard.down(k);
          await new Promise((r) => setTimeout(r, Math.min(5, Number(i.duration ?? 1)) * 1000));
          await page.keyboard.up(k);
          break;
        }
        case "wait":
          await new Promise((r) => setTimeout(r, Math.min(10, Number(i.duration ?? 1)) * 1000));
          break;
        default:
          throw new Error(`unsupported member ${b.name}`);
      }
      dirty = true;
      return "OK";
    };

    try {
      await page.goto(task.startUrl, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
      dirty = true;
      const messages: Anthropic.Beta.BetaMessageParam[] = [
        { role: "user", content: [{ type: "text", text: `TASK: ${task.question}\n${AUTONOMY}\nCurrent URL: ${page.url()}` }, await screenshot()] },
      ];
      while (turns < ctx.maxTurns) {
        if (performance.now() - t0 > ctx.deadlineMs) {
          error = `deadline (${ctx.deadlineMs}ms) reached`;
          break;
        }
        const res = await client.beta.messages.create({
          model: ctx.model,
          max_tokens: 16000,
          system: SYSTEM(task.startUrl),
          tools: [{ type: "computer_toolset_20260801" }, NAVIGATE],
          cache_control: { type: "ephemeral" },
          output_config: { effort: ctx.effort },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          messages,
        });
        turns++;
        usage = addUsage(usage, {
          modelCalls: 1,
          inputTokens: res.usage.input_tokens,
          outputTokens: res.usage.output_tokens,
          cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
        });
        messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
        if (res.stop_reason === "refusal") {
          error = "model declined";
          break;
        }
        const calls = res.content.filter((b): b is Block => b.type === "tool_use");
        if (!calls.length) {
          answer = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n").trim() || null;
          break;
        }
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        let failed = false;
        for (const b of calls) {
          const base = { type: "tool_result" as const, tool_use_id: b.id, ...(b.toolset_name ? { toolset_name: b.toolset_name } : {}) };
          if (failed) {
            results.push({ ...base, is_error: true, content: HALT });
            continue;
          }
          try {
            const content = await exec(b);
            actions++;
            history.push(`${b.name} ${JSON.stringify(b.input)}`);
            results.push({ ...base, content });
          } catch (e) {
            failed = true;
            history.push(`${b.name} ${JSON.stringify(b.input)} -> error`);
            results.push({ ...base, is_error: true, content: e instanceof Error ? e.message.split("\n")[0]!.slice(0, 300) : String(e) });
          }
        }
        // Attach the current screen to the last successful result, as the docs suggest, so Claude
        // always sees the outcome without another round trip.
        const last = [...results].reverse().find((r) => !r.is_error);
        const lastCall = calls[calls.length - 1]!;
        if (last && lastCall.name !== "screenshot" && lastCall.name !== "zoom") {
          const prior = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : (last.content ?? []);
          last.content = [...prior, { type: "text", text: `Current URL: ${page.url()}` }, await screenshot()];
        }
        messages.push({ role: "user", content: results });
      }
      if (answer === null && !error) error = `turn limit (${ctx.maxTurns}) reached`;
      // A recorded HAR is written when its context closes, which must happen before the browser goes away.
      if (ctx.contextOptions?.recordHar) await context.close().catch(() => {});
      await env.stop(); // final frame for the judge
    } catch (e) {
      error = e instanceof Error ? e.message.split("\n")[0] : String(e);
    } finally {
      await context.close().catch(() => {}); // writes a recorded HAR
      await env.stop();
      await browser.close().catch(() => {});
    }
    return {
      taskId: task.id,
      agent: this.name,
      answer,
      history,
      turns,
      actions,
      usage,
      costUSD: costUSD(usage),
      wallMs: performance.now() - t0,
      screenshots: env.shots.n,
      error,
    };
  }
}
