/**
 * What the UI actually does: every fetch/XHR exchange (request and response),
 * plus the session tokens the page exposes (CSRF meta tags, hidden inputs,
 * readable cookies) so the inducer can tell a token from a constant.
 */
import type { BrowserContext, Page, Route } from "playwright";

export interface Exchange {
  seq: number;
  method: string;
  url: string;
  /** Request headers as sent by page code (browser-managed headers removed later). */
  headers: Record<string, string>;
  body?: string;
  status: number;
  contentType: string;
  /** Parsed JSON response, when the response was JSON. */
  json?: unknown;
  text?: string;
}

export type TokenSource =
  | { kind: "meta"; name: string }
  | { kind: "input"; name: string }
  | { kind: "cookie"; name: string };

export interface SeenToken {
  source: TokenSource;
  value: string;
}

/** Runs in the page: values that look like session tokens, and where they live. */
export function scanTokensInPage(): { source: { kind: string; name: string }; value: string }[] {
  const out: { source: { kind: string; name: string }; value: string }[] = [];
  const looksLikeToken = (v: string | null | undefined): v is string => !!v && v.length >= 8 && !/\s/.test(v);
  for (const m of Array.from(document.querySelectorAll("meta[name], meta[property]"))) {
    const name = m.getAttribute("name") ?? m.getAttribute("property")!;
    const v = m.getAttribute("content");
    if (looksLikeToken(v)) out.push({ source: { kind: "meta", name }, value: v });
  }
  for (const i of Array.from(document.querySelectorAll('input[type="hidden"][name]'))) {
    const v = (i as HTMLInputElement).value;
    if (looksLikeToken(v)) out.push({ source: { kind: "input", name: i.getAttribute("name")! }, value: v });
  }
  for (const part of document.cookie.split(/;\s*/)) {
    const eq = part.indexOf("=");
    if (eq > 0 && looksLikeToken(part.slice(eq + 1))) out.push({ source: { kind: "cookie", name: part.slice(0, eq) }, value: decodeURIComponent(part.slice(eq + 1)) });
  }
  return out;
}

const MAX_BODY = 200_000;

export class TrafficRecorder {
  readonly exchanges: Exchange[] = [];
  readonly tokens: SeenToken[] = [];
  private seq = 0;
  private recording = false;
  private pending = new Set<Promise<void>>();

  constructor(private context: BrowserContext) {
    const watch = (p: Page) => {
      p.on("domcontentloaded", () => this.track(this.scan(p)));
      p.on("request", (r) => {
        if (r.method() !== "GET") this.track(this.scan(p));
      });
    };
    context.pages().forEach(watch);
    context.on("page", watch);
  }

  private handler = (route: Route) => this.track(this.onRoute(route));

  /**
   * Recording sits in the request path (route + fetch + fulfill) rather than
   * listening for responses: a page that posts and then navigates makes the
   * browser discard the response body before a listener can read it.
   */
  async start(): Promise<void> {
    this.exchanges.length = 0;
    this.recording = true;
    await this.context.route("**/*", this.handler);
    for (const p of this.context.pages()) this.track(this.scan(p));
  }

  /** Stop recording and return everything captured (waits for in-flight bodies). */
  async stop(): Promise<Exchange[]> {
    await Promise.all([...this.pending]);
    this.recording = false;
    await this.context.unroute("**/*", this.handler).catch(() => {});
    return [...this.exchanges];
  }

  private track(p: Promise<void>) {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  private async scan(p: Page) {
    try {
      for (const t of await p.evaluate(scanTokensInPage)) {
        if (!this.tokens.some((x) => x.value === t.value && x.source.name === t.source.name)) this.tokens.push(t as SeenToken);
      }
    } catch {
      // page navigated mid-scan
    }
  }

  private async onRoute(route: Route) {
    const r = route.request();
    const type = r.resourceType();
    if (!this.recording || (type !== "fetch" && type !== "xhr")) {
      await route.continue().catch(() => {});
      return;
    }
    const seq = this.seq++;
    const headers = await r.allHeaders().catch(() => r.headers());
    let res;
    try {
      res = await route.fetch();
    } catch {
      await route.abort().catch(() => {});
      return;
    }
    const contentType = res.headers()["content-type"] ?? "";
    const buf = await res.body().catch(() => Buffer.alloc(0));
    await route.fulfill({ response: res, body: buf }).catch(() => {});
    const text = buf.toString("utf8").slice(0, MAX_BODY);
    let json: unknown;
    if (text && /json/.test(contentType)) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    this.exchanges.push({
      seq,
      method: r.method(),
      url: r.url(),
      headers,
      body: r.postData() ?? undefined,
      status: res.status(),
      contentType,
      json,
      text: json === undefined ? text : undefined,
    });
    this.exchanges.sort((a, b) => a.seq - b.seq);
  }
}
