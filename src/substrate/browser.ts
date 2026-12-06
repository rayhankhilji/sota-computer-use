/**
 * The substrate: a real browser, driven through its semantic layer.
 *
 * Interface hierarchy (cheapest channel first):
 *   API  >  network  >  DOM / accessibility  >  draw calls  >  pixels
 * This substrate works at the DOM layer and records the network layer, so a
 * later compiler pass can lift GUI traces into direct API calls.
 */
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "playwright";
import type { ActResult, Action, Observation } from "../types.js";
import { SETTLE_PROBE_SCRIPT, quietStateInPage, snapshotInPage, readPageInPage } from "./inpage.js";

export interface SettleOptions {
  /** How long the DOM must be quiet with no requests in flight. */
  quietMs: number;
  /** Once the network is idle, stop waiting for DOM quiet after this long (carousels, ads). */
  maxDomWaitMs: number;
  /** Give up waiting after this long. */
  timeoutMs: number;
}

export const DEFAULT_SETTLE: SettleOptions = { quietMs: 120, maxDomWaitMs: 1500, timeoutMs: 8000 };

export interface NetworkRecord {
  method: string;
  url: string;
  resourceType: string;
  postData?: string;
  status?: number;
  /** performance.now() when the request was sent. */
  at?: number;
}

