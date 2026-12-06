/**
 * One browser setup for every agent under test: the same Chromium binary and
 * flags, spawned the same way and reached over CDP. A recorder captures the
 * judge's screenshots identically for every agent: on each page load and
 * every 2 seconds on the most recently active page, plus a final frame.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { Shots, USER_AGENT } from "./common.js";

const CHROME = process.env.CHROME_PATH ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

export class BrowserEnv {
  cdpUrl = "";
  private proc?: ChildProcess;
  private profile = "";
  private watcher?: Browser;
  private timer?: NodeJS.Timeout;
  private active?: Page;
  private busy = false;
  private stopped = false;
  readonly shots: Shots;

  /** intervalMs: periodic screenshots of the active page (0 = only on page loads and explicit snaps). */
  constructor(outDir: string, private intervalMs = 2000) {
    this.shots = new Shots(outDir);
  }

  async start(): Promise<void> {
    const port = await freePort();
    this.profile = await mkdtemp(join(tmpdir(), "eval-chrome-"));
    this.proc = spawn(
      CHROME,
      [
        "--headless=new",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${this.profile}`,
        "--window-size=1280,800",
        `--user-agent=${USER_AGENT}`,
        "--lang=en-US",
        "--no-first-run",
        "--no-default-browser-check",
        "--no-sandbox",
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    this.cdpUrl = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60 && !this.watcher; i++) {
      this.watcher = await chromium.connectOverCDP(this.cdpUrl).catch(() => undefined);
      if (!this.watcher) await new Promise((r) => setTimeout(r, 250));
    }
    if (!this.watcher) throw new Error("infra: chromium did not start");
    for (const c of this.watcher.contexts()) this.track(c);
    if (this.intervalMs > 0) this.timer = setInterval(() => void this.snap(), this.intervalMs);
  }

  /** Open a URL in the browser's default tab (WebVoyager starts every agent on the task's website). */
  async open(url: string): Promise<void> {
    const ctx = this.watcher!.contexts()[0]!;
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    this.active = page;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
  }

  /** Record pages of this context. Pass contexts an agent creates on its own connection. */
  track(ctx: BrowserContext): void {
    const watch = (p: Page) => {
      this.active = p;
      p.on("load", () => {
        this.active = p;
        setTimeout(() => void this.snap(), 700);
      });
    };
    ctx.pages().forEach(watch);
    ctx.on("page", watch);
  }

  /** Screenshot the most recently active page now. */
  async snap(label?: string): Promise<void> {
    const p = this.active;
    if (!p || p.isClosed() || p.url().startsWith("about:") || this.busy) return;
    this.busy = true;
    try {
      await this.shots.save(await p.screenshot({ type: "jpeg", quality: 60, scale: "css", timeout: 5000 }), label);
    } catch {
      // mid-navigation or closed; the next tick retries
    } finally {
      this.busy = false;
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.busy = false;
    await this.snap();
    await this.watcher?.close().catch(() => {});
    this.proc?.kill("SIGKILL");
    await rm(this.profile, { recursive: true, force: true }).catch(() => {});
  }
}
