/** Shared shapes for benchmark agents: every agent writes the same trajectory format. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContextOptions } from "playwright";
import type { Usage } from "../../src/types.js";

export interface EvalTask {
  id: string;
  site: string;
  question: string;
  startUrl: string;
}

export interface EvalContext {
  outDir: string;
  /** Wall-clock budget for the whole task. */
  deadlineMs: number;
  /** Model turns allowed. */
  maxTurns: number;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  /** Extra browser context options (auth headers, HAR recording), for agents that create their own context. */
  contextOptions?: BrowserContextOptions;
}

export interface AgentResult {
  taskId: string;
  agent: string;
  /** The agent's final answer, or null if it never produced one. */
  answer: string | null;
  history: string[];
  turns: number;
  actions: number;
  usage: Usage;
  costUSD: number;
  wallMs: number;
  screenshots: number;
  error?: string;
}

export interface EvalAgent {
  readonly name: string;
  run(task: EvalTask, ctx: EvalContext): Promise<AgentResult>;
}

/** Saves numbered screenshots (screenshot1.jpg, ...) into the trajectory folder. */
export class Shots {
  n = 0;
  /** When each screenshot was taken (epoch ms) and what it shows, by number. */
  readonly meta: { n: number; t: number; label?: string }[] = [];
  constructor(private dir: string) {}
  async save(img: Buffer, label?: string): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const n = ++this.n;
    this.meta.push({ n, t: Date.now(), label });
    await writeFile(join(this.dir, `screenshot${n}.jpg`), img);
  }
}

export const today = () =>
  new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });

/** Appended to every agent's task text, identically, so none of them stops to ask a human. */
export const AUTONOMY =
  "You are working autonomously: nobody can answer questions or solve CAPTCHAs for you, so don't ask. Finish the task and give your final answer.";

export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
