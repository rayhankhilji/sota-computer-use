/**
 * The fleet: read many pages at once.
 *
 * The expensive model is a poor page reader. It is slow, it pays for every
 * token of every page, and on a 40-product comparison its context fills with
 * pages it has already finished with. So reading is delegated: each URL opens
 * in a background tab of the same browser (same cookies, same location
 * settings), and a small model (Claude Haiku 5.5, ~40x cheaper) extracts what
 * the instruction asks for, with verbatim quotes from the page as evidence.
 * The planner gets back a compact, quoted result per URL.
 */
import Anthropic from "@anthropic-ai/sdk";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Page } from "playwright";
import type { BrowserSubstrate } from "../substrate/browser.js";
import {
  HAIKU_5_5_PRICING,
  costUSD,
  emptyUsage,
  type Usage,
} from "../types.js";
import { tool, type ToolOutcome, type ToolProvider } from "./host.js";

const MAX_URLS = 30;
const PAGE_CHARS = 120_000;
const PDF_CHARS = 300_000;
const run = promisify(execFile);

/** PDF bytes to text with [page N] markers (poppler's pdftotext). */
async function pdfToText(bytes: Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "fleet-pdf-"));
  try {
    const f = join(dir, "doc.pdf");
    await writeFile(f, bytes);
    const { stdout } = await run(
      "pdftotext",
      ["-layout", "-enc", "UTF-8", f, "-"],
      { maxBuffer: 64 * 1024 * 1024, timeout: 60000 },
    );
    return stdout
      .split("\f")
      .map(
        (p, i) =>
          `[page ${i + 1}]\n${p
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim()}`,
      )
      .filter((p) => !/^\[page \d+\]\n?$/.test(p))
      .join("\n\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const PER_PAGE_OUT = 4000;

const READER_SYSTEM = `You read one web page for a research agent and extract exactly what its instruction asks for.
Rules:
- Use only the page text given. Never use outside knowledge, never guess, never round.
- Copy values verbatim (names, prices, model numbers, dates, counts, units).
- After each extracted value, give a short verbatim quote from the page that supports it, in quotes.
- For PDFs, the text carries [page N] markers: cite the page number with each quote.
- Write NOT ON PAGE for anything the page does not show. If the page is an error, a login wall, a CAPTCHA or bot check, or unrelated to the instruction, say so in the first line.
- Plain text, compact. No preamble.`;

export interface FleetOptions {
  model?: string;
  concurrency?: number;
  client?: Anthropic;
  /** Called with a screenshot of each page read (evidence for reviewers). */
  onShot?: (img: Buffer, label: string) => Promise<void> | void;
}

export class Fleet implements ToolProvider {
  readonly tools = [
    tool(
      "read_pages",
      `Read up to ${MAX_URLS} pages in parallel in background tabs (same browser session: cookies, location and settings carry over; your own tab does not move). A fast reader extracts what your instruction asks from each page and quotes the page as evidence. Use it whenever you need the same facts from several pages (product pages, listings, profiles, documents, search results), or one long page. It also reads PDFs (filings, contracts, reports), citing page numbers; your own tab cannot open a PDF.`,
      {
        urls: {
          type: "array",
          items: { type: "string" },
          description: "Absolute URLs",
        },
        instruction: {
          type: "string",
          description:
            "What to extract from each page, e.g. the list of fields to record, exactly as you need them",
        },
      },
      ["urls", "instruction"],
    ),
  ];
  readonly guidance = `FLEET: read_pages(urls, instruction) reads many pages at once in background tabs and returns quoted extractions. Prefer it to visiting pages one by one: collect the URLs (from a results page with run_js or read_page), then read them all in one call. Spot-check anything surprising yourself.`;

  private client: Anthropic;
  private model: string;
  private concurrency: number;

  constructor(
    private sub: BrowserSubstrate,
    private o: FleetOptions = {},
  ) {
    this.client = o.client ?? new Anthropic();
    this.model = o.model ?? "claude-haiku-5-5";
    this.concurrency = o.concurrency ?? 6;
  }

  async run(
    _name: string,
    input: Record<string, unknown>,
  ): Promise<ToolOutcome> {
    const urls = [
      ...new Set(
        ((input.urls as unknown[]) ?? [])
          .map(String)
          .filter((u) => /^https?:\/\//i.test(u)),
      ),
    ].slice(0, MAX_URLS);
    const instruction = String(input.instruction ?? "");
    if (!urls.length) return { output: "error: give absolute http(s) URLs" };
    let usage: Usage = emptyUsage();
    const results: string[] = new Array(urls.length);
    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const i = next++;
        const r = await this.readOne(urls[i]!, instruction, i + 1);
        usage = {
          ...usage,
          extraUSD: (usage.extraUSD ?? 0) + r.usd,
          modelCalls: usage.modelCalls,
        };
        results[i] = r.text;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, urls.length) }, worker),
    );
    const header = `read_pages: ${urls.length} page(s), reader ${this.model}.`;
    return { output: [header, ...results].join("\n\n"), usage };
  }

  private async readOne(
    url: string,
    instruction: string,
    n: number,
  ): Promise<{ text: string; usd: number }> {
    let page: Page | undefined;
    let title = "";
    let body = "";
    let finalUrl = url;
    let limit = PAGE_CHARS;
    try {
      page = await this.sub.openBackground();
      let pdf = false;
      await page
        .goto(url, { waitUntil: "domcontentloaded", timeout: 30000 })
        .catch((e: unknown) => {
          if (e instanceof Error && /download is starting/i.test(e.message))
            pdf = true;
          else if (!(e instanceof Error && /Timeout/i.test(e.message))) throw e;
        });
      if (
        pdf ||
        /\.pdf([?#]|$)/i.test(url) ||
        /pdf/i.test(
          (await page.evaluate(() => document.contentType).catch(() => "")) ??
            "",
        )
      ) {
        // Same session (cookies) as the browser, but read as a document rather than rendered.
        const res = await this.sub.context.request.get(url, { timeout: 60000 });
        const bytes = await res.body();
        if (bytes.subarray(0, 5).toString() === "%PDF-") {
          body = await pdfToText(bytes);
          title = `PDF, HTTP ${res.status()}, ${bytes.length} bytes`;
          limit = PDF_CHARS;
          await page.close().catch(() => {});
          page = undefined;
        }
      }
      if (page) {
        await page
          .waitForLoadState("networkidle", { timeout: 6000 })
          .catch(() => {});
        for (
          let w = 0;
          w < 15000 &&
          /^(just a moment|attention required|please wait|checking your browser|one moment)/i.test(
            await page.title().catch(() => ""),
          );
          w += 1000
        ) {
          await page.waitForTimeout(1000);
        }
        // Late-rendered content (prices, stock, reviews): wait until the text stops growing.
        let len = -1;
        for (let w = 0; w < 8000; w += 1000) {
          const cur = await page.evaluate(() => document.body?.innerText.length ?? 0).catch(() => 0);
          if (cur === len && cur > 200) break;
          len = cur;
          await page.waitForTimeout(1000);
        }
        title = await page.title().catch(() => "");
        finalUrl = page.url();
        body = await page.evaluate(pageDumpInPage);
        if (this.o.onShot)
          await this.o.onShot(
            await page
              .screenshot({ type: "jpeg", quality: 55, timeout: 8000 })
              .catch(() => Buffer.alloc(0)),
            `read_pages #${n}: ${finalUrl}`,
          );
      }
    } catch (e) {
      await page?.close().catch(() => {});
      return {
        text: `## [${n}] ${url}\nLOAD FAILED: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
        usd: 0,
      };
    }
    await page?.close().catch(() => {});
    const clipped =
      body.length > limit
        ? body.slice(0, limit) +
          `\n[... text truncated at ${limit} characters: ask about a later part with a more specific instruction, or read the page yourself]`
        : body;
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 6000,
      system: READER_SYSTEM,
      messages: [
        {
          role: "user",
          content: `INSTRUCTION: ${instruction}\n\nURL: ${finalUrl}\nTITLE: ${title}\n\nPAGE TEXT:\n${clipped}`,
        },
      ],
    });
    const u = res.usage;
    const usd = costUSD(
      {
        ...emptyUsage(),
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      },
      HAIKU_5_5_PRICING,
    );
    let text = res.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("")
      .trim();
    if (res.stop_reason === "refusal") text = "READER DECLINED this page.";
    if (text.length > PER_PAGE_OUT)
      text =
        text.slice(0, PER_PAGE_OUT) +
        "\n[... extraction truncated: ask for fewer fields or split the instruction]";
    return {
      text: `## [${n}] ${finalUrl}${finalUrl !== url ? ` (requested ${url})` : ""}\nTITLE: ${title}\n${text}`,
      usd,
    };
  }
}

/** Runs in the page: all visible text, then the links (text | href), so readers can report URLs too. */
function pageDumpInPage(): string {
  const text = (document.body?.innerText ?? "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const dedup: string[] = [];
  for (const l of text) if (dedup[dedup.length - 1] !== l) dedup.push(l);
  const links: string[] = [];
  const seen = new Set<string>();
  for (const a of Array.from(
    document.querySelectorAll("a[href]"),
  ) as HTMLAnchorElement[]) {
    const label = (a.innerText || a.getAttribute("aria-label") || a.title || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    const href = a.href;
    if (!label || !/^https?:/.test(href) || seen.has(href)) continue;
    seen.add(href);
    links.push(`${label} | ${href}`);
    if (links.length >= 400) break;
  }
  return (
    dedup.join("\n") +
    (links.length ? `\n\nLINKS (text | url):\n${links.join("\n")}` : "")
  );
}
