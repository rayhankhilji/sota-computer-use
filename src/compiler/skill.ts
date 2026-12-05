/**
 * Habits: interpreted runs compiled into guarded programs.
 *
 * The analogy is a tracing JIT. The model is the interpreter; a successful
 * run is a trace. We compile it into a straight-line program in which every
 * step carries guards (which page we expect to be on, which element we expect
 * to find). Replays run at machine speed and fall back ("deopt") to the model
 * only when a guard fails, after which the trace is patched.
 */
import type { ElementInfo, Observation } from "../types.js";

/** How to re-find an element on a later run, without its (per-page) numeric id. */
export interface Signature {
  role: string;
  name: string;
  tag: string;
  htmlId?: string;
  nameAttr?: string;
  testId?: string;
  placeholder?: string;
  hrefPath?: string;
  /** Index among elements on the page with the same role and name (disambiguates repeated rows). */
  nth: number;
}

export type CompiledAction =
  | { kind: "click"; target: Signature }
  | { kind: "type"; target: Signature; text: string; submit?: boolean }
  | { kind: "select"; target: Signature; option: string }
  | { kind: "navigate"; url: string }
  | { kind: "scroll"; direction: "up" | "down" }
  | { kind: "key"; key: string };

export interface Step {
  action: CompiledAction;
  /** Guard: the page (origin + path) we must be on before acting. */
  pre: { page: string };
  /** Postcondition: the page we expect to land on afterwards. */
  post: { page: string };
}

export type ResultSpec =
  /** The answer is fully determined by the parameters, e.g. "Created contact {{name}}". */
  | { kind: "template"; value: string }
  /** The answer comes from the page (an id, a total): one extraction call on the final screen. */
  | { kind: "extract" };

export interface Skill {
  key: string;
  template: string;
  version: number;
  steps: Step[];
  result: ResultSpec;
  stats: { runs: number; replays: number; deopts: number; guardChecks: number; guardFailures: number };
  createdAt: string;
  updatedAt: string;
}

export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

function hrefPath(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, base).pathname;
  } catch {
    return undefined;
  }
}

export function signatureOf(el: ElementInfo, obs: Observation): Signature {
  const same = obs.elements.filter((e) => e.role === el.role && e.name === el.name);
  return {
    role: el.role,
    name: el.name,
    tag: el.tag,
    htmlId: el.hints.htmlId,
    nameAttr: el.hints.nameAttr,
    testId: el.hints.testId,
    placeholder: el.hints.placeholder,
    hrefPath: hrefPath(el.hints.href, obs.url),
    nth: Math.max(0, same.findIndex((e) => e.id === el.id)),
  };
}

/**
 * Find the element a signature refers to. An accessible-name match is enough;
 * without one we need two weaker structural hints to agree (a stable test id
 * counts as strong). Returns undefined when the guard fails.
 */
export function resolve(sig: Signature, obs: Observation): ElementInfo | undefined {
  const scored: { el: ElementInfo; score: number }[] = [];
  for (const el of obs.elements) {
    if (el.role !== sig.role || el.tag !== sig.tag) continue;
    let score = 0;
    if (el.name === sig.name) score += 3;
    if (sig.testId && el.hints.testId === sig.testId) score += 3;
    if (sig.htmlId && el.hints.htmlId === sig.htmlId) score += 2;
    if (sig.nameAttr && el.hints.nameAttr === sig.nameAttr) score += 2;
    if (sig.placeholder && el.hints.placeholder === sig.placeholder) score += 1;
    if (sig.hrefPath && hrefPath(el.hints.href, obs.url) === sig.hrefPath) score += 1;
    if (score >= 3) scored.push({ el, score });
  }
  if (!scored.length) return undefined;
  const best = Math.max(...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === best).map((s) => s.el);
  return top[Math.min(sig.nth, top.length - 1)];
}

/** Replace parameter values with {{slots}} so the habit generalises to new values. */
export function lift(s: string, params: Record<string, string>): string {
  const entries = Object.entries(params)
    .filter(([, v]) => v.length >= 2)
    .sort((a, b) => b[1].length - a[1].length);
  let out = s;
  for (const [k, v] of entries) out = out.split(v).join(`{{${k}}}`);
  return out;
}

export function instantiate(s: string, params: Record<string, string>): string {
  return s.replace(/\{\{(\w+)\}\}/g, (m, k: string) => params[k] ?? m);
}

export function liftSignature(sig: Signature, params: Record<string, string>): Signature {
  return { ...sig, name: lift(sig.name, params), hrefPath: sig.hrefPath && lift(sig.hrefPath, params) };
}

export function instantiateSignature(sig: Signature, params: Record<string, string>): Signature {
  return { ...sig, name: instantiate(sig.name, params), hrefPath: sig.hrefPath && instantiate(sig.hrefPath, params) };
}

/**
 * Decide whether the final answer can be replayed from parameters alone, or
 * must be read off the page. If the answer contains a token that is on the
 * final screen but not in the goal, it is page-derived.
 */
export function resultSpec(result: string, goal: string, params: Record<string, string>, finalObs: Observation): ResultSpec {
  const screen = (finalObs.text.join("\n") + "\n" + finalObs.elements.map((e) => e.name).join("\n")).toLowerCase();
  const goalLc = goal.toLowerCase();
  const tokens = result.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [];
  const pageDerived = tokens.some((t) => !goalLc.includes(t) && screen.includes(t));
  return pageDerived ? { kind: "extract" } : { kind: "template", value: lift(result, params) };
}
