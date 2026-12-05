/**
 * ClaudePolicy against a stub client: checks the request shape and the
 * conversation bookkeeping (tool_result pairing, append-only history,
 * invalid-input recovery) without network access.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { ClaudePolicy } from "../src/policy/claude.js";

type Req = Anthropic.Beta.MessageCreateParamsNonStreaming;

function stubClient(responses: Partial<Anthropic.Beta.BetaMessage>[]) {
  const requests: Req[] = [];
  const client = {
    beta: {
      messages: {
        create: async (req: Req) => {
          requests.push(structuredClone(req));
          const r = responses.shift();
          if (!r) throw new Error("no more stub responses");
          return {
            usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
            ...r,
          };
        },
      },
    },
  } as unknown as Anthropic;
  return { client, requests };
}

const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use" as const, id, name, input });

test("batched tool calls become actions; results come back paired with the observation delta", async () => {
  const { client, requests } = stubClient([
    {
      stop_reason: "tool_use",
      content: [
        toolUse("t1", "type_text", { id: "2", text: "Ada", submit: false }),
        toolUse("t2", "click", { id: "6" }),
      ] as never,
    },
    { stop_reason: "tool_use", content: [toolUse("t3", "done", { result: "C-1" })] as never },
  ]);
  const p = new ClaudePolicy({ client });
  p.begin("make a contact", "PAGE x\nELEMENTS\n[2] textbox \"Name\"\n[6] button \"Save\"");
  const d1 = await p.decide();
  assert.deepEqual(d1.actions, [
    { kind: "type", id: "2", text: "Ada", submit: false },
    { kind: "click", id: "6" },
  ]);
  assert.equal(d1.usage.cacheReadTokens, 50);

  p.feedback(["ok", "skipped: the page changed before this action ran"], "SAME PAGE\n+ text: Saved");
  const d2 = await p.decide();
  assert.deepEqual(d2.actions, [{ kind: "done", result: "C-1" }]);

  const req = requests[1]!;
  assert.equal(req.model, "claude-opus-5-5");
  assert.deepEqual(req.cache_control, { type: "ephemeral" });
  assert.ok(req.tools!.every((t) => "strict" in t && t.strict === true));
  // History is append-only: user, assistant, user(tool_results + observation).
  assert.equal(req.messages.length, 3);
  const last = req.messages[2]!.content as Anthropic.Beta.BetaContentBlockParam[];
  assert.deepEqual(
    last.map((b) => (b.type === "tool_result" ? [b.tool_use_id, b.is_error] : b.type)),
    [["t1", false], ["t2", true], "text"],
  );
  // The first request's messages are an exact prefix of the second's (cache-friendly).
  assert.deepEqual(requests[0]!.messages[0], req.messages[0]);
});

test("invalid tool input is returned as an error and the batch is re-requested", async () => {
  const { client, requests } = stubClient([
    { stop_reason: "tool_use", content: [toolUse("t1", "click", { nope: 1 })] as never },
    { stop_reason: "tool_use", content: [toolUse("t2", "click", { id: "3" })] as never },
  ]);
  const p = new ClaudePolicy({ client });
  p.begin("g", "obs");
  const d = await p.decide();
  assert.deepEqual(d.actions, [{ kind: "click", id: "3" }]);
  assert.equal(d.usage.modelCalls, 2);
  const errTurn = requests[1]!.messages[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
  assert.equal(errTurn[0]!.is_error, true);
  assert.match(String(errTurn[0]!.content), /INVALID_INPUT/);
});

test("a refusal ends the episode instead of running tools", async () => {
  const { client } = stubClient([{ stop_reason: "refusal", content: [] as never }]);
  const p = new ClaudePolicy({ client });
  p.begin("g", "obs");
  const d = await p.decide();
  assert.equal(d.actions[0]!.kind, "fail");
});
