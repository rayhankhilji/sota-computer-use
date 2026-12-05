import type { Action, Observation, Usage } from "../types.js";

export interface Decision {
  /** One or more actions. Several per turn = fewer round trips (the model batches what it can already see). */
  actions: Action[];
  usage: Partial<Usage>;
  /** Free-form reasoning the policy chose to surface, for logs. */
  note?: string;
}

/**
 * A policy is the "interpreter": the slow, general path. The runtime asks it
 * for actions only when no compiled habit covers the current state.
 */
export interface Policy {
  readonly name: string;
  /** Start a new episode. `observation` is a full keyframe. `context` explains any resumed state. */
  begin(goal: string, observation: string, context?: string, raw?: Observation): void;
  decide(): Promise<Decision>;
  /** Results for each action of the last decision (same order), plus what the screen now shows. */
  feedback(results: string[], observation: string, raw?: Observation): void;
}

/**
 * Extracts an answer from the final screen. Used when replaying a compiled
 * habit whose result depends on what the page shows (an order id, a total):
 * one small call on one observation, rather than a whole episode.
 */
export interface Extractor {
  extract(goal: string, observation: string): Promise<{ result: string; usage: Partial<Usage> }>;
}
