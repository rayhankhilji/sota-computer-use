# Benchmarks

Head-to-head evaluation of this project's agent (`scu`) against other ways of
putting the same model on the web, on **WebVoyager** (He et al., 2024): 643
live-web tasks across 15 sites.

| Agent | What it is |
|---|---|
| `scu` | This repo: semantic DOM snapshots with deltas, element-id tools, batched actions, event-driven settle. Habit compilation is **off** (every benchmark task is unique, so this measures the interpreter path only). |
| `claude-computer-use` | Anthropic's official computer use toolset (`computer_toolset_20260801`): screenshots + pixel coordinates, following the documented agent loop, plus a `navigate` tool because a browser viewport has no address bar. |
| `browser-use` | [Browser Use](https://github.com/browser-use/browser-use) 1.0.9, the most popular open-source browser agent, with its default settings. |

All three run the **same model** (`claude-opus-5-5`, effort `medium`) with the same caps:
- 30 model calls and an 8-minute deadline per task;
- the same headless Chromium, user agent and network;
- one identical autonomy instruction;
- interleaved on the same tasks at the same time.

## Judge

WebVoyager's official auto-evaluation protocol (`evaluation/auto_eval.py`):
its system prompt, the task, the final answer and the last 3 screenshots, with
the verdict SUCCESS / NOT SUCCESS. The one change is the judge model:
`claude-opus-5-5` instead of the deprecated GPT-4V. It is the same for every agent.

## Task set

1. Start from the official 643 tasks.
2. Apply the [Magnitude patches](https://github.com/magnitudedev/webvoyager): 53 impossible tasks removed, 68 stale tasks rewritten.
3. Exclude Amazon and Booking, which serve bot challenges to this network.
4. Exclude tasks pinned to explicit calendar dates that are now in the past.
5. Draw a seeded sample of 5 tasks per site (`--per-site`, `--seed`).

## Run it

```bash
npm install
python -m venv ~/bu-venv && ~/bu-venv/bin/pip install browser-use==1.0.9   # only for the browser-use baseline
export ANTHROPIC_API_KEY=...
npx tsx eval/run.ts --run wv-main --per-site 5 --concurrency 4
npx tsx eval/report.ts --run wv-main     # writes eval/results/wv-main.md
```

Runs resume: finished (task, agent) pairs are skipped. Trajectories, answers,
screenshots and judge reasoning are kept under `eval/.runs/<run>/<agent>/<task>/`.
