/**
 * Claude as the interpreter.
 *
 * Design choices that follow from the theory:
 *  - Observations are semantic text with deltas, never screenshots.
 *  - Actions are element-id pointers (a few bits), not pixel coordinates.
 *  - The conversation is append-only, so every turn reads the cached prefix.
 *  - The model may batch several actions per turn when it can already see
 *    every target (fill a whole form in one call).
 */
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Action, Usage } from "../types.js";
import type { Decision, Extractor, Policy } from "./policy.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeOptions {
  model?: string;
  effort?: Effort;
  maxTokens?: number;
  client?: Anthropic;
}

const SYSTEM = `You operate a web browser to complete the user's goal.

You never see pixels. Each observation is a semantic snapshot:
  PAGE <url> / TITLE <title> / VIEW <scroll position>
  ELEMENTS: one line per interactive element: [id] role "accessible name" value=... options=[...]
  TEXT: visible non-interactive text, table rows joined with " | ".
After your first observation you usually receive only a DELTA against the last one you saw:
  "+ [id] ..." appeared, "~ [id] ..." changed, "- [id] [id]" disappeared, "+ text:" / "- text:" for text.
  "SAME PAGE" means the rest of the page is unchanged. A full snapshot is sent whenever the page changes.

Act only through the tools, addressing elements by their [id].
- Batch: when you can already see every element you need (for example all fields of a form), call several tools in one turn, in order. Actions run sequentially; if one fails or the page navigates, the rest are skipped and you get a new observation.
- Do not invent ids. The snapshot covers roughly one screen above to two screens below the viewport; scroll to reach elements further away.
- To read content (articles, recipes, specs, lists, prices, tables), call read_page instead of scrolling: it returns the whole page's text in one step, or with a query only the matching parts. It changes nothing, so batch it after actions on the same page.
- If what you need is not visible, act to reveal it (scroll, search, open a menu, dismiss a cookie banner). navigate to "back" goes back in history.
- Prefer the site's own search and filters over browsing. Verify facts on the page before answering; don't answer from memory.
- "Latest", "most recent", "newest": sort by date where the site allows, and check the dates you see rather than trusting order.
- Before done, leave the page that shows the answer open and the answer on screen (read_page with a query scrolls the passage into view): the run is reviewed from screenshots.
- When the goal is achieved, call done with the answer the user asked for (or a one-line confirmation). If it is impossible, call fail.
- For precise data (lists, tables, attributes, counts, dates), run_js with selectors is often one step where scrolling and reading would take many. Combine discovery and extraction in one call.
- Evidence: verify the outcome after actions (did the filter apply, did the page change?). Check final claims against what you observed: filters, dates, identities, counts. Never fill a value from memory. If something is blocked or not found, say so plainly.
- Be brief. Do not narrate.`;

const idField = z.string().describe('Element id, e.g. "12" for [12]');
const Schemas = {
  click: z.object({ id: idField }),
  type_text: z.object({
    id: idField,
    text: z.string(),
    submit: z.boolean().describe("Press Enter after typing"),
  }),
  select_option: z.object({ id: idField, option: z.string().describe("Visible option label") }),
  navigate: z.object({ url: z.string() }),
  scroll: z.object({ direction: z.enum(["up", "down"]) }),
  run_js: z.object({ code: z.string() }),
  read_page: z.object({ query: z.string().describe("Words to look for, or empty for the whole page") }),
  press_key: z.object({ key: z.string() }),
  done: z.object({ result: z.string().describe("The answer or a one-line confirmation") }),
  fail: z.object({ reason: z.string() }),
};
type ToolName = keyof typeof Schemas;

