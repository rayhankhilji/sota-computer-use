/**
 * API induction: turn one recorded UI run into a program over the site's own
 * HTTP API.
 *
 * Every value in every request is explained, in this order, as
 *   - a task parameter        ("Ada Lovelace" was typed into the form)  -> {{p:name}}
 *   - a value from an earlier response  (the new contact's id)          -> {{s0:id}}
 *   - a session token         (the CSRF meta tag, a hidden input)       -> {{t:csrf-token}}
 *   - or a constant.
 * Then only the requests that matter are kept: every write, the request whose
 * response holds the answer, and whatever those depend on.
 *
 * This is programming by demonstration, with the UI as the demonstration and
 * the network as the target language.
 */
import type { Exchange, SeenToken, TokenSource } from "./traffic.js";

export interface ApiStep {
  method: string;
  /** Path and query relative to the page's origin (or absolute for another origin), with placeholders. */
  url: string;
  headers: Record<string, string>;
  body?: { kind: "json"; value: unknown } | { kind: "form"; value: [string, string][] } | { kind: "text"; value: string };
  /** Guard: the response must have this status class and (for objects) these top-level keys. */
  expect: { status: number; keys?: string[]; array?: boolean };
}

export type ApiResult =
  /** A response value, optionally inside a sentence: template "The ID is {{value}}". */
  | { kind: "path"; step: number; path: (string | number)[]; template: string }
  /** A field of the array element whose `matchField` equals a parameter. */
  | { kind: "find"; step: number; arrayPath: (string | number)[]; matchField: string; param: string; field: string; template: string }
  /** Fully determined by the parameters. */
  | { kind: "params"; template: string };

export interface ApiProgram {
  key: string;
  template: string;
  version: number;
  params: string[];
  steps: ApiStep[];
  tokens: Record<string, TokenSource>;
  result: ApiResult;
  stats: { runs: number; failures: number };
  createdAt: string;
}

export interface InduceInput {
  key: string;
  template: string;
  exchanges: Exchange[];
  tokens: SeenToken[];
  params: Record<string, string>;
  /** The run's answer, as the UI path produced it. */
  result: string;
  /** Origin of the site (requests to it are stored as relative URLs). */
  origin: string;
}

export type InduceOutcome = { ok: true; program: ApiProgram } | { ok: false; reason: string };

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const DROP_HEADERS = /^(cookie|user-agent|referer|origin|host|content-length|connection|accept-encoding|accept-language|priority|pragma|cache-control)$|^sec-|^:/i;
const MIN_LEN = 2;

type Leaf = { path: (string | number)[]; value: string | number | boolean };

function leaves(v: unknown, path: (string | number)[] = [], out: Leaf[] = []): Leaf[] {
  if (v === null || v === undefined) return out;
  if (Array.isArray(v)) v.forEach((x, i) => leaves(x, [...path, i], out));
  else if (typeof v === "object") for (const [k, x] of Object.entries(v as object)) leaves(x, [...path, k], out);
  else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out.push({ path, value: v });
  return out;
}

const get = (v: unknown, path: (string | number)[]): unknown =>
  path.reduce<unknown>((o, k) => (o === null || o === undefined ? undefined : (o as Record<string | number, unknown>)[k]), v);

class Explainer {
  /** Indices of earlier exchanges this step depends on. */
  deps = new Set<number>();
  tokensUsed = new Map<string, TokenSource>();

  constructor(
    private params: Record<string, string>,
    private tokens: SeenToken[],
    private prior: { index: number; leaves: Leaf[] }[],
  ) {}

  /** A whole value: returns a placeholder if it is fully explained, else undefined. */
  whole(v: string | number): string | undefined {
    const s = String(v);
    if (s.length < MIN_LEN) return undefined;
    for (const [k, pv] of Object.entries(this.params)) if (pv === s) return `{{p:${k}}}`;
    for (const p of [...this.prior].reverse()) {
      const hit = p.leaves.find((l) => String(l.value) === s && String(l.value).length >= 3);
      if (hit) {
        this.deps.add(p.index);
        return `{{s${p.index}:${hit.path.join(".")}}}`;
      }
    }
    const t = this.tokens.find((x) => x.value === s);
    if (t) {
      const key = t.source.name;
      this.tokensUsed.set(key, t.source);
      return `{{t:${key}}}`;
    }
    return undefined;
  }

