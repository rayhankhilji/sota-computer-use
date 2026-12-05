/**
 * Run an induced API program inside the page, so the requests carry the
 * user's own session (cookies, same origin) exactly as the UI's would.
 *
 * One page.evaluate runs a whole batch: N parameter sets through a small
 * worker pool. Every response is guarded (status class, expected keys); a
 * failing item reports where and why, so the runtime can fall back to the UI
 * for that item and re-learn the API.
 */
import type { Page } from "playwright";
import type { ApiProgram } from "./induce.js";

export interface ItemOutcome {
  ok: boolean;
  result?: string;
  /** Step that failed its guard. */
  at?: number;
  reason?: string;
  requests: number;
  ms: number;
}

interface BatchArgs {
  program: ApiProgram;
  paramsList: Record<string, string>[];
  concurrency: number;
}

/** Self-contained: serialised into the page by Playwright. */
export async function runBatchInPage(args: BatchArgs): Promise<ItemOutcome[]> {
  const { program, paramsList, concurrency } = args;

  const readToken = (key: string): string | undefined => {
    const src = program.tokens[key];
    if (!src) return undefined;
    if (src.kind === "meta") return document.querySelector(`meta[name="${src.name}"], meta[property="${src.name}"]`)?.getAttribute("content") ?? undefined;
    if (src.kind === "input") return (document.querySelector(`input[name="${src.name}"]`) as HTMLInputElement | null)?.value;
    const m = document.cookie.split(/;\s*/).find((c) => c.startsWith(src.name + "="));
    return m ? decodeURIComponent(m.slice(src.name.length + 1)) : undefined;
  };
  const dig = (v: unknown, path: string): unknown =>
    path === "" ? v : path.split(".").reduce<unknown>((o, k) => (o === null || o === undefined ? undefined : (o as Record<string, unknown>)[k]), v);

  const runOne = async (params: Record<string, string>): Promise<ItemOutcome> => {
    const t0 = performance.now();
    const responses: unknown[] = [];
    let requests = 0;
    const value = (ref: string): unknown => {
      const [kind, ...rest] = ref.split(":");
      const name = rest.join(":");
      if (kind === "p") return params[name];
      if (kind === "t") return readToken(name);
      const m = /^s(\d+)$/.exec(kind!);
      if (m) return dig(responses[Number(m[1])], name);
      return undefined;
    };
    const missing: string[] = [];
    const fill = (s: string, encode = false): unknown => {
      const whole = /^\{\{([^}]+)\}\}$/.exec(s);
      if (whole) {
        const v = value(whole[1]!);
        if (v === undefined) missing.push(whole[1]!);
        return encode ? encodeURIComponent(String(v ?? "")) : v;
      }
      return s.replace(/\{\{([^}]+)\}\}/g, (_, ref: string) => {
        const v = value(ref);
        if (v === undefined) missing.push(ref);
        return encode ? encodeURIComponent(String(v ?? "")) : String(v ?? "");
      });
    };
    const fillDeep = (v: unknown): unknown =>
      typeof v === "string" ? fill(v) : Array.isArray(v) ? v.map(fillDeep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x)])) : v;

    for (const [i, step] of program.steps.entries()) {
      const [path, query] = step.url.split("?") as [string, string | undefined];
      let url = String(fill(path, true));
      if (query) url += "?" + query.split("&").map((kv) => { const eq = kv.indexOf("="); return kv.slice(0, eq + 1) + String(fill(kv.slice(eq + 1), true)); }).join("&");
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(step.headers)) headers[k] = String(fill(v));
      let body: string | undefined;
      if (step.body?.kind === "json") body = JSON.stringify(fillDeep(step.body.value));
      else if (step.body?.kind === "form") body = new URLSearchParams(step.body.value.map(([k, v]) => [k, String(fill(v))])).toString();
      else if (step.body?.kind === "text") body = String(fill(step.body.value));
      if (missing.length) return { ok: false, at: i, reason: `no value for ${[...new Set(missing)].join(", ")}`, requests, ms: performance.now() - t0 };

      let res: Response;
      try {
        res = await fetch(url, { method: step.method, headers, body, credentials: "same-origin" });
      } catch (e) {
        return { ok: false, at: i, reason: `network error: ${String(e)}`, requests, ms: performance.now() - t0 };
      }
      requests++;
      const text = await res.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      // Guards: same status class, and the shape the program depends on.
      if (Math.floor(res.status / 100) !== Math.floor(step.expect.status / 100)) {
        return { ok: false, at: i, reason: `HTTP ${res.status} from ${step.method} ${url}: ${text.slice(0, 120)}`, requests, ms: performance.now() - t0 };
      }
      if (step.expect.array && !Array.isArray(json)) return { ok: false, at: i, reason: "expected a JSON array", requests, ms: performance.now() - t0 };
      if (step.expect.keys) {
        const lost = step.expect.keys.filter((k) => !json || typeof json !== "object" || !(k in (json as object)));
        if (lost.length) return { ok: false, at: i, reason: `response lost keys: ${lost.join(", ")}`, requests, ms: performance.now() - t0 };
      }
      responses.push(json ?? text);
    }

    const r = program.result;
    let out: unknown;
    if (r.kind === "params") out = fill(r.template);
    else if (r.kind === "path") out = dig(responses[r.step], r.path.join("."));
    else {
      const arr = dig(responses[r.step], r.arrayPath.join("."));
      const rec = Array.isArray(arr) ? arr.find((x) => x && String((x as Record<string, unknown>)[r.matchField]) === params[r.param]) : undefined;
      out = rec ? dig(rec, r.field) : undefined;
    }
    if (out === undefined || out === null) return { ok: false, at: program.steps.length - 1, reason: "answer not found in the response", requests, ms: performance.now() - t0 };
    const result = r.kind === "params" ? String(out) : r.template.split("{{value}}").map((part) => String(fill(part))).join(String(out));
    return { ok: true, result, requests, ms: performance.now() - t0 };
  };

  const results: ItemOutcome[] = new Array(paramsList.length);
  let next = 0;
  const worker = async () => {
    while (next < paramsList.length) {
      const i = next++;
      results[i] = await runOne(paramsList[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, paramsList.length)) }, worker));
  return results;
}

export function runBatch(page: Page, program: ApiProgram, paramsList: Record<string, string>[], concurrency = 8): Promise<ItemOutcome[]> {
  return page.evaluate(runBatchInPage, { program, paramsList, concurrency });
}
