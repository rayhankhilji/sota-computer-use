import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startFixtureServer, type FixtureServer } from "../bench/fixture-server.js";
import {
  contactIdFrom,
  createContactPlan,
  createContactTask,
  emailFrom,
  findEmailPlan,
  findEmailTask,
} from "../bench/tasks.js";
import { SkillLibrary } from "../src/compiler/library.js";
import { renderDelta, renderFull } from "../src/perception/render.js";
import { FnExtractor, ScriptedPolicy } from "../src/policy/scripted.js";
import { Runtime } from "../src/runtime.js";
import { BrowserSubstrate } from "../src/substrate/browser.js";
import type { Task } from "../src/types.js";

let server: FixtureServer;
let sub: BrowserSubstrate;
let dir: string;

before(async () => {
  server = await startFixtureServer();
  server.setLatency(150);
  sub = new BrowserSubstrate();
  await sub.launch();
  dir = await mkdtemp(join(tmpdir(), "scu-skills-"));
});

after(async () => {
  await sub.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("perception", () => {
  test("ids are stable across observations and deltas are small", async () => {
    await sub.goto(`${server.url}/contacts/new`);
    const a = await sub.observe();
    const name = a.elements.find((e) => e.name === "Full name")!;
    await sub.act({ kind: "type", id: name.id, text: "Barbara Liskov" });
    const b = await sub.observe();
    assert.equal(b.elements.find((e) => e.name === "Full name")!.id, name.id);
    const delta = renderDelta(a, b);
    assert.match(delta, /^SAME PAGE/);
    assert.match(delta, /value="Barbara Liskov"/);
    assert.ok(delta.length < renderFull(b).length / 3, "delta should be much smaller than a keyframe");
  });

  test("settle waits for debounced async content instead of a fixed sleep", async () => {
    await sub.goto(`${server.url}/`);
    const a = await sub.observe();
    const q = a.elements.find((e) => e.role === "searchbox")!;
    const r = await sub.act({ kind: "type", id: q.id, text: "Turing" });
    assert.ok(r.ok);
    const b = await sub.observe();
    assert.ok(b.text.includes("1 contact(s)"), `filtered results should be on screen, got: ${b.text.join(" / ")}`);
    assert.ok(r.settleMs < 2000, `settled in ${Math.round(r.settleMs)}ms`);
  });
});

describe("habits", () => {
  const makeRuntime = (planFor: (t: Task) => ConstructorParameters<typeof ScriptedPolicy>[0], task: () => Task) => {
    let calls = 0;
    const rt = new Runtime(
      sub,
      new SkillLibrary(dir),
      () => {
        calls++;
        return new ScriptedPolicy(planFor(task()));
      },
      new FnExtractor((obs) => contactIdFrom(obs) || emailFrom(obs, task().params.name!)),
    );
    return { rt, policies: () => calls };
  };

  test("first run interprets, second run replays with zero policy calls", async () => {
    let current = createContactTask(server.url, "Barbara Liskov", "barbara@mit.edu", "Globex");
    const { rt } = makeRuntime(createContactPlan, () => current);

    const first = await rt.run(current);
    assert.equal(first.mode, "interpreted");
    assert.ok(first.success, first.result);
    assert.match(first.result, /^C-\d+$/);
    assert.ok(first.usage.modelCalls >= 3);
    assert.equal(first.skill?.steps, 5);

    current = createContactTask(server.url, "Donald Knuth", "don@taocp.org", "Initech");
    const second = await rt.run(current);
    assert.equal(second.mode, "compiled");
    assert.ok(second.success);
    assert.match(second.result, /^C-\d+$/);
    assert.notEqual(second.result, first.result);
    // The only model call left is the one-shot extraction of the new id.
    assert.equal(second.usage.modelCalls, 1);
    assert.equal(second.turns, 0);
    const saved = server.contacts.find((c) => c.name === "Donald Knuth");
    assert.deepEqual(saved && { email: saved.email, company: saved.company }, { email: "don@taocp.org", company: "Initech" });
  });

  test("a UI change fails a guard, the model finishes the task, the habit is patched", async () => {
    server.setVariant(2); // "Save contact" becomes "Create contact" with a new id
    try {
      let current = createContactTask(server.url, "Leslie Lamport", "leslie@paxos.org", "Acme");
      const { rt } = makeRuntime(createContactPlan, () => current);

      const deopt = await rt.run(current);
      assert.equal(deopt.mode, "compiled+deopt");
      assert.ok(deopt.success, deopt.result);
      assert.equal(deopt.deopt?.at, 4, "the first four steps still held");
      assert.equal(deopt.skill?.version, 2);
      assert.ok(server.contacts.some((c) => c.name === "Leslie Lamport"));

      current = createContactTask(server.url, "Tony Hoare", "tony@quicksort.uk", "Umbrella");
      const patched = await rt.run(current);
      assert.equal(patched.mode, "compiled");
      assert.ok(patched.success);
      assert.equal(patched.turns, 0);
    } finally {
      server.setVariant(1);
    }
  });

  test("read-only lookups compile too: one extraction call, no policy turns", async () => {
    let current = findEmailTask(server.url, "Grace Hopper");
    const { rt } = makeRuntime(findEmailPlan, () => current);
    const first = await rt.run(current);
    assert.equal(first.result, "grace@cobol.dev");
    current = findEmailTask(server.url, "Alan Turing");
    const second = await rt.run(current);
    assert.equal(second.mode, "compiled");
    assert.equal(second.result, "alan@bletchley.uk");
    // Page-derived answer, so exactly one extraction call and no policy turns.
    assert.equal(second.turns, 0);
    assert.equal(second.usage.modelCalls, 1);
  });
});