  /** A string that may contain parameters inside it ("Hello Ada Lovelace"). */
  partial(s: string): string {
    const w = this.whole(s);
    if (w) return w;
    let out = s;
    const ps = Object.entries(this.params).filter(([, v]) => v.length >= 3).sort((a, b) => b[1].length - a[1].length);
    for (const [k, v] of ps) out = out.split(v).join(`{{p:${k}}}`);
    return out;
  }
}

function templateUrl(raw: string, origin: string, ex: Explainer): string {
  const u = new URL(raw);
  const path = u.pathname
    .split("/")
    .map((seg) => {
      if (!seg) return seg;
      const dec = decodeURIComponent(seg);
      return ex.whole(dec) ?? encodeURIComponent(ex.partial(dec)).replace(/%7B%7B/g, "{{").replace(/%7D%7D/g, "}}").replace(/%3A/g, ":");
    })
    .join("/");
  const q = [...u.searchParams.entries()].map(([k, v]) => `${encodeURIComponent(k)}=${ex.whole(v) ?? (v ? ex.partial(v) : "")}`);
  const rel = path + (q.length ? `?${q.join("&")}` : "");
  return u.origin === origin ? rel : u.origin + rel;
}

function templateJson(v: unknown, ex: Explainer): unknown {
  if (Array.isArray(v)) return v.map((x) => templateJson(x, ex));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, templateJson(x, ex)]));
  if (typeof v === "string") return ex.partial(v);
  if (typeof v === "number") return ex.whole(v) ?? v;
  return v;
}

/** Replace parameter values inside a sentence with placeholders, longest first. */
function paramTemplate(s: string, params: Record<string, string>): string {
  let out = s;
  for (const [k, v] of Object.entries(params).filter(([, v]) => v.length >= 3).sort((a, b) => b[1].length - a[1].length)) out = out.split(v).join(`{{p:${k}}}`);
  return out;
}

/** Where in the responses does the answer come from? */
function findResult(
  result: string,
  candidates: { index: number; json: unknown; usesParams: boolean }[],
  params: Record<string, string>,
): ApiResult | undefined {
  const r = result.trim();
  if (!r) return { kind: "params", template: "" };
  // Prefer the latest response produced by a request that used the task's parameters.
  const ordered = [...candidates].sort((a, b) => Number(b.usesParams) - Number(a.usesParams) || b.index - a.index);
  for (const c of ordered) {
    // Values that merely echo a parameter are not evidence of where the answer lives.
    const echoes = new Set(Object.values(params));
    const ls = leaves(c.json).filter((l) => String(l.value).length >= 3 && !echoes.has(String(l.value)));
    // The whole answer is one value, or the answer quotes one value (the longest one wins).
    const exact = ls.find((l) => String(l.value) === r);
    const inside = exact ?? ls.filter((l) => r.includes(String(l.value))).sort((a, b) => String(b.value).length - String(a.value).length)[0];
    if (!inside) continue;
    // "Created Ada Lovelace as C-1042": the name is a parameter, the id is the value.
    const template = paramTemplate(r.split(String(inside.value)).join("{{value}}"), params);
    const p = inside.path;
    // Inside an array of records? Then select the record by a parameter, not by position.
    for (let i = p.length - 2; i >= 0; i--) {
      if (typeof p[i] !== "number") continue;
      const record = get(c.json, p.slice(0, i + 1));
      if (record && typeof record === "object") {
        for (const [field, fv] of Object.entries(record as object)) {
          const param = Object.entries(params).find(([, v]) => v === String(fv))?.[0];
          if (param) {
            return { kind: "find", step: c.index, arrayPath: p.slice(0, i), matchField: field, param, field: p.slice(i + 1).join("."), template };
          }
        }
      }
    }
    return { kind: "path", step: c.index, path: p, template };
  }
  // Not in any response: maybe the answer is built from the parameters alone.
  const t = paramTemplate(r, params);
  if (t !== r && !/[A-Za-z]-?\d{2,}/.test(t.replace(/\{\{[^}]+\}\}/g, ""))) return { kind: "params", template: t };
  return undefined;
}