/** The writes (non-GET requests) in `records`, one readable line each: what the page actually sent. */
export function describeWrites(records: NetworkRecord[], maxBody = 400): string[] {
  return records
    .filter((n) => n.method !== "GET" && n.method !== "HEAD" && n.method !== "OPTIONS")
    .map((n) => {
      let path = n.url;
      try {
        const u = new URL(n.url);
        path = u.pathname + u.search;
      } catch {}
      let body = n.postData ?? "";
      if (body && !/^\s*[{[]/.test(body)) {
        try {
          const f = new URLSearchParams(body);
          body = [...f]
            .filter(([k]) => !/^(form_key|_token|csrf|authenticity_token)$/i.test(k) && !k.includes("[_token]"))
            .map(([k, v]) => `${k}=${JSON.stringify(v.length > 120 ? v.slice(0, 120) + "…" : v)}`)
            .join(" ");
        } catch {}
      }
      if (body.length > maxBody) body = body.slice(0, maxBody) + "…";
      return `${n.method} ${path} -> ${n.status ?? "pending"}${body ? ` | ${body}` : ""}`;
    });
}

export interface BrowserOptions {
  headless?: boolean;
  viewport?: { width: number; height: number };
  settle?: Partial<SettleOptions>;
  userAgent?: string;
  /** Attach to an already running Chromium (DevTools endpoint) instead of launching one. */
  cdpUrl?: string;
  /** Extra context options (auth headers, HAR recording, ...). */
  contextOptions?: BrowserContextOptions;
}

/** Request types that mean "the page is still loading something that matters". */
const BUSY_TYPES = new Set(["document", "xhr", "fetch", "script", "stylesheet"]);
/** A request older than this is treated as long-lived (streaming, long-poll) and ignored. */
const LONG_LIVED_MS = 3000;

export class BrowserSubstrate {
  private browser!: Browser;
  context!: BrowserContext;
  page!: Page;
  private inflight = new Map<object, number>();
  private lastNetworkActivity = 0;
  readonly settleOptions: SettleOptions;
  private bgOpening = 0;
  /** XHR/fetch traffic, kept for network-layer compilation. */
  readonly network: NetworkRecord[] = [];

  constructor(private opts: BrowserOptions = {}) {
    this.settleOptions = { ...DEFAULT_SETTLE, ...opts.settle };
  }

  async launch(): Promise<void> {
    this.browser = this.opts.cdpUrl
      ? await chromium.connectOverCDP(this.opts.cdpUrl)
      : await chromium.launch({ headless: this.opts.headless ?? true });
    this.context = await this.browser.newContext({
      viewport: this.opts.viewport ?? { width: 1280, height: 800 },
      userAgent: this.opts.userAgent,
      locale: "en-US",
      ...this.opts.contextOptions,
    });
    await this.context.addInitScript(SETTLE_PROBE_SCRIPT);
    // If something still opens a new tab, follow it: the agent always acts on the newest page.
    // Background tabs opened by the runtime itself (the page fleet) are not followed.
    this.context.on("page", (p) => {
      if (this.bgOpening > 0) {
        this.bgOpening--;
        return;
      }
      this.attach(p);
    });
    this.attach(await this.context.newPage());
  }

  private attach(page: Page) {
    this.page = page;
    page.on("request", (r) => {
      const t = r.resourceType();
      if (BUSY_TYPES.has(t)) {
        this.inflight.set(r, performance.now());
        this.lastNetworkActivity = performance.now();
      }
      // Reads by script, and every write whatever its type (a plain form POST is a "document" request).
      if (t === "xhr" || t === "fetch" || r.method() !== "GET") {
        this.network.push({ method: r.method(), url: r.url(), resourceType: t, postData: r.postData() ?? undefined, at: performance.now() });
      }
    });
    const done = (r: object) => {
      if (this.inflight.delete(r)) this.lastNetworkActivity = performance.now();
    };
    page.on("requestfinished", done);
    page.on("requestfailed", done);
    page.on("response", (res) => {
      const rec = [...this.network].reverse().find((n) => n.url === res.url() && n.status === undefined);
      if (rec) rec.status = res.status();
    });
    page.on("dialog", (d) => void d.dismiss().catch(() => {}));
  }

  /** A tab the agent does not follow: for reading pages in parallel without moving the agent's own page. */
  async openBackground(): Promise<Page> {
    this.bgOpening++;
    const p = await this.context.newPage();
    p.on("dialog", (d) => void d.dismiss().catch(() => {}));
    return p;
  }

  async close(): Promise<void> {
    // Close the context first: that is when a recorded HAR is written.
    await this.context?.close().catch(() => {});
    await this.browser?.close();
  }

  async goto(url: string): Promise<number> {
    try {
      await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    } catch (e) {
      // A slow page is still a page: carry on with whatever loaded.
      if (!(e instanceof Error && /Timeout/i.test(e.message))) throw e;
    }
    return this.settle();
  }

  private networkBusy(now: number): boolean {
    for (const t of this.inflight.values()) if (now - t < LONG_LIVED_MS) return true;
    return false;
  }

  /**
   * Event-driven waiting: return as soon as, since the action began, the DOM
   * has been quiet for `quietMs`, no short timers are pending, and the network
   * has been idle for as long. Replaces `sleep(2000)`. Pages that animate
   * forever are accepted once the network is idle and `maxDomWaitMs` passed.
   * Returns the milliseconds waited.
   */
  async settle(o: Partial<SettleOptions> = {}): Promise<number> {
    const { quietMs, timeoutMs, maxDomWaitMs } = { ...this.settleOptions, ...o };
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      const now = performance.now();
      const netQuiet = now - Math.max(this.lastNetworkActivity, t0);
      if (!this.networkBusy(now) && netQuiet >= quietMs) {
        try {
          const q = await this.page.evaluate(quietStateInPage);
          const since = performance.now() - t0;
          const domQuiet = Math.min(q.now - q.lastMutation, since);
          if (!q.loading && q.pendingTimers === 0 && domQuiet >= quietMs) break;
          if (!q.loading && since >= maxDomWaitMs) break;
        } catch {
          // Navigation destroyed the execution context; keep waiting.
        }
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    return performance.now() - t0;
  }

  async observe(): Promise<Observation> {
    // A challenge interstitial ("Just a moment...") often clears on its own: wait for it the way a person would.
    const INTERSTITIAL = /^(just a moment|attention required|please wait|checking your browser|one moment)/i;
    for (let waited = 0; waited < 30000 && INTERSTITIAL.test(await this.page.title().catch(() => "")); waited += 1000) {
      await this.page.waitForTimeout(1000);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.page.evaluate(snapshotInPage);
      } catch (e) {
        if (attempt >= 3) throw e;
        if (isDeadPage(e)) await this.recover();
        else await this.settle();
      }
    }
  }

  /**
   * The tab crashed or was closed (a runaway page script, out of memory):
   * open a fresh tab at the same URL so the run can continue.
   */
  async recover(): Promise<void> {
    const url = this.page.url();
    await this.page.close().catch(() => {});
    this.attach(await this.context.newPage());
    if (/^https?:/.test(url)) await this.goto(url).catch(() => {});
  }

  /** Evaluate `code` (a function body; `return` a value) in the page; JSON result, capped. */
  async runJs(code: string): Promise<string> {
    const MAX = 12000;
    const out = await this.page.evaluate(async (src) => {
      try {
        const fn = new Function(`return (async () => { ${src} })()`) as () => Promise<unknown>;
        const v = await fn();
        return v === undefined ? "undefined" : typeof v === "string" ? v : JSON.stringify(v, null, 1);
      } catch (e) {
        return `error: ${e instanceof Error ? e.message : String(e)}`;
      }
    }, code);
    return out.length > MAX ? out.slice(0, MAX) + `\n[... truncated, ${out.length - MAX} more characters: return less, e.g. filter or slice]` : out;
  }

  /** The page's full text, or the parts matching `query`. */
  async read(query?: string): Promise<string> {
    return this.page.evaluate(readPageInPage, query?.trim() || null);
  }

  /** A viewport screenshot (JPEG), for judges and logs. Never sent to the policy. */
  async screenshot(quality = 60): Promise<Buffer> {
    return this.page.screenshot({ type: "jpeg", quality, timeout: 10000 });
  }

  async act(action: Action): Promise<ActResult> {
    const loc = (id: string) => this.page.locator(`[data-scu="${id}"]`).first();
    try {
      switch (action.kind) {
        case "click": {
          const l = loc(action.id);
          try {
            await l.click({ timeout: 3000 });
          } catch (e) {
            // Covered by an overlay or animating: fall back to a DOM click.
            if (!(await l.count())) throw e;
            await l.evaluate((el) => (el as HTMLElement).click());
          }
          break;
        }
        case "type": {
          const l = loc(action.id);
          try {
            await l.fill(action.text, { timeout: 3000 });
          } catch {
            // Custom widgets that reject fill(): focus and type like a person.
            await l.click({ timeout: 3000 }).catch(() => l.focus());
            await this.page.keyboard.press("ControlOrMeta+a");
            await this.page.keyboard.type(action.text, { delay: 10 });
          }
          if (action.submit) await this.page.keyboard.press("Enter");
          break;
        }
        case "select": {
          const l = loc(action.id);
          try {
            await l.selectOption({ label: action.option }, { timeout: 3000 });
          } catch {
            await l.selectOption(action.option, { timeout: 3000 });
          }
          break;
        }
        case "navigate":
          if (action.url === "back") await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 30000 });
          else await this.page.goto(action.url, { waitUntil: "domcontentloaded", timeout: 45000 });
          break;
        case "scroll": {
          const vh = this.page.viewportSize()?.height ?? 800;
          await this.page.mouse.move(640, vh / 2);
          await this.page.mouse.wheel(0, (action.direction === "down" ? 1 : -1) * vh * 0.8);
          break;
        }
        case "key":
          await this.page.keyboard.press(normalizeKey(action.key));
          break;
        case "read":
          return { ok: true, settleMs: 0, output: await this.read(action.query) };
        case "js": {
          const output = await this.runJs(action.code);
          return { ok: true, settleMs: await this.settle(), output };
        }
        case "done":
        case "fail":
          return { ok: true, settleMs: 0 };
      }
    } catch (e) {
      if (isDeadPage(e)) {
        await this.recover().catch(() => {});
        return { ok: false, error: "the tab crashed (page script or memory); it was reopened at the same URL. Use smaller scripts.", settleMs: 0 };
      }
      return { ok: false, error: firstLine(e), settleMs: 0 };
    }
    const settleMs = await this.settle();
    return { ok: true, settleMs };
  }
}

const KEY_ALIASES: Record<string, string> = { return: "Enter", enter: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", space: " ", backspace: "Backspace", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", pagedown: "PageDown", pageup: "PageUp" };

export function normalizeKey(k: string): string {
  return k
    .split("+")
    .map((p) => KEY_ALIASES[p.trim().toLowerCase()] ?? (p.trim().toLowerCase() === "ctrl" ? "Control" : p.trim()))
    .join("+");
}

function isDeadPage(e: unknown): boolean {
  return /Target crashed|Target page, context or browser has been closed|Page crashed/i.test(e instanceof Error ? e.message : String(e));
}

function firstLine(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.split("\n")[0]!.slice(0, 200);
}
