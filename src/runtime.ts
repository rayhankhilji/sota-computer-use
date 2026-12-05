/**
 * The runtime: predict, act cheaply, and pay for intelligence only when a
 * prediction fails.
 *
 *   1. If a compiled habit exists for this task template, replay it. Every
 *      step is guarded; replays use no model calls.
 *   2. If a guard fails, deoptimise: hand the current screen to the model
 *      (the interpreter), which finishes the task.
 *   3. Record what the interpreter did and (re)compile the habit, so the next
 *      run of this task is a replay again.
 */
import { renderDelta, renderFull, samePage } from "./perception/render.js";
import type { Extractor, Policy } from "./policy/policy.js";
import type { SkillLibrary } from "./compiler/library.js";
import { skillKey } from "./compiler/library.js";
import {
  instantiate,
  instantiateSignature,
  lift,
  liftSignature,
  pageKey,
  resolve,
  resultSpec,
  signatureOf,
  type CompiledAction,
  type Skill,
  type Step,
} from "./compiler/skill.js";
import type { BrowserSubstrate } from "./substrate/browser.js";
import {
  addUsage,
  costUSD,
  emptyUsage,
  estimateTokens,
  isTerminal,
  renderGoal,
  type Action,
  type Observation,
  type Pricing,
  type Task,
  type TerminalAction,
  type Usage,
} from "./types.js";

export type Mode = "interpreted" | "compiled" | "compiled+deopt";

export interface RunReport {
  goal: string;
  mode: Mode;
  success: boolean;
  result: string;
  /** Browser actions executed. */
  actions: number;
  /** Policy decisions (model turns) taken. */
  turns: number;
  usage: Usage;
  costUSD: number;
  wallMs: number;
  /** Time spent waiting for the page to settle (event-driven, not fixed sleeps). */
  settleMs: number;
  perception: {
    /** Estimated tokens of observation text actually sent (with delta encoding). */
    sentTokensEst: number;
    /** What full semantic snapshots every turn would have cost. */
    fullTokensEst: number;
    /** What one 1280x800 screenshot per turn would have cost (~w*h/750 tokens each). */
    screenshotTokensEst: number;
  };
  deopt?: { at: number; reason: string };
  skill?: { key: string; version: number; steps: number };
  /** Human-readable action history. */
  history: string[];
}

export interface RuntimeOptions {
  maxTurns?: number;
  /** Send deltas instead of full observations after the first turn. Default true. */
  deltas?: boolean;
  /** Use and update the habit library. Default true. */
  compile?: boolean;
  pricing?: Pricing;
  log?: (line: string) => void;
  /** Called after every executed browser action (e.g. to capture a screenshot for a judge). */
  onStep?: (action: Action, ok: boolean) => Promise<void>;
  /** Stop interpreting after this much wall time. */
  deadlineMs?: number;
}

const SCREENSHOT_TOKENS = Math.ceil((1280 * 800) / 750);

class Meter {
  history: string[] = [];
  usage = emptyUsage();
  actions = 0;
  turns = 0;
  settleMs = 0;
  sent = 0;
  full = 0;
  shots = 0;
  perceive(sentText: string, obs: Observation) {
    this.sent += estimateTokens(sentText);
    this.full += estimateTokens(renderFull(obs));
    this.shots += SCREENSHOT_TOKENS;
    this.usage = addUsage(this.usage, { observationTokensEst: estimateTokens(sentText) });
  }
}

type ReplayOutcome = { ok: true; obs: Observation } | { ok: false; at: number; reason: string };

export class Runtime {
  constructor(
    private sub: BrowserSubstrate,
    private lib: SkillLibrary,
    private makePolicy: () => Policy,
    private extractor: Extractor,
    private opts: RuntimeOptions = {},
  ) {}

  private log(s: string) {
    this.opts.log?.(s);
  }

