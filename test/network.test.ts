import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startFixtureServer, type FixtureServer } from "../bench/fixture-server.js";
import { contactIdFrom, emailFrom, findEmailPlan, findEmailTask, onboardPlan, onboardTask } from "../bench/tasks.js";
import { SkillLibrary } from "../src/compiler/library.js";
import { induce } from "../src/network/induce.js";
import { ApiLibrary } from "../src/network/library.js";
import { FnExtractor, ScriptedPolicy } from "../src/policy/scripted.js";
import { Runtime } from "../src/runtime.js";
import { BrowserSubstrate } from "../src/substrate/browser.js";
import type { Task } from "../src/types.js";

let server: FixtureServer;
let sub: BrowserSubstrate;
let dir: string;
let rt: Runtime;
let api: ApiLibrary;
let current: Task;

const person = (i: number) => onboardTask(server.url, `Person ${i}`, `p${i}@example.com`, ["Acme", "Globex", "Initech", "Umbrella"][i % 4]!, `met at event #${i}`);

before(async () => {
  server = await startFixtureServer();
  server.setLatency(40);
  sub = new BrowserSubstrate();
  await sub.launch();
  dir = await mkdtemp(join(tmpdir(), "scu-net-"));
  api = new ApiLibrary(join(dir, "api"));
  rt = new Runtime(sub, new SkillLibrary(join(dir, "skills")), () => new ScriptedPolicy(onboardPlan(current)), new FnExtractor((o) => contactIdFrom(o)), { api });
});
after(async () => {
  await sub.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

const stored = (id: string) => server.contacts.find((c) => c.id === id);

test("one UI run induces a two-request API program with CSRF and dataflow", async () => {
  current = person(1);
  const r = await rt.run(current);
  assert.equal(r.mode, "interpreted");
  assert.ok(r.success, r.result);
  assert.deepEqual(r.induced, { version: 1, steps: 2 });
  const p = (await api.get(current.template))!;
  const [create, note] = p.steps;
  assert.equal(create!.method, "POST");
  assert.equal(create!.url, "/api/contacts");
  assert.equal(create!.headers["x-csrf-token"], "{{t:csrf-token}}");
  assert.deepEqual(create!.body, { kind: "json", value: { name: "{{p:name}}", email: "{{p:email}}", company: "{{p:company}}", notes: "" } });
  assert.equal(note!.url, "/api/contacts/{{s0:id}}/notes", "the new id flows from the first response into the second URL");
  assert.deepEqual(note!.body, { kind: "json", value: { text: "{{p:note}}" } });
});

test("the next run skips the UI entirely and does the same work", async () => {
  current = person(2);
  const r = await rt.run(current);
  assert.equal(r.mode, "api");
  assert.equal(r.turns, 0);
  assert.equal(r.actions, 0);
  assert.equal(r.requests, 2);
  const c = stored(r.result)!;
  assert.equal(c.name, "Person 2");
  assert.equal(c.company, "Initech");
  assert.deepEqual(c.notes.map((n) => n.text), ["met at event #2"]);
});

test("a batch of 20 runs through the API in parallel, every record correct", async () => {
  const tasks = Array.from({ length: 20 }, (_, i) => person(100 + i));
  const b = await rt.runBatch(tasks, 8);
  assert.equal(b.tiers.api, 20);
  b.reports.forEach((r, i) => {
    const c = stored(r.result)!;
    assert.equal(c.email, `p${100 + i}@example.com`);
    assert.deepEqual(c.notes.map((n) => n.text), [`met at event #${100 + i}`]);
  });
});

test("a UI redesign does not touch the API tier", async () => {
  server.setVariant(2);
  current = person(3);
  const r = await rt.run(current);
  server.setVariant(1);
  assert.equal(r.mode, "api");
  assert.equal(stored(r.result)?.name, "Person 3");
});

test("an API change trips a guard, falls back to the UI, and re-learns the new API", async () => {
  server.setApiVersion(2);
  current = person(4);
  const r = await rt.run(current);
  assert.ok(r.success, r.result);
  assert.notEqual(r.mode, "api");
  assert.match(r.deopt?.reason ?? "", /api: HTTP 410/);
  assert.deepEqual(r.induced, { version: 1, steps: 2 });
  assert.equal((await api.get(current.template))!.steps[0]!.url, "/api/v2/contacts");
  current = person(5);
  const again = await rt.run(current);
  assert.equal(again.mode, "api");
  assert.equal(stored(again.result)?.notes[0]?.text, "met at event #5");
  server.setApiVersion(1);
});

test("read tasks: the answer is located in a JSON array by matching the parameter", async () => {
  const reader = new Runtime(sub, new SkillLibrary(join(dir, "skills2")), () => new ScriptedPolicy(findEmailPlan(current)), new FnExtractor((o) => emailFrom(o, current.params.name!)), {
    api: new ApiLibrary(join(dir, "api2")),
  });
  current = findEmailTask(server.url, "Grace Hopper");
  const first = await reader.run(current);
  assert.equal(first.result, "grace@cobol.dev");
  assert.ok(first.induced && "version" in first.induced, JSON.stringify(first.induced));
  current = findEmailTask(server.url, "Alan Turing");
  const r = await reader.run(current);
  assert.equal(r.mode, "api");
  assert.equal(r.result, "alan@bletchley.uk");
});

test("a sentence answer: the id is the value, the parameters inside it stay parameters", () => {
  const params = { name: "Ada Abel", email: "ada@x.io", note: "Intro call" };
  const out = induce({
    key: "k",
    template: "t",
    origin: "http://h",
    params,
    tokens: [],
    exchanges: [
      { seq: 0, method: "POST", url: "http://h/api/c", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: params.name, email: params.email }), status: 201, contentType: "application/json", json: { id: "C-9", name: params.name, email: params.email } },
      { seq: 1, method: "POST", url: "http://h/api/c/C-9/notes", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: params.note }), status: 201, contentType: "application/json", json: { id: "N-1", text: params.note, contactId: "C-9" } },
    ],
    result: "I created Ada Abel (ada@x.io). Its contact ID is C-9 and the note Intro call is on it.",
  });
  assert.ok(out.ok, !out.ok ? out.reason : "");
  const r = out.program.result;
  assert.equal(r.kind, "path");
  assert.equal(r.kind === "path" && r.template, "I created {{p:name}} ({{p:email}}). Its contact ID is {{value}} and the note {{p:note}} is on it.");
  assert.equal(out.program.steps[1]!.url, "/api/c/{{s0:id}}/notes");
});
