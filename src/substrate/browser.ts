/**
 * The substrate: a real browser, driven through its semantic layer.
 *
 * Interface hierarchy (cheapest channel first):
 *   API  >  network  >  DOM / accessibility  >  draw calls  >  pixels
 * This substrate works at the DOM layer and records the network layer, so a
 * later compiler pass can lift GUI traces into direct API calls.
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { ActResult, Action, Observation } from "../types.js";
import { SETTLE_PROBE_SCRIPT, quietStateInPage, snapshotInPage } from "./inpage.js";

export interface SettleOptions {
  /** How long the DOM must be quiet with no requests in flight. */
  quietMs: number;
  /** Give up waiting after this long (the page may animate forever). */
  timeoutMs: number;
}

export const DEFAULT_SETTLE: SettleOptions = { quietMs: 120, timeoutMs: 8000 };

export interface NetworkRecord {
  method: string;
  url: string;
  resourceType: string;
  postData?: string;
  status?: number;
}

export interface BrowserOptions {
  headless?: boolean;
  viewport?: { width: number; height: number };
  settle?: Partial<SettleOptions>;
}

export class BrowserSubstrate {
  private browser!: Browser;
  private context!: BrowserContext;
  page!: Page;
  private inflight = new Set<object>();
  private lastNetworkActivity = 0;
  readonly settleOptions: SettleOptions;
  /** XHR/fetch traffic, kept for network-layer compilation. */
  readonly network: NetworkRecord[] = [];

  constructor(private opts: BrowserOptions = {}) {
    this.settleOptions = { ...DEFAULT_SETTLE, ...opts.settle };
  }

  async launch(): Promise<void> {
    this.browser = await chromium.launch({ headless: this.opts.headless ?? true });
    this.context = await this.browser.newContext({
      viewport: this.opts.viewport ?? { width: 1280, height: 800 },
    });
    await this.context.addInitScript(SETTLE_PROBE_SCRIPT);
    this.page = await this.context.newPage();
    this.page.on("request", (r) => {
      this.inflight.add(r);
      this.lastNetworkActivity = performance.now();
      const t = r.resourceType();
      if (t === "xhr" || t === "fetch") {
        this.network.push({ method: r.method(), url: r.url(), resourceType: t, postData: r.postData() ?? undefined });
      }
    });
    const done = (r: object) => {
      this.inflight.delete(r);
      this.lastNetworkActivity = performance.now();
    };
    this.page.on("requestfinished", done);
    this.page.on("requestfailed", done);
    this.page.on("response", (res) => {
      const rec = [...this.network].reverse().find((n) => n.url === res.url() && n.status === undefined);
      if (rec) rec.status = res.status();
    });
  }

  async close(): Promise<void> {
    await this.browser?.close();
  }

  async goto(url: string): Promise<number> {
    await this.page.goto(url, { waitUntil: "domcontentloaded" });
    return this.settle();
  }

  /**
   * Event-driven waiting: return as soon as, since the action began, the DOM
   * has been quiet for `quietMs`, no short timers are pending, and the network
   * has been idle for as long. Replaces `sleep(2000)`. Returns the ms waited.
   */
  async settle(o: Partial<SettleOptions> = {}): Promise<number> {
    const { quietMs, timeoutMs } = { ...this.settleOptions, ...o };
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      const nodeNow = performance.now();
      const netQuiet = nodeNow - Math.max(this.lastNetworkActivity, t0);
      if (this.inflight.size === 0 && netQuiet >= quietMs) {
        try {
          const q = await this.page.evaluate(quietStateInPage);
          const sinceAction = performance.now() - t0;
          const domQuiet = Math.min(q.now - q.lastMutation, sinceAction);
          if (!q.loading && q.pendingTimers === 0 && domQuiet >= quietMs) break;
        } catch {
          // Navigation destroyed the execution context; keep waiting.
        }
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    return performance.now() - t0;
  }

  async observe(): Promise<Observation> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.page.evaluate(snapshotInPage);
      } catch (e) {
        if (attempt >= 3) throw e;
        await this.settle();
      }
    }
  }

  async act(action: Action): Promise<ActResult> {
    const t = this.settleOptions;
    try {
      switch (action.kind) {
        case "click":
          await this.page.locator(`[data-scu="${action.id}"]`).click({ timeout: 3000 });
          break;
        case "type": {
          const loc = this.page.locator(`[data-scu="${action.id}"]`);
          await loc.fill(action.text, { timeout: 3000 });
          if (action.submit) await loc.press("Enter");
          break;
        }
        case "select": {
          const loc = this.page.locator(`[data-scu="${action.id}"]`);
          try {
            await loc.selectOption({ label: action.option }, { timeout: 3000 });
          } catch {
            await loc.selectOption(action.option, { timeout: 3000 });
          }
          break;
        }
        case "navigate":
          await this.page.goto(action.url, { waitUntil: "domcontentloaded" });
          break;
        case "done":
        case "fail":
          return { ok: true, settleMs: 0 };
      }
    } catch (e) {
      return { ok: false, error: firstLine(e), settleMs: 0 };
    }
    const settleMs = await this.settle(t);
    return { ok: true, settleMs };
  }
}

function firstLine(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.split("\n")[0]!.slice(0, 200);
}
