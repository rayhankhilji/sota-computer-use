/**
 * WebVoyager (He et al., 2024): 643 live-web tasks on 15 sites.
 *
 * Task set used here:
 *  - the official task file, with the community's Magnitude patches applied
 *    (53 impossible tasks removed, 68 stale tasks rewritten);
 *  - sites that block automated browsers from this network are excluded
 *    (they fail for every agent and measure nothing);
 *  - tasks pinned to explicit calendar dates are excluded (those dates are in
 *    the past now, so the tasks are impossible as written);
 *  - a seeded, per-site stratified sample.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EvalTask } from "./agents/common.js";

const DATA = "https://raw.githubusercontent.com/MinorJerry/WebVoyager/main/data/WebVoyager_data.jsonl";
const PATCHES = "https://raw.githubusercontent.com/magnitudedev/webvoyager/main/data/patches.json";
export const DATA_DIR = new URL("./.data/", import.meta.url).pathname;

/** Sites that serve a bot challenge to headless Chromium from this environment (checked 2026-12-05). */
export const BLOCKED_SITES = ["Amazon", "Booking"];

const MONTH = "(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)";
const DATED = new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(st|nd|rd|th)?\\b|\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?${MONTH}\\b|\\b20(2[3-6])-\\d\\d-\\d\\d\\b`, "i");

async function cached(url: string, file: string): Promise<string> {
  const path = join(DATA_DIR, file);
  try {
    return await readFile(path, "utf8");
  } catch {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download failed ${res.status}: ${url}`);
    const text = await res.text();
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(path, text);
    return text;
  }
}

export interface TaskSet {
  tasks: EvalTask[];
  stats: { total: number; removedByPatch: number; rewritten: number; blockedSite: number; dated: number; eligible: number };
}

export async function loadWebVoyager(): Promise<TaskSet> {
  const rows = (await cached(DATA, "WebVoyager_data.jsonl"))
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { web_name: string; id: string; ques: string; web: string });
  const patches = JSON.parse(await cached(PATCHES, "patches.json")) as Record<string, { remove?: boolean; new?: string }>;
  const stats = { total: rows.length, removedByPatch: 0, rewritten: 0, blockedSite: 0, dated: 0, eligible: 0 };
  const tasks: EvalTask[] = [];
  for (const r of rows) {
    const p = patches[r.id];
    if (p?.remove) {
      stats.removedByPatch++;
      continue;
    }
    const question = p?.new ?? r.ques;
    if (p?.new) stats.rewritten++;
    if (BLOCKED_SITES.includes(r.web_name)) {
      stats.blockedSite++;
      continue;
    }
    if (DATED.test(question)) {
      stats.dated++;
      continue;
    }
    tasks.push({ id: r.id, site: r.web_name, question, startUrl: r.web });
  }
  stats.eligible = tasks.length;
  return { tasks, stats };
}

/** Deterministic per-site sample: the same seed always picks the same tasks. */
export function sample(tasks: EvalTask[], perSite: number, seed = 42): EvalTask[] {
  let s = seed >>> 0;
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const bySite = new Map<string, EvalTask[]>();
  for (const t of tasks) bySite.set(t.site, [...(bySite.get(t.site) ?? []), t]);
  const out: EvalTask[] = [];
  for (const site of [...bySite.keys()].sort()) {
    const pool = [...bySite.get(site)!];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    out.push(...pool.slice(0, perSite));
  }
  return out;
}
