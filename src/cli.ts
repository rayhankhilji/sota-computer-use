/**
 * scu: run a task in a browser with Claude as the interpreter and the habit
 * library as the compiler.
 *
 *   npm run scu -- --url https://example.com "Find the contact page and report the email"
 *   npm run scu -- --url http://127.0.0.1:4173 \
 *       --template "Find the email address of {name}" --param name="Grace Hopper"
 *   npm run scu -- --skills          # list compiled habits
 *
 * Run the same --template again with different --param values: the second
 * run replays the compiled habit instead of calling the model.
 */
import { parseArgs } from "node:util";
import { SkillLibrary } from "./compiler/library.js";
import { ClaudeExtractor, ClaudePolicy, type Effort } from "./policy/claude.js";
import { Runtime } from "./runtime.js";
import { BrowserSubstrate } from "./substrate/browser.js";
import type { Task } from "./types.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string" },
    template: { type: "string" },
    param: { type: "string", multiple: true, default: [] },
    model: { type: "string" },
    effort: { type: "string" },
    "max-turns": { type: "string" },
    "no-compile": { type: "boolean", default: false },
    "full-observations": { type: "boolean", default: false },
    skills: { type: "boolean", default: false },
    dir: { type: "string", default: ".skills" },
    headed: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});

async function main() {
  const lib = new SkillLibrary(values.dir!);
  if (values.skills) {
    for (const s of await lib.list()) {
      console.log(`${s.key}  v${s.version}  ${s.steps.length} steps  runs=${s.stats.runs} replays=${s.stats.replays} deopts=${s.stats.deopts}`);
      console.log(`  ${s.template}`);
    }
    return;
  }
  const template = values.template ?? positionals.join(" ");
  if (!template || !values.url) {
    console.error('usage: scu --url <start url> "<goal>"   or   scu --url <url> --template "... {x} ..." --param x=value');
    process.exit(2);
  }
  const params: Record<string, string> = {};
  for (const p of values.param!) {
    const i = p.indexOf("=");
    if (i < 1) throw new Error(`--param expects key=value, got ${p}`);
    params[p.slice(0, i)] = p.slice(i + 1);
  }
  const task: Task = { template, params, startUrl: values.url };

  const sub = new BrowserSubstrate({ headless: !values.headed });
  await sub.launch();
  try {
    const rt = new Runtime(
      sub,
      lib,
      () => new ClaudePolicy({ model: values.model, effort: values.effort as Effort | undefined }),
      new ClaudeExtractor({ model: values.model }),
      {
        compile: !values["no-compile"],
        deltas: !values["full-observations"],
        maxTurns: values["max-turns"] ? Number(values["max-turns"]) : undefined,
        log: values.json ? undefined : (s) => console.error(`· ${s}`),
      },
    );
    const r = await rt.run(task);
    if (values.json) {
      console.log(JSON.stringify(r, null, 2));
    } else {
      console.log(`\n${r.success ? "✓" : "✗"} ${r.result}`);
      console.log(
        `  mode=${r.mode}${r.deopt ? ` (deopt at step ${r.deopt.at + 1})` : ""}  model calls=${r.usage.modelCalls}  actions=${r.actions}  ` +
          `wall=${Math.round(r.wallMs)}ms  cost=$${r.costUSD.toFixed(4)}`,
      );
      console.log(
        `  tokens: in=${r.usage.inputTokens} cache-read=${r.usage.cacheReadTokens} cache-write=${r.usage.cacheWriteTokens} out=${r.usage.outputTokens}  ` +
          `observation≈${r.usage.observationTokensEst} (screenshots would be ≈${r.perception.screenshotTokensEst})`,
      );
    }
    process.exitCode = r.success ? 0 : 1;
  } finally {
    await sub.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
