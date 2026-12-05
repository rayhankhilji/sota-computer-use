# sota-computer-use

**The UI is documentation for the API. Read it once.**

A web app is five layers: pixels, input, DOM, network and session. Only the network changes anything. Every click exists to help a human produce a few HTTP requests. Today's agents automate the human side, re-reading the screen on every step of every task. This repo watches the UI once, **induces the site's own API program** from the traffic, and from then on calls those operations directly. It runs inside the user's own session, N at a time, guarded, and falls back to the UI to re-learn the moment the site changes. The argument in full: [`docs/FIRST_PRINCIPLES.md`](docs/FIRST_PRINCIPLES.md).

## 100 onboardings: 23 seconds, $0.04

`npm run bench:workflow -- --policy claude --n 100`: create 100 CRM contacts, each with a note (8 UI actions each, 800 in total). Claude Opus 5.5 teaches once; the UI is redesigned mid-run; then the API moves to `/api/v2`.

| | Wall time | Model calls | Model $ | Records correct |
|---|---|---|---|---|
| **scu** | **22.9 s** | **8** | **$0.043** | **100/100** |
| Claude computer use *(est.)* | ~61 min | ~500 | ~$8.80 | |
| Browser Use *(est.)* | ~130 min | ~1,100 | ~$11.22 | |

- **The tiers.** One item through the UI with the model. 3 through the compiled UI habit (2.4 s each). 95 through the induced API: **17 ms per item** and 2 HTTP requests, with zero model calls.
- **UI redesign:** the API tier doesn't notice.
- **API move:** a guard trips on HTTP 410, one item goes back through the UI, the program is re-induced against `/api/v2`, and the batch continues.
- **The estimates** use per-turn cost and time measured on our own WebVoyager run (same model). They are lower bounds.
- **Caveat:** the CRM fixture is ours, and it isn't yet measured on third-party apps. See [what this does not claim](docs/FIRST_PRINCIPLES.md#what-this-does-not-claim-yet).

The runtime has three tiers, each falling back to the one before:

| Tier | What runs | Cost per item |
|---|---|---|
| Interpreter | Model reads a semantic snapshot with deltas, acts by element id, batches actions, waits on real page events; network recorded | model turns |
| Compiled UI habit | Guarded replay of the clicks, no model | ~2 s |
| **Induced API program** | The site's own requests, with params, dataflow and CSRF tokens templated, run in-page, in batches | **~20 ms** |

## WebArena-Verified (hard subset)

On 158 tasks from ServiceNow's audited WebArena hard subset (real Magento admin, Magento shop and forum apps, scored deterministically by the official evaluator from the agent's answer and its actual HTTP requests), with the same model and the official prompt for both agents:

| Agent | Success | $/task | Mean time | Input tokens/task |
|---|---|---|---|---|
| **scu** | 74.1% | **$0.085** | **31 s** | **59k** |
| Claude computer use | 74.7% | $0.181 | 71 s | 197k |

The two are level on accuracy (McNemar p = 1.0). scu is 2.1x cheaper and 2.3x faster. GitLab, Wikipedia and Map tasks were not run (disk). Details and failure analysis: [docs/BENCHMARKS.md](docs/BENCHMARKS.md#webarena-verified-hard-subset).

## Live-web results (WebVoyager)

On 60 held-out WebVoyager tasks, with the same model (Claude Opus 5.5), browser and judge for every agent:
- **Browser Use:** 90.0%.
- **Claude computer use:** 83.3%.
- **This agent (v4):** 81.7%, the fastest of the three (27s median).

On the 48 tasks without bot walls the order changes: computer use 93.8%, this agent 89.6%, Browser Use 87.5%. Browser Use's lead on walled sites comes from fetching raw HTML around Cloudflare challenges. Full method, caveats and history: [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## UI tier (offline benchmark)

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
npm test                  # 22 tests, offline: perception, settle, habits, API induction → batch → guard → re-induce
npm run bench:workflow    # the 100-step+ workflow benchmark (scripted teach step, no key needed)
npm run bench             # UI-tier benchmark below
```

With Claude as the interpreter (Claude Opus 5.5 by default):

```bash
ant auth login      # or set ANTHROPIC_API_KEY
npm run bench:workflow -- --policy claude --n 100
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
| `src/network/traffic.ts` | Records fetch/XHR exchanges (in the request path, so bodies survive navigation) and the page's session tokens |
| `src/network/induce.ts` | API induction: params, response dataflow, tokens, constants; keeps writes + answer source + dependencies |
| `src/network/execute.ts` | In-page batched execution with guards (status class, response shape, missing values) |
| `src/runtime.ts` | API → compiled replay → interpret tiers, `runBatch` for long workflows, deopt and re-induce, with full accounting |
| `bench/` | TinyCRM fixture (CSRF, sessions, notes, switchable UI and API versions), tasks, benchmarks |

## Roadmap

Ordered by expected gain per unit of work. Details in [`docs/DESIGN.md`](docs/DESIGN.md).

1. **Real-model benchmark suite**: more task families and sites, success rate over N runs, cost per *completed* task.
2. **Network-layer compilation** ✅ shipped (see above). Next: third-party apps (WebArena's template-based sites), calling the page's own JS for signed requests, and loops/branches induced from several runs.
3. **Reversible substrate**: snapshot and fork browser contexts and VMs, explore branches in parallel, and hold back side effects (send, pay, delete) as explicit commit points.
4. **Speculative action batches**: a small model proposes the next *k* actions and the large model verifies them in one pass.
5. **Predicted next screen**: the policy predicts the delta its action will cause, and a mismatch becomes the error signal, which gives post-conditions for free.
6. **Shared affordance graph**: habits and page-to-page transitions shared across agents and users.
7. **Pixel fallback**: a vision path for canvas apps and remote desktops, used only where the semantic layer is missing.

## License

MIT
