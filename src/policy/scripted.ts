/**
 * A deterministic stand-in for a model, for tests and offline benchmarks.
 *
 * It behaves like a competent policy that reads the screen: each intent names
 * the element it wants by role and a name pattern, so it adapts when a UI
 * changes (a button renamed from "Save" to "Create") the way a model would,
 * while a compiled trace's exact guards do not. Each decide() counts as one
 * model call so call counts are comparable with a real model.
 */
import type { Action, ElementInfo, Observation } from "../types.js";
import type { Decision, Extractor, Policy } from "./policy.js";

export interface Intent {
  role: string | RegExp;
  name: string | RegExp;
  do: "click" | "type" | "select";
  value?: string;
  submit?: boolean;
}

export interface ScriptedPlan {
  intents: Intent[];
  /** Produce the final answer from the last observation. */
  result: (obs: Observation) => string;
}

const matches = (p: string | RegExp, s: string) => (typeof p === "string" ? p === s : p.test(s));

export function findElement(obs: Observation, role: string | RegExp, name: string | RegExp): ElementInfo | undefined {
  return obs.elements.find((e) => matches(role, e.role) && matches(name, e.name));
}

export class ScriptedPolicy implements Policy {
  readonly name = "scripted";
  private obs?: Observation;
  private next = 0;
  private finished = false;

  constructor(private plan: ScriptedPlan) {}

  begin(_goal: string, _observation: string, _context?: string, raw?: Observation): void {
    this.obs = raw;
    this.finished = false;
    // On resume, start at the first intent whose target is on screen, then skip
    // fields that already hold the intended value (as a model reading the screen would).
    this.next = 0;
    if (raw) {
      const i = this.plan.intents.findIndex((it) => findElement(raw, it.role, it.name));
      if (i > 0) this.next = i;
      while (this.next < this.plan.intents.length) {
        const it = this.plan.intents[this.next]!;
        const el = findElement(raw, it.role, it.name);
        if (it.do === "click" || !el || el.value !== it.value) break;
        this.next++;
      }
    }
  }

  feedback(results: string[], _observation: string, raw?: Observation): void {
    this.obs = raw;
    // Roll back any intent whose action failed so it is retried.
    const failed = results.findIndex((r) => r !== "ok");
    if (failed >= 0) this.next -= results.length - failed;
  }

  async decide(): Promise<Decision> {
    const obs = this.obs;
    if (!obs) throw new Error("ScriptedPolicy needs raw observations");
    if (this.next >= this.plan.intents.length || this.finished) {
      return { actions: [{ kind: "done", result: this.plan.result(obs) }], usage: { modelCalls: 1 } };
    }
    // Batch every consecutive intent whose target is visible now, stopping after a click.
    const actions: Action[] = [];
    while (this.next < this.plan.intents.length) {
      const it = this.plan.intents[this.next]!;
      const el = findElement(obs, it.role, it.name);
      if (!el) break;
      if (it.do === "click") actions.push({ kind: "click", id: el.id });
      else if (it.do === "type") actions.push({ kind: "type", id: el.id, text: it.value ?? "", submit: it.submit });
      else actions.push({ kind: "select", id: el.id, option: it.value ?? "" });
      this.next++;
      if (it.do === "click" || it.submit) break;
    }
    if (!actions.length) {
      return { actions: [{ kind: "fail", reason: `cannot find ${String(this.plan.intents[this.next]!.name)}` }], usage: { modelCalls: 1 } };
    }
    return { actions, usage: { modelCalls: 1 } };
  }
}

export class FnExtractor implements Extractor {
  constructor(private fn: (obs: string) => string) {}
  async extract(_goal: string, observation: string) {
    return { result: this.fn(observation), usage: { modelCalls: 1 } };
  }
}
