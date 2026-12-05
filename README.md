# sota-computer-use

Computer use that **perceives only surprise, compiles habits, and never sleeps**.

Most computer-use agents run the same loop: screenshot → large model → one action → fixed sleep → repeat. That loop throws away work in three ways:

| Waste | What this repo does instead | Status |
|---|---|---|
| **Re-perceiving** what the computer already knows (decoding pixels back into structure) | Read the semantic layer (DOM / accessibility) and send **deltas**: after the first keyframe the model only sees what changed | ✅ v0.1 |
| **Re-thinking** solved tasks | A **tracing JIT for agents**: a successful run compiles into a guarded program that replays with no model calls, falls back to the model when a guard fails, and patches itself | ✅ v0.1 |
| **Waiting like a human** | **Event-driven settle**: wait for DOM quiet + pending timers + network idle instead of `sleep(2000)`; let the model **batch** actions it can already see | ✅ v0.1 |

The organising idea is one loop borrowed from predictive coding, branch prediction, and JIT compilers: **predict, act cheaply, and pay for intelligence only when the prediction fails.** See [`docs/DESIGN.md`](docs/DESIGN.md) for the full argument and roadmap.

## Live-web results (WebVoyager)

On 60 held-out WebVoyager tasks, with the same model (Claude Opus 5.5), browser and judge for every agent:
- **Browser Use:** 90.0%.
- **Claude computer use:** 83.3%.
- **This agent (v4):** 81.7%, the fastest of the three (27s median).

On the 48 tasks without bot walls the order changes: computer use 93.8%, this agent 89.6%, Browser Use 87.5%. Browser Use's lead on walled sites comes from fetching raw HTML around Cloudflare challenges. Full method, caveats and history: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Results so far (offline benchmark)

`npm run bench` runs the "create a contact" task family against a local CRM fixture with realistic async behaviour (debounced search, 300 ms API latency, redirect after save), then ships a "v2" UI that renames the Save button.

Scripted policy (a deterministic stand-in for the model), 5 actions per task:

| run | mode | policy calls | obs tokens sent | waiting |
|---|---|---|---|---|
| screenshot agent *(estimated)* | pixels + 1.5 s sleeps | 6 | ~8,200 | 7,500 ms |
| first run | interpreted, deltas, batching | 3 | ~300 | ~1,400 ms |
| later runs, new parameters | compiled replay | 1 (extract the new id) | 0 | ~1,400 ms |
| after the UI change | replay → guard fails at step 5 → model finishes → patched | 2 | ~170 | ~1,400 ms |
| after the patch | compiled replay | 1 | 0 | ~1,400 ms |

What these numbers do and do not show:

- Observation tokens: **~27x fewer** than screenshots on the first run, and **zero** on replays.
- Waiting: **~5x less** than fixed sleeps, with no flakiness from sleeping too little (the settle detector waits for the debounce timer and the API call, not a guess).
- Replays use **no policy turns**. Because this task's answer (a new contact id) comes off the page, a replay makes exactly one small extraction call on the final screen. Tasks whose answer follows from the parameters replay with no model call at all.
- Wall time here is dominated by the fixture's own latency, and the scripted policy has no inference time. With a real model the first run additionally costs several model round trips; replays don't. Run `npm run bench -- --policy claude` to measure real tokens, dollars, and wall time.

## Quick start

```bash
npm install
npm test            # 12 tests, offline: perception, settle, compile → replay → deopt → patch, policy request shape
npm run bench       # offline benchmark above
```

With Claude as the interpreter (Claude Opus 5.5 by default):

```bash
ant auth login      # or set ANTHROPIC_API_KEY
npm run bench -- --policy claude --effort low --replays 3 -v
```

Any site:

```bash
npm run scu -- --url https://news.ycombinator.com "What is the title of the top story?"

# Templates make runs compile into reusable habits:
npm run fixture &   # TinyCRM on http://127.0.0.1:4173
npm run scu -- --url http://127.0.0.1:4173 --template "Find the email address of {name}" --param name="Grace Hopper"
npm run scu -- --url http://127.0.0.1:4173 --template "Find the email address of {name}" --param name="Alan Turing"   # replays
npm run scu -- --skills
```

Requests to Claude opt into server-side refusal fallbacks (`fallbacks: "default"`) so a declined request is retried on a fallback model inside the same call. Remove it in `src/policy/claude.ts` if you don't want that.

## How it works

```
                ┌──────────── habit library (.skills/*.json) ────────────┐
                │  template → guarded steps (page guard, element          │
                │  signature, post-condition), parameter slots {{x}}      │
                └──────────────┬───────────────────────────▲─────────────┘
                     replay    │                           │ compile / patch
                               ▼                           │
 task ──► Runtime ──► guards hold? ──yes──► act ──► … ──► done (0 model calls)
                               │no (deopt at step k)       │
                               ▼                           │
                     Policy (Claude) ◄── delta observations ┘
                     element-id tool calls, batched
                               │
                               ▼
                 BrowserSubstrate: Playwright + in-page probes
                 (semantic snapshot, stable ids, settle detector, network log)
```

| Path | Role |
|---|---|
| `src/substrate/inpage.ts` | In-page code: semantic snapshot with stable `data-scu` ids; settle probe (DOM mutations + short pending timers) |
| `src/substrate/browser.ts` | Playwright substrate: observe, act by element id, event-driven `settle()`, XHR/fetch log for future API lifting |
| `src/perception/render.ts` | Keyframe and delta rendering, the "video codec" for UI state |
| `src/policy/claude.ts` | Claude interpreter: strict element-id tools, batching, append-only cached history, refusal handling; one-shot extractor |
| `src/policy/scripted.ts` | Deterministic policy for tests and offline benchmarks |
| `src/compiler/skill.ts` | Signatures, guard resolution, parameter lifting, result classification |
| `src/compiler/library.ts` | Habit storage |
| `src/runtime.ts` | Replay → deopt → interpret → recompile loop, with full accounting |
| `bench/` | TinyCRM fixture, tasks, benchmark |

## Roadmap

Ordered by expected gain per unit of work. Details in [`docs/DESIGN.md`](docs/DESIGN.md).

1. **Real-model benchmark suite**: more task families and sites, success rate over N runs, cost per *completed* task.
2. **Network-layer compilation**: the substrate already logs XHR/fetch. Lift a GUI trace into direct API calls, so the GUI becomes a slow spec for the backend.
3. **Reversible substrate**: snapshot and fork browser contexts and VMs, explore branches in parallel, and hold back side effects (send, pay, delete) as explicit commit points.
4. **Speculative action batches**: a small model proposes the next *k* actions and the large model verifies them in one pass.
5. **Predicted next screen**: the policy predicts the delta its action will cause, and a mismatch becomes the error signal, which gives post-conditions for free.
6. **Shared affordance graph**: habits and page-to-page transitions shared across agents and users.
7. **Pixel fallback**: a vision path for canvas apps and remote desktops, used only where the semantic layer is missing.

## License

MIT
