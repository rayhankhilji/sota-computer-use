/**
 * WebVoyager's official auto-evaluation protocol (evaluation/auto_eval.py):
 * the same system prompt, the task, the agent's final answer and the last k
 * screenshots, verdict SUCCESS / NOT SUCCESS. The original used GPT-4V; here
 * the judge is a Claude model, identical for every agent under test.
 */
import Anthropic from "@anthropic-ai/sdk";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const SYSTEM_PROMPT = `As an evaluator, you will be presented with three primary components to assist you in your role:

1. Web Task Instruction: This is a clear and specific directive provided in natural language, detailing the online activity to be carried out. These requirements may include conducting searches, verifying information, comparing prices, checking availability, or any other action relevant to the specified web service (such as Amazon, Apple, ArXiv, BBC News, Booking etc).

2. Result Screenshots: This is a visual representation of the screen showing the result or intermediate state of performing a web task. It serves as visual proof of the actions taken in response to the instruction.

3. Result Response: This is a textual response obtained after the execution of the web task. It serves as textual result in response to the instruction.

-- You DO NOT NEED to interact with web pages or perform actions such as booking flights or conducting searches on websites.
-- You SHOULD NOT make assumptions based on information not presented in the screenshot when comparing it to the instructions.
-- Your primary responsibility is to conduct a thorough assessment of the web task instruction against the outcome depicted in the screenshot and in the response, evaluating whether the actions taken align with the given instructions.
-- NOTE that the instruction may involve more than one task, for example, locating the garage and summarizing the review. Failing to complete either task, such as not providing a summary, should be considered unsuccessful.
-- NOTE that the screenshot is authentic, but the response provided by LLM is generated at the end of web browsing, and there may be discrepancies between the text and the screenshots.
-- Note the difference: 1) Result response may contradict the screenshot, then the content of the screenshot prevails, 2) The content in the Result response is not mentioned on the screenshot, choose to believe the content.

You should elaborate on how you arrived at your final evaluation and then provide a definitive verdict on whether the task has been successfully accomplished, either as 'SUCCESS' or 'NOT SUCCESS'.`;

export interface Verdict {
  success: boolean;
  /** null when the judge's reply contained neither verdict. */
  verdict: "SUCCESS" | "NOT SUCCESS" | null;
  reasoning: string;
  screenshotsUsed: number;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export async function judge(
  client: Anthropic,
  model: string,
  question: string,
  answer: string | null,
  trajectoryDir: string,
  k = 3,
): Promise<Verdict> {
  const empty = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  // As in the original: no final answer means the task was not accomplished.
  if (!answer) return { success: false, verdict: "NOT SUCCESS", reasoning: "no final answer", screenshotsUsed: 0, usage: empty };
  const files = (await readdir(trajectoryDir).catch(() => [] as string[]))
    .map((f) => ({ f, n: Number(/^screenshot(\d+)\.jpg$/.exec(f)?.[1] ?? NaN) }))
    .filter((x) => !Number.isNaN(x.n))
    .sort((a, b) => a.n - b.n)
    .slice(-k);
  const images: Anthropic.ImageBlockParam[] = await Promise.all(
    files.map(async ({ f }) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: "image/jpeg" as const, data: (await readFile(join(trajectoryDir, f))).toString("base64") },
    })),
  );
  const res = await client.messages.create({
    model,
    max_tokens: 4000,
    output_config: { effort: "medium" },
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: `TASK: ${question}\nResult Response: ${answer}\n${images.length} screenshots at the end: ` },
          ...images,
          { type: "text", text: "Your verdict:\n" },
        ],
      },
    ],
  });
  const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
  const verdict = text.includes("NOT SUCCESS") ? "NOT SUCCESS" : text.includes("SUCCESS") ? "SUCCESS" : null;
  return {
    success: verdict === "SUCCESS",
    verdict,
    reasoning: text,
    screenshotsUsed: images.length,
    usage: {
      input: res.usage.input_tokens,
      output: res.usage.output_tokens,
      cacheRead: res.usage.cache_read_input_tokens ?? 0,
      cacheWrite: res.usage.cache_creation_input_tokens ?? 0,
    },
  };
}