export function induce(input: InduceInput): InduceOutcome {
  const ok = input.exchanges.filter((e) => e.status >= 200 && e.status < 400);
  if (!ok.length) return { ok: false, reason: "no successful API traffic recorded" };

  const steps: (ApiStep & { deps: Set<number>; tokens: Map<string, TokenSource>; usesParams: boolean })[] = [];
  ok.forEach((e, i) => {
    const prior = ok.slice(0, i).map((p, j) => ({ index: j, leaves: leaves(p.json) }));
    const ex = new Explainer(input.params, input.tokens, prior);
    const url = templateUrl(e.url, input.origin, ex);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(e.headers)) if (!DROP_HEADERS.test(k)) headers[k.toLowerCase()] = ex.partial(v);
    let body: ApiStep["body"];
    if (e.body !== undefined) {
      const ct = headers["content-type"] ?? "";
      if (/json/.test(ct)) {
        try {
          body = { kind: "json", value: templateJson(JSON.parse(e.body), ex) };
        } catch {
          body = { kind: "text", value: ex.partial(e.body) };
        }
      } else if (/x-www-form-urlencoded/.test(ct)) {
        body = { kind: "form", value: [...new URLSearchParams(e.body).entries()].map(([k, v]) => [k, ex.whole(v) ?? ex.partial(v)]) };
      } else body = { kind: "text", value: ex.partial(e.body) };
    }
    const json = e.json;
    const expect: ApiStep["expect"] = {
      status: e.status,
      array: Array.isArray(json) || undefined,
      keys: json && typeof json === "object" && !Array.isArray(json) ? Object.keys(json).sort() : undefined,
    };
    const usesParams = JSON.stringify({ url, body }).includes("{{p:");
    steps.push({ method: e.method, url, headers, body, expect, deps: ex.deps, tokens: ex.tokensUsed, usesParams });
  });

  const result = findResult(
    input.result,
    ok.map((e, i) => ({ index: i, json: e.json, usesParams: steps[i]!.usesParams })).filter((c) => c.json !== undefined),
    input.params,
  );
  if (!result) return { ok: false, reason: "the answer does not appear in any API response" };

  // Keep writes, the answer's source, and their dependencies.
  const keep = new Set<number>();
  const need = (i: number) => {
    if (keep.has(i)) return;
    keep.add(i);
    steps[i]!.deps.forEach(need);
  };
  steps.forEach((s, i) => WRITE.has(s.method) && need(i));
  if (result.kind !== "params") need(result.step);
  if (!keep.size) return { ok: false, reason: "no writes and no answer source in the traffic" };

  const order = [...keep].sort((a, b) => a - b);
  const remap = new Map(order.map((old, neu) => [old, neu]));
  const rewrite = (v: unknown): unknown => JSON.parse(JSON.stringify(v).replace(/\{\{s(\d+):/g, (_, n) => `{{s${remap.get(Number(n))}:`));
  const tokens: Record<string, TokenSource> = {};
  const finalSteps = order.map((i) => {
    const { deps: _d, tokens: t, usesParams: _u, ...step } = steps[i]!;
    t.forEach((src, k) => (tokens[k] = src));
    return rewrite(step) as ApiStep;
  });
  const finalResult: ApiResult = result.kind === "params" ? result : { ...result, step: remap.get(result.step)! };

  return {
    ok: true,
    program: {
      key: input.key,
      template: input.template,
      version: 1,
      params: Object.keys(input.params),
      steps: finalSteps,
      tokens,
      result: finalResult,
      stats: { runs: 0, failures: 0 },
      createdAt: new Date().toISOString(),
    },
  };
}
