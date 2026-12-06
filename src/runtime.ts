/**
 * The runtime: predict, act cheaply, and pay for intelligence only when a
 * prediction fails.
 *
 *   0. If an API program was induced for this task template, skip the UI:
 *      call the site's own endpoints from inside the page (no model calls, no
 *      UI actions, no rendering). Batches run in parallel.
 *   1. If a compiled habit exists for this task template, replay it. Every
 *      step is guarded; replays use no model calls.
 *   2. If a guard fails, deoptimise: hand the current screen to the model
 *      (the interpreter), which finishes the task.
 *   3. Record what the interpreter did and (re)compile the habit, so the next
 *      run of this task is a replay again; record the network traffic the UI
 *      caused and induce an API program from it, so the next run skips the UI.
 */
import { induce, type ApiProgram } from "./network/induce.js";
import { runBatch, type ItemOutcome } from "./network/execute.js";
import type { ToolHost } from "./tools/host.js";
import type { ApiLibrary } from "./network/library.js";
import { TrafficRecorder } from "./network/traffic.js";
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
import { describeWrites, type BrowserSubstrate } from "./substrate/browser.js";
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

export type Mode = "api" | "interpreted" | "compiled" | "compiled+deopt";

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
  /** HTTP requests the API tier made (api mode only). */
  requests?: number;
  /** Set when this run induced (or re-induced) an API program. */
  induced?: { version: number; steps: number } | { failed: string };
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
  /** Induced API programs. Omit to disable the network tier. */
  api?: ApiLibrary;
  /** Runtime-served tools (workspace, page fleet, ...) the policy may call. */
  tools?: ToolHost;
  /** Stop spending after this many dollars: warn at 75%, force delivery at 100%. */
  budgetUSD?: number;
  /**
   * Called on each `done` (until a forced delivery): return a message to make
   * the agent review its work before finishing, or undefined to accept.
   */
  doneGate?: (result: string, state: { reviews: number; spentUSD: number; elapsedMs: number; writes: string[] }) => Promise<string | undefined>;
  /** After each turn, show the agent the write requests (POST/PUT/DELETE) its actions actually sent. */
  writeReceipts?: boolean;
  /** Every policy turn, for trajectories and judges. */
  onTrace?: (e: TraceEntry) => void;
}

export interface TraceEntry {
  turn: number;
  tMs: number;
  /** The model's visible reasoning for this turn, if any. */
  thought?: string;
  actions: string[];
  results: string[];
  url: string;
  costUSD: number;
  /** The page observation the agent received after this turn (snapshot or delta). */
  observation?: string;
}

export interface BatchReport {
  reports: RunReport[];
  wallMs: number;
  /** How many items ran through each tier. */
  tiers: Record<Mode, number>;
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

  private recorder?: TrafficRecorder;
  private traffic(): TrafficRecorder {
    this.recorder ??= new TrafficRecorder(this.sub.context);
    return this.recorder;
  }

  async run(task: Task): Promise<RunReport> {
    const t0 = performance.now();
    const goal = renderGoal(task);
    const compile = this.opts.compile !== false;
    const api = compile ? this.opts.api : undefined;
    const settle = await this.sub.goto(task.startUrl);

    let apiDeopt: RunReport["deopt"];
    const program = api ? await api.get(task.template) : undefined;
    if (program) {
      const [o] = await runBatch(this.sub.page, program, [task.params], 1);
      const r = await this.recordApiRun(program, o!);
      if (o!.ok) return this.apiReport(goal, o!, t0, settle);
      this.log(`API guard failed at step ${o!.at! + 1}: ${o!.reason} — falling back to the UI`);
      apiDeopt = { at: o!.at ?? 0, reason: `api: ${o!.reason}` };
      void r;
    }
    const report = await this.runUi(task, goal, t0, settle);
    if (apiDeopt && !report.deopt) report.deopt = apiDeopt;
    return report;
  }