  async run(task: Task): Promise<RunReport> {
    const t0 = performance.now();
    const goal = renderGoal(task);
    const m = new Meter();
    const compile = this.opts.compile !== false;
    m.settleMs += await this.sub.goto(task.startUrl);

    const skill = compile ? await this.lib.get(task.template) : undefined;
    let prefix: Step[] = [];
    let context: string | undefined;
    let deopt: RunReport["deopt"];

    if (skill) {
      this.log(`habit found: ${skill.key} v${skill.version} (${skill.steps.length} steps) — replaying`);
      skill.stats.runs++;
      const rep = await this.replay(skill, task, m);
      if (rep.ok) {
        skill.stats.replays++;
        let result: string;
        if (skill.result.kind === "template") {
          result = instantiate(skill.result.value, task.params);
        } else {
          const ex = await this.extractor.extract(goal, renderFull(rep.obs));
          m.usage = addUsage(m.usage, ex.usage);
          result = ex.result;
        }
        await this.lib.save({ ...skill, updatedAt: new Date().toISOString() });
        return this.report(goal, "compiled", true, result, m, t0, undefined, skill);
      }
      // Deoptimise: keep the prefix that held, let the model take it from here.
      this.log(`guard failed at step ${rep.at + 1}: ${rep.reason} — handing over to the model`);
      skill.stats.deopts++;
      skill.stats.guardFailures++;
      prefix = skill.steps.slice(0, rep.at);
      deopt = { at: rep.at, reason: rep.reason };
      context =
        `NOTE: an automated routine already performed ${rep.at} step(s) of this task, then met an unexpected screen ` +
        `(${rep.reason}). Continue from the current screen; do not redo completed work.`;
    }

    const out = await this.interpret(goal, task, m, context);
    const success = out.terminal.kind === "done";
    const result = out.terminal.kind === "done" ? out.terminal.result : out.terminal.reason;

    let saved: Skill | undefined;
    if (compile && success) {
      const now = new Date().toISOString();
      saved = {
        key: skillKey(task.template),
        template: task.template,
        version: (skill?.version ?? 0) + 1,
        steps: [...prefix, ...out.steps],
        result: resultSpec(result, goal, task.params, out.finalObs),
        stats: skill?.stats ?? { runs: 1, replays: 0, deopts: 0, guardChecks: 0, guardFailures: 0 },
        createdAt: skill?.createdAt ?? now,
        updatedAt: now,
      };
      await this.lib.save(saved);
      this.log(`compiled habit ${saved.key} v${saved.version}: ${saved.steps.length} guarded steps, result=${saved.result.kind}`);
    } else if (skill) {
      await this.lib.save(skill); // keep updated stats
    }
    return this.report(goal, skill ? "compiled+deopt" : "interpreted", success, result, m, t0, deopt, saved);
  }

  /** Execute a compiled habit. No model calls; every step is guarded. */
  private async replay(skill: Skill, task: Task, m: Meter): Promise<ReplayOutcome> {
    const p = task.params;
    let obs = await this.sub.observe();
    for (const [i, step] of skill.steps.entries()) {
      skill.stats.guardChecks++;
      const expected = instantiate(step.pre.page, p);
      if (pageKey(obs.url) !== expected) return { ok: false, at: i, reason: `expected page ${expected}, on ${pageKey(obs.url)}` };

      let action: Action;
      const a = step.action;
      if (a.kind === "navigate") {
        action = { kind: "navigate", url: instantiate(a.url, p) };
      } else if (a.kind === "scroll" || a.kind === "key") {
        action = a;
      } else {
        const sig = instantiateSignature(a.target, p);
        const el = resolve(sig, obs);
        if (!el) return { ok: false, at: i, reason: `no ${sig.role} "${sig.name}" on the page` };
        action =
          a.kind === "click"
            ? { kind: "click", id: el.id }
            : a.kind === "type"
              ? { kind: "type", id: el.id, text: instantiate(a.text, p), submit: a.submit }
              : { kind: "select", id: el.id, option: instantiate(a.option, p) };
      }
      const res = await this.sub.act(action);
      m.actions++;
      m.settleMs += res.settleMs;
      m.history.push(describe(action) + (res.ok ? "" : ` -> error: ${res.error}`));
      await this.opts.onStep?.(action, res.ok);
      if (!res.ok) return { ok: false, at: i, reason: res.error ?? "action failed" };
      obs = await this.sub.observe();
      const landed = instantiate(step.post.page, p);
      if (pageKey(obs.url) !== landed) return { ok: false, at: i + 1, reason: `expected to land on ${landed}, on ${pageKey(obs.url)}` };
    }
    return { ok: true, obs };
  }

