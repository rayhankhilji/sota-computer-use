/**
 * Code that runs inside the page. Everything here must be self-contained:
 * Playwright serialises these functions and evaluates them in the browser.
 */
import type { Observation } from "../types.js";

/**
 * Installed before any page script runs. Tracks two things so we can wait for
 * the screen to *settle* instead of sleeping for a fixed time:
 *  - the timestamp of the last DOM mutation (ignoring our own id stamping);
 *  - short timers that are scheduled but have not fired yet (debounces,
 *    deferred renders). Long timers and deep timer chains (pollers, clocks)
 *    are ignored so they cannot hold the page "unsettled" forever.
 */
export const SETTLE_PROBE_SCRIPT = `
// Some bundlers (esbuild keepNames, used by tsx) wrap functions in __name();
// serialised page functions then need it defined in the page.
globalThis.__name = globalThis.__name || ((f) => f);
(() => {
  if (window.__scu) return;
  const state = { lastMutation: performance.now(), counter: 0, pending: new Set() };
  window.__scu = state;
  const MAX_DELAY = 500, MAX_CHAIN = 3;
  let depth = 0;
  const _set = window.setTimeout, _clear = window.clearTimeout;
  window.setTimeout = function (fn, delay, ...args) {
    const d = Number(delay) || 0;
    const myDepth = depth + 1;
    const track = d <= MAX_DELAY && myDepth <= MAX_CHAIN;
    const id = _set.call(window, function () {
      state.pending.delete(id);
      const prev = depth; depth = myDepth;
      try { return typeof fn === "function" ? fn.apply(this, args) : (0, eval)(fn); }
      finally { depth = prev; }
    }, d);
    if (track) state.pending.add(id);
    return id;
  };
  window.clearTimeout = function (id) { state.pending.delete(id); return _clear.call(window, id); };
  // Keep the agent in one tab: popups open in place.
  window.open = function (url) { if (url) location.href = String(url); return window; };
  const start = () => {
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "attributes" && r.attributeName === "data-scu") continue;
        state.lastMutation = performance.now();
        return;
      }
    });
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  if (document.documentElement) start();
  else document.addEventListener("readystatechange", start, { once: true });
})();
`;

export interface PageQuiet {
  /** performance.now() in the page. */
  now: number;
  /** Timestamp of the last meaningful DOM mutation. */
  lastMutation: number;
  /** Short timers scheduled but not yet fired. */
  pendingTimers: number;
  loading: boolean;
}

export function quietStateInPage(): PageQuiet {
  const s = (window as unknown as { __scu?: { lastMutation: number; pending?: Set<unknown> } }).__scu;
  return {
    now: performance.now(),
    lastMutation: s?.lastMutation ?? 0,
    pendingTimers: s?.pending?.size ?? 0,
    loading: document.readyState !== "complete",
  };
}

/**
 * Build a semantic snapshot of the visible page. Assigns each interactive
 * element a stable `data-scu` id that survives across snapshots, which is what
 * makes delta encoding possible.
 */
