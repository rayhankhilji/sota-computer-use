/**
 * Tools the runtime serves itself rather than the page: a workspace for
 * deliverables and notes, a fleet of parallel page readers, and anything else
 * an agent needs beyond clicking and typing.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "../types.js";

export interface ToolOutcome {
  output: string;
  usage?: Partial<Usage>;
}

export interface ToolProvider {
  /** Tool definitions shown to the model. */
  readonly tools: Anthropic.Beta.BetaTool[];
  /** Extra system-prompt guidance for these tools. */
  readonly guidance?: string;
  run(name: string, input: Record<string, unknown>): Promise<ToolOutcome>;
}

/** Several providers behind one dispatch. */
export class ToolHost implements ToolProvider {
  readonly tools: Anthropic.Beta.BetaTool[];
  readonly guidance: string;
  private byName = new Map<string, ToolProvider>();
  constructor(private providers: ToolProvider[]) {
    this.tools = providers.flatMap((p) => p.tools);
    this.guidance = providers.map((p) => p.guidance).filter(Boolean).join("\n");
    for (const p of providers) for (const t of p.tools) this.byName.set(t.name, p);
  }
  has(name: string): boolean {
    return this.byName.has(name);
  }
  async run(name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
    const p = this.byName.get(name);
    if (!p) return { output: `error: unknown tool ${name}` };
    try {
      return await p.run(name, input);
    } catch (e) {
      return { output: `error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` };
    }
  }
}

export const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]): Anthropic.Beta.BetaTool => ({
  name,
  description,
  strict: true,
  input_schema: { type: "object", properties, required, additionalProperties: false },
});
