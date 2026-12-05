import assert from "node:assert/strict";
import { test } from "node:test";
import { instantiate, lift, resolve, resultSpec, signatureOf } from "../src/compiler/skill.js";
import type { ElementInfo, Observation } from "../src/types.js";

const el = (id: string, role: string, name: string, hints: ElementInfo["hints"] = {}, tag = "button"): ElementInfo => ({
  id,
  role,
  name,
  tag,
  hints,
});
const obs = (elements: ElementInfo[], text: string[] = []): Observation => ({ url: "http://x/p", title: "t", elements, text });

test("lift and instantiate round-trip, longest parameter first", () => {
  const params = { name: "Ada Lovelace", first: "Ada" };
  const lifted = lift("Open Ada Lovelace (Ada)", params);
  assert.equal(lifted, "Open {{name}} ({{first}})");
  assert.equal(instantiate(lifted, { name: "Grace Hopper", first: "Grace" }), "Open Grace Hopper (Grace)");
});

test("resolve prefers accessible name, falls back to two structural hints, else fails the guard", () => {
  const before = obs([el("1", "button", "Save", { htmlId: "save", nameAttr: "go" })]);
  const sig = signatureOf(before.elements[0]!, before);
  // Renamed but structurally identical: still found.
  assert.equal(resolve(sig, obs([el("9", "button", "Store", { htmlId: "save", nameAttr: "go" })]))?.id, "9");
  // Renamed and re-identified: guard fails.
  assert.equal(resolve(sig, obs([el("9", "button", "Store", { htmlId: "other" })])), undefined);
  // Different role never matches.
  assert.equal(resolve(sig, obs([el("9", "link", "Save", { htmlId: "save" }, "a")])), undefined);
});

test("repeated elements are disambiguated by position", () => {
  const o = obs([el("1", "button", "Delete"), el("2", "button", "Delete"), el("3", "button", "Delete")]);
  const sig = signatureOf(o.elements[1]!, o);
  assert.equal(sig.nth, 1);
  assert.equal(resolve(sig, obs([el("7", "button", "Delete"), el("8", "button", "Delete")]))?.id, "8");
});

test("answers are templated when they come from the goal, extracted when they come from the page", () => {
  const final = obs([], ["Contact ID", "C-1042"]);
  const goal = "Create a contact named Ada";
  assert.deepEqual(resultSpec("Created Ada", goal, { name: "Ada" }, final), { kind: "template", value: "Created {{name}}" });
  assert.deepEqual(resultSpec("C-1042", goal, { name: "Ada" }, final), { kind: "extract" });
});
