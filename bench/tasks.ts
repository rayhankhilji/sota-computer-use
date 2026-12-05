/** Benchmark tasks against the TinyCRM fixture, plus scripted plans for offline runs. */
import type { ScriptedPlan } from "../src/policy/scripted.js";
import type { Task } from "../src/types.js";

export const CREATE_CONTACT = "Create a contact named {name} with email {email} at company {company}, then report the new contact ID";
export const FIND_EMAIL = "Find the email address of {name}";
export const ONBOARD =
  "Create a contact named {name} with email {email} at company {company}, add the note {note} to it, then report the new contact ID";

export const createContactTask = (base: string, name: string, email: string, company: string): Task => ({
  template: CREATE_CONTACT,
  params: { name, email, company },
  startUrl: `${base}/`,
});

export const findEmailTask = (base: string, name: string): Task => ({
  template: FIND_EMAIL,
  params: { name },
  startUrl: `${base}/`,
});

/** Reads "Contact ID" off a contact page snapshot (definition lists render as consecutive text lines). */
export function contactIdFrom(text: string[] | string): string {
  const lines = Array.isArray(text) ? text : text.split("\n").map((l) => l.trim());
  const i = lines.findIndex((l) => l === "Contact ID");
  return i >= 0 ? (lines[i + 1] ?? "") : (lines.join(" ").match(/C-\d+/)?.[0] ?? "");
}

export function emailFrom(text: string[] | string, name: string): string {
  const lines = Array.isArray(text) ? text : text.split("\n").map((l) => l.trim());
  const row = lines.find((l) => l.startsWith(name + " |"));
  return row?.split(" | ")[1] ?? "";
}

export const createContactPlan = (t: Task): ScriptedPlan => ({
  intents: [
    { role: "link", name: /^(new|add) contact$/i, do: "click" },
    { role: "textbox", name: "Full name", do: "type", value: t.params.name },
    { role: "textbox", name: "Email", do: "type", value: t.params.email },
    { role: "combobox", name: "Company", do: "select", value: t.params.company },
    { role: "button", name: /^(save|create) contact$/i, do: "click" },
  ],
  result: (obs) => contactIdFrom(obs.text),
});

export const findEmailPlan = (t: Task): ScriptedPlan => ({
  intents: [{ role: "searchbox", name: "Search contacts", do: "type", value: t.params.name }],
  result: (obs) => emailFrom(obs.text, t.params.name!),
});

export const onboardTask = (base: string, name: string, email: string, company: string, note: string): Task => ({
  template: ONBOARD,
  params: { name, email, company, note },
  startUrl: `${base}/`,
});

export const onboardPlan = (t: Task): ScriptedPlan => ({
  intents: [
    ...createContactPlan(t).intents,
    { role: "textbox", name: "Note", do: "type", value: t.params.note },
    { role: "button", name: "Add note", do: "click" },
  ],
  result: (obs) => contactIdFrom(obs.text),
});
