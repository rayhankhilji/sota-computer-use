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
import type { ToolProvider } from "../tools/host.js";
import type { Action, Usage } from "../types.js";
import type { Decision, Extractor, Policy } from "./policy.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeOptions {
  model?: string;
  effort?: Effort;
  maxTokens?: number;
  client?: Anthropic;
  /** Tools served by the runtime (workspace, fleet, ...). */
  tools?: ToolProvider;
  /** Long-task mode: planning, files as memory, evidence rules. */
  longHorizon?: boolean;
  /** Server-side compaction once the prompt reaches this many input tokens. */
  compactAt?: number;
}

const LONG_HORIZON = `
LONG TASKS
- Start by writing PLAN.md: a numbered checklist of every explicit requirement in the task: each item or field to record, each deliverable, each rule and each prohibition. Mark items [x] as you finish them and note blockers.
- Right after PLAN.md, create every deliverable file the task asks for (headers or section skeletons), then fill them as you go, so a usable partial result always exists. Split your effort across all deliverables; never spend it all on one.
- Save findings to files as you go (append_file). Your conversation is summarized from time to time, but files are kept whole.
- Work in bulk: gather the list of things to examine, then read them together with read_pages, rather than visiting pages one at a time.
- Evidence: every fact you deliver must come from a page you opened in this session (a read_pages quote, read_page text, a run_js result). Never fill values from memory. Mark anything you could not verify, and say why (blocked, not shown, conflicting).
- Completeness is graded item by item. Cover the whole scope the task names: every results page, every listed entry, every submenu or expandable section in scope. A "gap" is only for content you tried and could not reach; never skip reachable content to save time. Use the time and budget you have.
- Observed vs inferred: copy names, codes and values exactly as displayed. A value you computed or assumed is not an observation: label it as derived (with how) or as an assumption, and never write "shown", "matched" or "confirmed" unless you saw it on the page at that point. Do not assert relationships (requires, bundled with, excludes) the page did not state.
- Keep evidence visible: when you extract data with run_js, return it compactly enough to fit (filter, slice, paginate), so each value you deliver appears in a tool result.
- Obey the task's prohibitions (stay logged out, no purchases, and so on).
- If a site blocks you (CAPTCHA, bot check), use another legitimate route (another search engine, a different page or source) and log the block in your deliverables. Never try to defeat the check.
- Finish: re-read PLAN.md, check every item against your files, fix gaps, then call done with a summary of the findings and the list of deliverable files.`;

const COMPACTION_INSTRUCTIONS = `Summarize the browsing session so far for the agent that continues it. Preserve exactly: the task's requirements and prohibitions; every workspace file written and what it holds; every concrete fact gathered that is not yet in a file (values, names, prices, URLs, dates, counts), verbatim; which sources were blocked or failed and why; the current page; what remains to do, in order. Drop page snapshots and navigation detail that no longer matter.`;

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
- Changes (submit, save, post, delete, update): make them through the page's own controls (forms, fields, editors, buttons), not by sending HTTP requests yourself from run_js or setting values through page internals: a value set by script is often not saved. After the action, confirm on the page that the change took effect (a success message, the new value shown, the item gone) before you report it. If it did not, retry another way or report that it failed.
- To reach a filtered, sorted or searched view, use the site's own controls (filters, sort menus, search) rather than writing the URL by hand.
- Copy values exactly as the site shows them, in full (complete names including variant or size suffixes, full option labels), and return only what was asked.
- Choosing among options (forums, categories, products, statuses, menu items): prefer the one whose name matches the task's wording exactly; if none does, take the closest match (a "games" forum may be named "gaming") rather than reporting it missing. Go to the most specific page the task names (the subcategory, not its parent).
- Creating: if the task asks you to add or create something (a new size, colour, option, post, record) that does not exist yet, create it; its absence is expected. Report NOT_FOUND only when something the task presupposes is missing.
- Lists and counts: cover every page of results and every match; compare your count with the site's own totals before answering.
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
  const out = {
    modelCalls: 1,
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
  // Server-side compaction is billed separately and is not in the top-level fields.
  for (const it of (u.iterations ?? []) as { type?: string; input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }[]) {
    if (it.type !== "compaction") continue;
    out.inputTokens += it.input_tokens ?? 0;
    out.outputTokens += it.output_tokens ?? 0;
    out.cacheReadTokens += it.cache_read_input_tokens ?? 0;
    out.cacheWriteTokens += it.cache_creation_input_tokens ?? 0;
  }
  return out;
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

  protected call(system: string, messages: Anthropic.Beta.BetaMessageParam[], tools?: Anthropic.Beta.BetaTool[], compactAt?: number) {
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
      betas: compactAt ? ["server-side-fallback-2026-07-01", "compact-2026-01-12"] : ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // Long runs: the API summarizes older context server-side once the prompt passes the trigger.
      ...(compactAt
        ? { context_management: { edits: [{ type: "compact_20260112" as const, trigger: { type: "input_tokens" as const, value: compactAt }, instructions: COMPACTION_INSTRUCTIONS }] } }
        : {}),
      messages,
    });
  }
}

export class ClaudePolicy extends ClaudeBase implements Policy {
  readonly name: string;
  private messages: Anthropic.Beta.BetaMessageParam[] = [];
  private pending: Anthropic.Beta.BetaToolUseBlock[] = [];
  private nudges = 0;
  private extra?: ToolProvider;
  private system: string;
  private tools: Anthropic.Beta.BetaTool[];
  private compactAt?: number;

  constructor(o: ClaudeOptions = {}) {
    super(o);
    this.name = `claude:${this.model}:${this.effort}`;
    this.extra = o.tools;
    this.tools = [...TOOLS, ...(o.tools?.tools ?? [])];
    this.system = SYSTEM + (o.tools?.guidance ? `\n\n${o.tools.guidance}` : "") + (o.longHorizon ? `\n${LONG_HORIZON}` : "");
    this.compactAt = o.compactAt;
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
    const res = await this.call(this.system, this.messages, this.tools, this.compactAt);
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
        if (this.extra?.tools.some((t) => t.name === c.name)) actions.push({ kind: "tool", name: c.name, input: (c.input ?? {}) as Record<string, unknown> });
        else if (!(c.name in Schemas)) throw new Error(`unknown tool ${c.name}`);
        else actions.push(toAction(c.name as ToolName, c.input));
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