  /**
   * Run many instances of one task template. The first instance teaches the
   * runtime (UI, then induction); the rest go through the API tier in
   * parallel. An item that fails a guard falls back to the UI, which re-learns
   * the API, and the remaining items retry once with the new program.
   */
  async runBatch(tasks: Task[], concurrency = 8): Promise<BatchReport> {
    const t0 = performance.now();
    const reports: (RunReport | undefined)[] = new Array(tasks.length);
    const api = this.opts.compile !== false ? this.opts.api : undefined;
    let pending = tasks.map((_, i) => i);
    if (!tasks.length) return { reports: [], wallMs: 0, tiers: { api: 0, interpreted: 0, compiled: 0, "compiled+deopt": 0 } };

    for (let round = 0; round < 3 && pending.length; round++) {
      let program = api ? await api.get(tasks[pending[0]!]!.template) : undefined;
      if (!program) {
        // Teach: one instance through the UI (which induces a program if it can).
        const i = pending.shift()!;
        reports[i] = await this.run(tasks[i]!);
        program = api ? await api.get(tasks[i]!.template) : undefined;
        if (!program) break;
      }
      if (!pending.length) break;
      const settle = await this.sub.goto(tasks[pending[0]!]!.startUrl);
      const tb = performance.now();
      const outcomes = await runBatch(this.sub.page, program, pending.map((i) => tasks[i]!.params), concurrency);
      const failed: number[] = [];
      outcomes.forEach((o, k) => {
        const i = pending[k]!;
        if (o.ok) reports[i] = this.apiReport(renderGoal(tasks[i]!), o, tb, k === 0 ? settle : 0);
        else failed.push(i);
      });
      await this.recordApiRun(program, ...outcomes);
      if (!failed.length) {
        pending = [];
        break;
      }
      const first = outcomes[pending.indexOf(failed[0]!)]!;
      this.log(`API guard failed for ${failed.length} item(s): ${first.reason} — re-learning through the UI`);
      await api!.drop(tasks[failed[0]!]!.template);
      pending = failed;
    }
    // Anything left runs one at a time through the UI tiers.
    for (const i of pending) reports[i] ??= await this.run(tasks[i]!);
    const done = reports.map((r, i) => r ?? ({ goal: renderGoal(tasks[i]!), mode: "interpreted", success: false, result: "not run" } as RunReport));
    const tiers: Record<Mode, number> = { api: 0, interpreted: 0, compiled: 0, "compiled+deopt": 0 };
    done.forEach((r) => tiers[r.mode]++);
    return { reports: done, wallMs: performance.now() - t0, tiers };
  }

  private async recordApiRun(program: ApiProgram, ...outcomes: ItemOutcome[]) {
    program.stats.runs += outcomes.length;
    program.stats.failures += outcomes.filter((o) => !o.ok).length;
    if (outcomes.every((o) => o.ok)) await this.opts.api?.save(program);
    else await this.opts.api?.drop(program.template);
    return program;
  }

  private apiReport(goal: string, o: ItemOutcome, t0: number, settleMs: number): RunReport {
    return {
      goal,
      mode: "api",
      success: o.ok,
      result: o.result ?? o.reason ?? "",
      actions: 0,
      turns: 0,
      usage: emptyUsage(),
      costUSD: 0,
      wallMs: performance.now() - t0,
      settleMs,
      perception: { sentTokensEst: 0, fullTokensEst: 0, screenshotTokensEst: 0 },
      requests: o.requests,
      history: [`api: ${o.requests} request(s) in ${Math.round(o.ms)}ms`],
    };
  }

  /** The UI tiers: compiled replay, deopt to the model, recompile, and induce the API from the traffic. */
  private async runUi(task: Task, goal: string, t0: number, settle: number): Promise<RunReport> {
    const m = new Meter();
    m.settleMs += settle;
    const compile = this.opts.compile !== false;
    const recorder = this.opts.api && compile ? this.traffic() : undefined;
    await recorder?.start();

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
        const rep2 = this.report(goal, "compiled", true, result, m, t0, undefined, skill);
        rep2.induced = await this.induceFrom(recorder, task, result);
        return rep2;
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
    const rep = this.report(goal, skill ? "compiled+deopt" : "interpreted", success, result, m, t0, deopt, saved);
    if (success) rep.induced = await this.induceFrom(recorder, task, result);
    else await recorder?.stop();
    return rep;
  }

