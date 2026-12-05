import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BrowserSubstrate } from "../src/substrate/browser.js";

const icon = (name: string) => `<svg class="icon"><use href="#icon-${name}"></use></svg>`;
const longPara = "Lorem ipsum dolor sit amet. ".repeat(60);
const PAGE = `<!doctype html><html><body>
  <h1>Results</h1>
  <a href="/r/1">Spinach Lasagna</a>
  <div class="stars">${icon("star")}${icon("star")}${icon("star")}${icon("star")}${icon("star-half")}</div>
  <span>1,824 Ratings</span>
  <svg aria-label="Verified seller"><circle r="4"/></svg>
  <p id="long">${longPara}END_OF_PARAGRAPH</p>
  <div style="height:5000px"></div>
  <p>Footer: max temperature 425 degrees</p>
  <script>Element.prototype.getBoundingClientRect = function () { return undefined; };</script>
</body></html>`;

let sub: BrowserSubstrate;
before(async () => {
  sub = new BrowserSubstrate();
  await sub.launch();
  await sub.page.setContent(PAGE);
});
after(() => sub.close());

test("snapshot survives pages that patch DOM methods, and keeps icons and long paragraphs", async () => {
  const obs = await sub.observe();
  assert.ok(obs.text.includes("★★★★½"), `star glyphs missing: ${obs.text.join(" / ")}`);
  assert.ok(obs.text.includes("(Verified seller)"));
  assert.ok(obs.text.some((t) => t.endsWith("END_OF_PARAGRAPH")), "long paragraph was truncated");
});

test("read_page returns text beyond the snapshot window, and query matches", async () => {
  const all = await sub.read();
  assert.match(all, /max temperature 425/);
  const hit = await sub.read("temperature");
  assert.match(hit, /425 degrees/);
  assert.ok(hit.length < all.length);
  assert.match(await sub.read("zzzz-nothing"), /No text on this page matches/);
});

test("run_js returns JSON from page code, reports errors, and caps output", async () => {
  assert.equal(await sub.runJs("return document.querySelectorAll('svg use').length"), "5");
  assert.match(await sub.runJs("return [...document.querySelectorAll('a')].map(a => a.textContent)"), /Spinach Lasagna/);
  assert.match(await sub.runJs("throw new Error('boom')"), /^error: boom/);
  assert.match(await sub.runJs("return 'x'.repeat(20000)"), /truncated/);
});
