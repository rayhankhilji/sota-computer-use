/**
 * Perception: turn observations into the fewest tokens that carry the change.
 *
 * Like a video codec, we send a keyframe (full observation) when the page
 * changes identity, and otherwise only the delta: elements added, removed or
 * changed, and text that appeared or disappeared. Most UI actions change a
 * small fraction of the screen, so most turns cost a few dozen tokens.
 */
import type { ElementInfo, Observation } from "../types.js";

export function renderElement(e: ElementInfo): string {
  let s = `[${e.id}] ${e.role} "${e.name}"`;
  if (e.value !== undefined && e.value !== "") s += ` value="${e.value}"`;
  if (e.checked !== undefined) s += e.checked ? " (checked)" : " (unchecked)";
  if (e.disabled) s += " (disabled)";
  if (e.options && e.options.length) s += ` options=[${e.options.map((o) => JSON.stringify(o)).join(", ")}]`;
  return s;
}

export function renderFull(o: Observation): string {
  const lines = [`PAGE ${o.url}`, `TITLE ${o.title}`];
  if (o.view) lines.push(`VIEW ${o.view}`);
  lines.push("ELEMENTS");
  for (const e of o.elements) lines.push(renderElement(e));
  if (o.text.length) {
    lines.push("TEXT");
    for (const t of o.text) lines.push(`  ${t}`);
  }
  return lines.join("\n");
}

/** Pages are "the same page" when origin + path match: query/hash changes are deltas. */
export function samePage(a: Observation, b: Observation): boolean {
  try {
    const ua = new URL(a.url);
    const ub = new URL(b.url);
    return ua.origin === ub.origin && ua.pathname === ub.pathname;
  } catch {
    return a.url === b.url;
  }
}

export interface Delta {
  keyframe: boolean;
  added: ElementInfo[];
  removed: string[];
  changed: ElementInfo[];
  textAdded: string[];
  textRemoved: string[];
  urlChanged: boolean;
  viewChanged: boolean;
}

export function diff(prev: Observation, next: Observation): Delta {
  const keyframe = !samePage(prev, next);
  const before = new Map(prev.elements.map((e) => [e.id, e]));
  const after = new Map(next.elements.map((e) => [e.id, e]));
  const added: ElementInfo[] = [];
  const changed: ElementInfo[] = [];
  for (const [id, e] of after) {
    const p = before.get(id);
    if (!p) added.push(e);
    else if (renderElement(p) !== renderElement(e)) changed.push(e);
  }
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const bag = (xs: string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const tb = bag(prev.text);
  const ta = bag(next.text);
  const textAdded: string[] = [];
  const textRemoved: string[] = [];
  for (const [t, n] of ta) for (let i = 0; i < n - (tb.get(t) ?? 0); i++) textAdded.push(t);
  for (const [t, n] of tb) for (let i = 0; i < n - (ta.get(t) ?? 0); i++) textRemoved.push(t);
  return { keyframe, added, removed, changed, textAdded, textRemoved, urlChanged: prev.url !== next.url, viewChanged: prev.view !== next.view };
}

export function isEmptyDelta(d: Delta): boolean {
  return (
    !d.keyframe &&
    !d.urlChanged &&
    !d.viewChanged &&
    !d.added.length &&
    !d.removed.length &&
    !d.changed.length &&
    !d.textAdded.length &&
    !d.textRemoved.length
  );
}

/**
 * Render what the model needs to know about `next`, given it last saw `prev`.
 * Falls back to a keyframe when the page changed identity or the delta would
 * be larger than the full observation.
 */
export function renderDelta(prev: Observation, next: Observation): string {
  const full = renderFull(next);
  const d = diff(prev, next);
  if (d.keyframe) return full;
  if (isEmptyDelta(d)) return "NO CHANGE";
  const lines = [d.urlChanged ? `PAGE ${next.url} (same page, new URL)` : "SAME PAGE"];
  if (next.title !== prev.title) lines.push(`TITLE ${next.title}`);
  if (next.view && next.view !== prev.view) lines.push(`VIEW ${next.view}`);
  for (const e of d.added) lines.push(`+ ${renderElement(e)}`);
  for (const e of d.changed) lines.push(`~ ${renderElement(e)}`);
  if (d.removed.length) lines.push(`- [${d.removed.join("] [")}]`);
  for (const t of d.textAdded) lines.push(`+ text: ${t}`);
  for (const t of d.textRemoved) lines.push(`- text: ${t}`);
  const delta = lines.join("\n");
  return delta.length < full.length ? delta : full;
}