  private async induceFrom(recorder: TrafficRecorder | undefined, task: Task, result: string): Promise<RunReport["induced"]> {
    if (!recorder || !this.opts.api) return undefined;
    const exchanges = await recorder.stop();
    const prev = await this.opts.api.get(task.template);
    const out = induce({
      key: skillKey(task.template),
      template: task.template,
      exchanges,
      tokens: recorder.tokens,
      params: task.params,
      result,
      origin: new URL(task.startUrl).origin,
    });
    if (!out.ok) {
      this.log(`no API program: ${out.reason}`);
      return { failed: out.reason };
    }
    out.program.version = (prev?.version ?? 0) + 1;
    await this.opts.api.save(out.program);
    this.log(`induced API program v${out.program.version}: ${out.program.steps.map((s) => `${s.method} ${s.url}`).join(" → ")}`);
    return { version: out.program.version, steps: out.program.steps.length };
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
    const spent = () => costUSD(m.usage, this.opts.pricing);
    let forced = false; // a final "deliver now" has been sent
    let forcedAt = 0;
    let warnedBudget = false;
    let warnedDeadline = false;
    let reviews = 0;
    const netStart = this.sub.network.length;
    const allWrites = () => describeWrites(this.sub.network.slice(netStart));
    for (let turn = 0; turn < maxTurns; turn++) {
      const elapsed = performance.now() - t0;
      // Hard stops leave one grace turn after the forced-delivery message.
      const overDeadline = this.opts.deadlineMs !== undefined && elapsed > this.opts.deadlineMs;
      const overBudget = this.opts.budgetUSD !== undefined && spent() > this.opts.budgetUSD;
      // After "deliver now", allow a few turns to write files, within 120% of the budget.
      const graceOver = forced && (turn - forcedAt >= 3 || (this.opts.budgetUSD !== undefined && spent() > this.opts.budgetUSD * 1.2));
      if ((overDeadline || overBudget) && (graceOver || turn === 0)) {
        return { terminal: { kind: "fail", reason: overDeadline ? `deadline (${this.opts.deadlineMs}ms) reached` : `budget ($${this.opts.budgetUSD}) reached` }, steps, finalObs: obs };
      }
      const netTurn = this.sub.network.length;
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
          if (a.kind === "done" && this.opts.doneGate && !forced) {
            const review = await this.opts.doneGate(a.result, { reviews, spentUSD: spent(), elapsedMs: performance.now() - t0, writes: allWrites() });
            if (review) {
              reviews++;
              m.history.push(`${describe(a)} -> sent back for review`);
              results.push(review);
              skip = "skipped";
              continue;
            }
          }
          terminal = a;
          results.push("ok");
          continue;
        }
        if (a.kind === "tool") {
          const out = this.opts.tools
            ? await this.opts.tools.run(a.name, a.input)
            : { output: `error: no tool ${a.name} in this runtime` };
          if (out.usage) m.usage = addUsage(m.usage, out.usage);
          m.history.push(describe(a));
          results.push(out.output);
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
      const traced = {
        turn: turn + 1,
        tMs: Math.round(performance.now() - t0),
        thought: d.note,
        actions: d.actions.map(describe),
        results,
        url: obs.url,
        costUSD: spent(),
      };
      if (terminal) {
        this.opts.onTrace?.(traced);
        return { terminal, steps, finalObs: obs };
      }

      let text = this.opts.deltas === false ? renderFull(obs) : renderDelta(seen, obs);
      if (this.opts.writeReceipts) {
        const w = describeWrites(this.sub.network.slice(netTurn));
        if (w.length) text += `\n\nWRITES SENT THIS TURN (what the page actually submitted to the server):\n${w.slice(0, 10).join("\n")}${w.length > 10 ? `\n(+${w.length - 10} more)` : ""}`;
      }
      const left = maxTurns - turn - 1;
      const now = performance.now() - t0;
      const outOfTime = !!this.opts.deadlineMs && now > this.opts.deadlineMs;
      const outOfMoney = !!this.opts.budgetUSD && spent() > this.opts.budgetUSD;
      const DELIVER =
        " Deliver now: make sure every deliverable is saved, then call done with the best answer you have verified (say plainly what you could not verify). No more browsing.";
      if (!forced && (left <= 2 || outOfTime || outOfMoney)) {
        forced = true;
        forcedAt = turn;
        text += `\n\nLIMIT REACHED (${outOfMoney ? "cost budget spent" : outOfTime ? "time is up" : `${left} turns left`}).${DELIVER}`;
      } else if (!warnedDeadline && this.opts.deadlineMs && now > this.opts.deadlineMs * 0.8) {
        warnedDeadline = true;
        text += `\n\nTIME: about ${Math.max(1, Math.round((this.opts.deadlineMs - now) / 60000))} minutes left. Finish the most important remaining items, save results to files, and plan to finish.`;
      } else if (!warnedBudget && this.opts.budgetUSD && spent() > this.opts.budgetUSD * 0.75) {
        warnedBudget = true;
        text += "\n\nCOST: 75% of this task's budget is spent. Make sure every deliverable file exists now (even if partial), then finish the most important remaining items and plan to finish.";
      } else if ((turn + 1) % 10 === 0 && (this.opts.deadlineMs || this.opts.budgetUSD)) {
        const parts = [];
        if (this.opts.deadlineMs) parts.push(`${Math.round(now / 60000)} of ${Math.round(this.opts.deadlineMs / 60000)} minutes used`);
        if (this.opts.budgetUSD) parts.push(`${Math.round((100 * spent()) / this.opts.budgetUSD)}% of the cost budget used`);
        text += `\n\nPROGRESS: ${parts.join(", ")}.`;
      }
      this.opts.onTrace?.({ ...traced, observation: text });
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
    case "tool": {
      const j = JSON.stringify(a.input);
      return `${a.name}(${j.length > 300 ? j.slice(0, 300) + "…" : j})`;
    }
  }
}