const TOOLS: Anthropic.Beta.BetaTool[] = (
  [
    ["click", "Click an element.", { id: { type: "string", description: 'Element id, e.g. "12"' } }, ["id"]],
    [
      "type_text",
      "Replace the contents of a text field.",
      {
        id: { type: "string", description: 'Element id, e.g. "12"' },
        text: { type: "string" },
        submit: { type: "boolean", description: "Press Enter after typing" },
      },
      ["id", "text", "submit"],
    ],
    [
      "select_option",
      "Choose an option in a select element by its visible label.",
      { id: { type: "string" }, option: { type: "string" } },
      ["id", "option"],
    ],
    ["navigate", 'Go to a URL, or "back" to go back in history.', { url: { type: "string" } }, ["url"]],
    ["scroll", "Scroll the page by most of a screen.", { direction: { type: "string", enum: ["up", "down"] } }, ["direction"]],
    [
      "run_js",
      "Run JavaScript in the current page and get the returned value as JSON (max 12000 chars). The code is an async function body: use `return`. Use it for exact extraction (querySelectorAll, attributes, tables, sorting/filtering), or for controls the other tools can't operate. Return only what you need.",
      { code: { type: "string" } },
      ["code"],
    ],
    [
      "read_page",
      "Read the current page's text: all of it (query empty), or only the parts matching the query words, with context. Use it to read content instead of scrolling.",
      { query: { type: "string", description: "Words to look for; empty string for the whole page" } },
      ["query"],
    ],
    ["press_key", 'Press a key or chord on the focused element, e.g. "Enter", "Escape", "ArrowDown".', { key: { type: "string" } }, ["key"]],
    ["done", "Finish: the goal is achieved.", { result: { type: "string" } }, ["result"]],
    ["fail", "Give up: the goal cannot be achieved.", { reason: { type: "string" } }, ["reason"]],
  ] as const
).map(([name, description, properties, required]) => ({
  name,
  description,
  strict: true,
  input_schema: { type: "object" as const, properties: properties as Record<string, unknown>, required: [...required], additionalProperties: false },
}));

function toAction(name: ToolName, input: unknown): Action {
  switch (name) {
    case "click":
      return { kind: "click", id: Schemas.click.parse(input).id };
    case "type_text": {
      const v = Schemas.type_text.parse(input);
      return { kind: "type", id: v.id, text: v.text, submit: v.submit };
    }
    case "select_option": {
      const v = Schemas.select_option.parse(input);
      return { kind: "select", id: v.id, option: v.option };
    }
    case "navigate":
      return { kind: "navigate", url: Schemas.navigate.parse(input).url };
    case "scroll":
      return { kind: "scroll", direction: Schemas.scroll.parse(input).direction };
    case "run_js":
      return { kind: "js", code: Schemas.run_js.parse(input).code };
    case "read_page":
      return { kind: "read", query: Schemas.read_page.parse(input).query || undefined };
    case "press_key":
      return { kind: "key", key: Schemas.press_key.parse(input).key };
    case "done":
      return { kind: "done", result: Schemas.done.parse(input).result };
    case "fail":
      return { kind: "fail", reason: Schemas.fail.parse(input).reason };
  }
}

function usageOf(u: Anthropic.Beta.BetaUsage): Partial<Usage> {
  return {
    modelCalls: 1,
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
}

abstract class ClaudeBase {
  protected client: Anthropic;
  protected model: string;
  protected effort: Effort;
  protected maxTokens: number;
  constructor(o: ClaudeOptions = {}) {
    this.client = o.client ?? new Anthropic();
    this.model = o.model ?? "claude-opus-5-5";
    this.effort = o.effort ?? "medium";
    this.maxTokens = o.maxTokens ?? 16000;
  }

  protected call(system: string, messages: Anthropic.Beta.BetaMessageParam[], tools?: Anthropic.Beta.BetaTool[]) {
    return this.client.beta.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      system: [{ type: "text", text: system }],
      tools,
      tool_choice: tools ? { type: "auto" } : undefined,
      // Automatic caching: the conversation is append-only, so each turn reads the previous prefix.
      cache_control: { type: "ephemeral" },
      output_config: { effort: this.effort },
      // Opt into server-side refusal fallbacks; the API re-runs a declined request on a fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages,
    });
  }
}

export class ClaudePolicy extends ClaudeBase implements Policy {
  readonly name: string;
  private messages: Anthropic.Beta.BetaMessageParam[] = [];
  private pending: Anthropic.Beta.BetaToolUseBlock[] = [];
  private nudges = 0;

  constructor(o: ClaudeOptions = {}) {
    super(o);
    this.name = `claude:${this.model}:${this.effort}`;
  }