export function snapshotInPage(): Observation {
  const w = window as unknown as { __scu?: { counter: number } };
  if (!w.__scu) w.__scu = { counter: 0 } as never; // probe not installed (e.g. about:blank)
  const scu = w.__scu!;

  const INTERACTIVE =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable="true"],' +
    '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"],' +
    '[role="option"], [role="combobox"], [role="textbox"], [role="switch"], [onclick]';

  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) !== 0;
  };
  const clean = (s: string | null | undefined, max = 80): string =>
    (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

  const implicitRole = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = ((el as HTMLInputElement).type || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      if (t === "search") return "searchbox";
      return "textbox";
    }
    if ((el as HTMLElement).isContentEditable) return "textbox";
    return "button";
  };

  const accessibleName = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria) return clean(aria);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const t = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (clean(t)) return clean(t);
    }
    const id = el.getAttribute("id");
    if (id) {
      const lab = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lab && clean(lab.textContent)) return clean(lab.textContent);
    }
    const wrap = el.closest("label");
    if (wrap && clean(wrap.textContent)) return clean(wrap.textContent);
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const inp = el as HTMLInputElement;
      if (["submit", "button", "reset"].includes(inp.type) && inp.value) return clean(inp.value);
    }
    const ph = el.getAttribute("placeholder");
    if (ph) return clean(ph);
    if (tag !== "select" && tag !== "textarea" && tag !== "input") {
      const t = clean((el as HTMLElement).innerText);
      if (t) return t;
    }
    const title = el.getAttribute("title") ?? el.querySelector("img")?.getAttribute("alt");
    return clean(title);
  };

  // Only describe a window around the viewport (one screen above, two below);
  // the agent scrolls to see more. Keeps observations bounded on huge pages.
  const vh = window.innerHeight || 800;
  const near = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return r.bottom > -vh && r.top < vh * 3;
  };
  const MAX_ELEMENTS = 250;
  const elements: Observation["elements"] = [];
  const interactiveSet = new Set<Element>();
  for (const el of Array.from(document.querySelectorAll(INTERACTIVE))) {
    if (!visible(el)) continue;
    interactiveSet.add(el);
    if (!near(el) || elements.length >= MAX_ELEMENTS) continue;
    if (el.tagName === "A" && el.getAttribute("target") === "_blank") el.setAttribute("target", "_self");
    let id = el.getAttribute("data-scu");
    if (!id) {
      id = String(++scu.counter);
      el.setAttribute("data-scu", id);
    }
    const tag = el.tagName.toLowerCase();
    const info: Observation["elements"][number] = {
      id,
      role: implicitRole(el),
      name: accessibleName(el),
      tag,
      hints: {},
    };
    if (tag === "input" || tag === "textarea") {
      const inp = el as HTMLInputElement;
      if (inp.type === "checkbox" || inp.type === "radio") info.checked = inp.checked;
      else if (inp.value && !["submit", "button", "reset"].includes(inp.type)) info.value = clean(inp.value, 120);
      if (inp.type) info.hints.type = inp.type;
    }
    if (tag === "select") {
      const sel = el as HTMLSelectElement;
      info.value = clean(sel.selectedOptions[0]?.textContent);
      info.options = Array.from(sel.options).map((o) => clean(o.textContent, 40)).slice(0, 30);
    }
    if ((el as HTMLButtonElement).disabled) info.disabled = true;
    const htmlId = el.getAttribute("id");
    if (htmlId) info.hints.htmlId = htmlId;
    const nameAttr = el.getAttribute("name");
    if (nameAttr) info.hints.nameAttr = nameAttr;
    const testId = el.getAttribute("data-testid");
    if (testId) info.hints.testId = testId;
    const ph = el.getAttribute("placeholder");
    if (ph) info.hints.placeholder = ph;
    const href = el.getAttribute("href");
    if (href) info.hints.href = href;
    elements.push(info);
  }

  // Visible text: each element's *own* text nodes, so nothing is duplicated.
  // Table rows are emitted whole so cells stay associated.
  const text: string[] = [];
  const insideInteractive = (el: Element | null): boolean => {
    for (let p = el; p; p = p.parentElement) if (interactiveSet.has(p)) return true;
    return false;
  };
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OPTION", "SELECT", "TEXTAREA"]);
  let chars = 0;
  const MAX_TEXT_CHARS = 9000;
  const walk = (el: Element): void => {
    if (chars > MAX_TEXT_CHARS || SKIP.has(el.tagName) || !visible(el)) return;
    const r = el.getBoundingClientRect();
    if (r.bottom < -vh || r.top > vh * 3) return;
    if (el.tagName === "TR") {
      const cells = Array.from(el.children).map((c) => clean((c as HTMLElement).innerText, 60));
      const row = cells.filter(Boolean).join(" | ");
      if (row) {
        text.push(row);
        chars += row.length;
      }
      return;
    }
    if (!insideInteractive(el)) {
      let own = "";
      for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) own += n.textContent;
      const t = clean(own, 300);
      if (t.length > 1) {
        text.push(t);
        chars += t.length;
      }
    }
    for (const c of Array.from(el.children)) walk(c);
  };
  if (document.body) walk(document.body);

  const sh = document.documentElement.scrollHeight;
  const below = Math.max(0, sh - (window.scrollY + vh));
  const view = `scrolled ${Math.round(window.scrollY)}px of ${sh}px` + (below > 50 ? `, ${Math.round(below / vh * 10) / 10} screens more below` : ", at bottom");
  return { url: location.href, title: document.title, elements, text: text.slice(0, 250), view };
}
