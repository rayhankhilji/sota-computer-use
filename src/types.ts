/**
 * Core vocabulary shared by every layer.
 *
 * The system is organised around one loop: predict, act cheaply, and only pay
 * for intelligence when a prediction fails. These types are the currency that
 * moves between the substrate (the computer), perception (what we tell the
 * model), the policy (the model), and the compiler (habits).
 */

/** One interactive element, as the agent sees it. `id` is stable for the lifetime of a page. */
export interface ElementInfo {
  id: string;
  role: string;
  name: string;
  tag: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  /** Options for <select>, so the model can pick one without opening it. */
  options?: string[];
  /** Locator hints the compiler uses to re-find this element later. Never shown to the model. */
  hints: {
    htmlId?: string;
    nameAttr?: string;
    testId?: string;
    placeholder?: string;
    href?: string;
    type?: string;
  };
}

/** A semantic snapshot of the screen: what a pixel screenshot encodes, minus the pixels. */
export interface Observation {
  url: string;
  title: string;
  elements: ElementInfo[];
  /** Visible non-interactive text, one line per block (table rows are joined with " | "). */
  text: string[];
  /** Scroll position summary, e.g. "scrolled 0px of 4200px, 3.4 screens more below". */
  view?: string;
}

export type Action =
  | { kind: "click"; id: string }
  | { kind: "type"; id: string; text: string; submit?: boolean }
  | { kind: "select"; id: string; option: string }
  | { kind: "navigate"; url: string }
  | { kind: "scroll"; direction: "up" | "down" }
  /** Read the page's full text (or only the parts matching a query). Changes nothing on the page. */
  | { kind: "read"; query?: string }
  /** Run JavaScript in the page and return its JSON-serialised result. */
  | { kind: "js"; code: string }
  | { kind: "key"; key: string }
  /** A tool served by the runtime's tool host (workspace files, the page fleet, ...), not by the page. */
  | { kind: "tool"; name: string; input: Record<string, unknown> }
  | { kind: "done"; result: string }
  | { kind: "fail"; reason: string };

export type TerminalAction = Extract<Action, { kind: "done" | "fail" }>;

export function isTerminal(a: Action): a is TerminalAction {
  return a.kind === "done" || a.kind === "fail";
}

export interface ActResult {
  ok: boolean;
  error?: string;
  /** Milliseconds spent waiting for the page to settle after the action. */
  settleMs: number;
  /** Text returned by actions that read rather than change the page. */
  output?: string;
}

/** A task is a template plus parameters, so a compiled habit can be reused with new values. */
export interface Task {
  template: string;
  params: Record<string, string>;
  /** Where to start. */
  startUrl: string;
}

export function renderGoal(task: Task): string {
  return task.template.replace(/\{(\w+)\}/g, (_, k: string) => task.params[k] ?? `{${k}}`);
}

/** Token and call accounting, so every claim about cost is measured rather than asserted. */
export interface Usage {
  modelCalls: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** Estimated tokens of observation text sent (chars / 4); useful for offline policies. */
  observationTokensEst: number;
  /** Already-priced spend on other models (e.g. cheap page readers), in USD. */
  extraUSD?: number;
}

export function emptyUsage(): Usage {
  return {
    modelCalls: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    observationTokensEst: 0,
  };
}

export function addUsage(a: Usage, b: Partial<Usage>): Usage {
  return {
    modelCalls: a.modelCalls + (b.modelCalls ?? 0),
    inputTokens: a.inputTokens + (b.inputTokens ?? 0),
    cacheReadTokens: a.cacheReadTokens + (b.cacheReadTokens ?? 0),
    cacheWriteTokens: a.cacheWriteTokens + (b.cacheWriteTokens ?? 0),
    outputTokens: a.outputTokens + (b.outputTokens ?? 0),
    observationTokensEst: a.observationTokensEst + (b.observationTokensEst ?? 0),
    extraUSD: (a.extraUSD ?? 0) + (b.extraUSD ?? 0),
  };
}

/** USD per million tokens. Defaults are Claude Opus 5.5 list prices. */
export interface Pricing {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const OPUS_5_5_PRICING: Pricing = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
/** Claude Haiku 5.5, prompts of 100K tokens or fewer. */
export const HAIKU_5_5_PRICING: Pricing = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };

export function costUSD(u: Usage, p: Pricing = OPUS_5_5_PRICING): number {
  return (
    (u.inputTokens * p.input +
      u.outputTokens * p.output +
      u.cacheReadTokens * p.cacheRead +
      u.cacheWriteTokens * p.cacheWrite) /
      1_000_000 +
    (u.extraUSD ?? 0)
  );
}

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);