  /** The slow path: ask the policy, act, record a trace. */
  private async interpret(
    goal: string,
    task: Task,
    m: Meter,
    context?: string,
  ): Promise<{ terminal: TerminalAction; steps: Step[]; finalObs: Observation }> {
    const policy = this.makePolicy();
    const p = task.params;
    let obs = await this.sub.observe();
    let seen = obs;
    const first = renderFull(obs);
    m.perceive(first, obs);
    policy.begin(goal, first, context, obs);
    const steps: Step[] = [];
    const maxTurns = this.opts.maxTurns ?? 25;

    const t0 = performance.now();
    for (let turn = 0; turn < maxTurns; turn++) {
      if (this.opts.deadlineMs && performance.now() - t0 > this.opts.deadlineMs) {
        return { terminal: { kind: "fail", reason: `deadline (${this.opts.deadlineMs}ms) reached` }, steps, finalObs: obs };
      }
      const d = await policy.decide();
      m.usage = addUsage(m.usage, d.usage);
      m.turns++;
      this.log(`turn ${turn + 1}: ${d.actions.map(describe).join(", ")}`);

      const results: string[] = [];
      let terminal: TerminalAction | undefined;
      let skip: string | undefined;
      for (const [i, a] of d.actions.entries()) {
        if (terminal || skip) {
          results.push(skip ?? "skipped");
          continue;
        }
        if (isTerminal(a)) {
          terminal = a;
          results.push("ok");
          continue;
        }
        if (a.kind === "read" || a.kind === "js") {
          // Perception on demand: returns text, changes nothing, never compiled into a habit.
          const res = await this.sub.act(a);
          m.history.push(describe(a));
          results.push(res.ok ? (res.output ?? "") : `error: ${res.error}`);
          obs = await this.sub.observe(); // a query read scrolls the match into view
          continue;
        }
        const prePage = pageKey(obs.url);
        let compiled: CompiledAction;
        if (a.kind === "navigate") {
          compiled = { kind: "navigate", url: lift(a.url, p) };
        } else if (a.kind === "scroll" || a.kind === "key") {
          compiled = a;
        } else {
          const el = obs.elements.find((e) => e.id === a.id);
          if (!el) {
            results.push(`error: no element [${a.id}] on the current page`);
            skip = "skipped: an earlier action in this batch failed";
            continue;
          }
          const target = liftSignature(signatureOf(el, obs), p);
          compiled =
            a.kind === "click"
              ? { kind: "click", target }
              : a.kind === "type"
                ? { kind: "type", target, text: lift(a.text, p), submit: a.submit }
                : { kind: "select", target, option: lift(a.option, p) };
        }
        const res = await this.sub.act(a);
        m.actions++;
        m.settleMs += res.settleMs;
        m.history.push(describe(a) + (res.ok ? "" : ` -> error: ${res.error}`));
        await this.opts.onStep?.(a, res.ok);
        if (!res.ok) {
          results.push(`error: ${res.error}`);
          skip = "skipped: an earlier action in this batch failed";
          obs = await this.sub.observe();
          continue;
        }
        const after = await this.sub.observe();
        steps.push({ action: compiled, pre: { page: lift(prePage, p) }, post: { page: lift(pageKey(after.url), p) } });
        results.push("ok");
        if (!samePage(obs, after) && i < d.actions.length - 1) skip = "skipped: the page changed before this action ran";
        obs = after;
      }
      if (terminal) return { terminal, steps, finalObs: obs };

      let text = this.opts.deltas === false ? renderFull(obs) : renderDelta(seen, obs);
      const left = maxTurns - turn - 1;
      if (left === 2)
        text += "\n\nBUDGET: 2 turns left. Deliver now: call done with the best answer you have verified on the pages you saw (say plainly what you could not verify), or fail. No more browsing.";
      seen = obs;
      m.perceive(text, obs);
      policy.feedback(results, text, obs);
    }
    return { terminal: { kind: "fail", reason: `turn limit (${maxTurns}) reached` }, steps, finalObs: obs };
  }

  private report(
    goal: string,
    mode: Mode,
    success: boolean,
    result: string,
    m: Meter,
    t0: number,
    deopt: RunReport["deopt"],
    skill: Skill | undefined,
  ): RunReport {
    return {
      goal,
      mode,
      success,
      result,
      actions: m.actions,
      turns: m.turns,
      usage: m.usage,
      costUSD: costUSD(m.usage, this.opts.pricing),
      wallMs: performance.now() - t0,
      settleMs: m.settleMs,
      perception: { sentTokensEst: m.sent, fullTokensEst: m.full, screenshotTokensEst: m.shots },
      deopt,
      skill: skill && { key: skill.key, version: skill.version, steps: skill.steps.length },
      history: m.history,
    };
  }
}

function describe(a: Action): string {
  switch (a.kind) {
    case "click":
      return `click[${a.id}]`;
    case "type":
      return `type[${a.id}]=${JSON.stringify(a.text)}${a.submit ? "⏎" : ""}`;
    case "select":
      return `select[${a.id}]=${JSON.stringify(a.option)}`;
    case "navigate":
      return `goto ${a.url}`;
    case "scroll":
      return `scroll ${a.direction}`;
    case "read":
      return a.query ? `read(${JSON.stringify(a.query)})` : "read";
    case "js":
      return `js(${JSON.stringify(a.code.slice(0, 120))})`;
    case "key":
      return `key ${a.key}`;
    case "done":
      return `done(${JSON.stringify(a.result)})`;
    case "fail":
      return `fail(${JSON.stringify(a.reason)})`;
  }
}