  begin(goal: string, observation: string, context?: string): void {
    const parts = [`GOAL: ${goal}`];
    if (context) parts.push(context);
    parts.push(observation);
    this.messages = [{ role: "user", content: parts.join("\n\n") }];
    this.pending = [];
    this.nudges = 0;
  }

  feedback(results: string[], observation: string): void {
    const content: Anthropic.Beta.BetaContentBlockParam[] = this.pending.map((b, i) => ({
      type: "tool_result",
      tool_use_id: b.id,
      content: results[i] ?? "skipped",
      is_error: /^(error|skipped)\b/.test(results[i] ?? "skipped"),
    }));
    content.push({ type: "text", text: observation });
    this.messages.push({ role: "user", content });
    this.pending = [];
  }

  async decide(): Promise<Decision> {
    const res = await this.call(SYSTEM, this.messages, TOOLS);
    const usage = usageOf(res.usage);
    // Append the full content unchanged: thinking blocks must be passed back as-is.
    this.messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });

    if (res.stop_reason === "refusal") {
      return { actions: [{ kind: "fail", reason: "model declined the request" }], usage };
    }
    if (res.stop_reason === "max_tokens") {
      // A runaway turn: drop it (it is never sent back, so thinking stays valid) and ask once for brevity.
      this.messages.pop();
      if (this.nudges++ >= 2) return { actions: [{ kind: "fail", reason: "model output kept exceeding max_tokens" }], usage };
      const last = this.messages[this.messages.length - 1]!;
      const note = { type: "text" as const, text: "(Your previous reply was cut off at the output limit. Keep this turn short: act with tools, and put long answers only in done.)" };
      const prior = (typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : (last.content ?? [])) as Anthropic.Beta.BetaContentBlockParam[];
      last.content = [...prior, note];
      const again = await this.decide();
      return { ...again, usage: sum(usage, again.usage) };
    }
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (calls.length === 0) {
      // tool_choice auto does not guarantee a call; ask once more, then give up.
      if (this.nudges++ >= 2) return { actions: [{ kind: "fail", reason: "model stopped calling tools" }], usage };
      this.messages.push({ role: "user", content: "Respond with a tool call." });
      const again = await this.decide();
      return { ...again, usage: sum(usage, again.usage) };
    }
    const actions: Action[] = [];
    const errors: (string | null)[] = [];
    for (const c of calls) {
      try {
        if (!(c.name in Schemas)) throw new Error(`unknown tool ${c.name}`);
        actions.push(toAction(c.name as ToolName, c.input));
        errors.push(null);
      } catch (e) {
        errors.push(`INVALID_INPUT: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
      }
    }
    if (errors.some((e) => e !== null)) {
      // Never run a partially valid batch: return errors and let the model re-issue it.
      if (this.nudges++ >= 2) return { actions: [{ kind: "fail", reason: "model kept sending invalid tool input" }], usage };
      this.messages.push({
        role: "user",
        content: calls.map((c, i) => ({
          type: "tool_result" as const,
          tool_use_id: c.id,
          content: errors[i] ?? "skipped: another call in this batch was invalid; re-issue it",
          is_error: true,
        })),
      });
      const again = await this.decide();
      return { ...again, usage: sum(usage, again.usage) };
    }
    this.pending = calls;
    const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join(" ");
    return { actions, usage, note: text || undefined };
  }
}

/** One call, one observation, no history: the cheap tail path for compiled habits. */
export class ClaudeExtractor extends ClaudeBase implements Extractor {
  constructor(o: ClaudeOptions = {}) {
    super({ effort: "low", maxTokens: 2000, ...o });
  }
  async extract(goal: string, observation: string) {
    const res = await this.call(
      "Answer with only the requested value, taken from the page snapshot. No explanation.",
      [{ role: "user", content: `GOAL (already completed): ${goal}\n\nFINAL PAGE:\n${observation}\n\nWhat result should be reported to the user?` }],
    );
    const result = res.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("")
      .trim();
    return { result, usage: usageOf(res.usage) };
  }
}

function sum(a: Partial<Usage>, b: Partial<Usage>): Partial<Usage> {
  const out: Partial<Usage> = { ...a };
  for (const [k, v] of Object.entries(b) as [keyof Usage, number][]) out[k] = (out[k] ?? 0) + v;
  return out;
}
