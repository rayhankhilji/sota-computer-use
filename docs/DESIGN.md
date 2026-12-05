# Design: 100x faster, cheaper, more reliable computer use

## The cost model

A typical computer-use task today is about 50 steps × (one screenshot of ~1.4k tokens + growing history + reasoning) × several seconds of inference and fixed sleeps. That works out to about $0.50–2 and 3–6 minutes per task.

The loop wastes work three ways, and the three are independent, so the savings multiply:

1. **It re-perceives** what the computer already knows. The screen is a pixel version of a structured state the machine holds, and the model spends compute turning pixels back into that state.
2. **It re-thinks** what it already solved. Every run reasons from scratch.
3. **It waits like a human**: steps run one after another, with fixed sleeps, and every action is treated as if it can't be undone.

Cutting each by about 10x gives 10 × 10 × 10.

## 1. Don't look: perceive only surprise

- **Predictive coding / video codecs.** Send a keyframe, then only the delta. Most UI actions change a small fraction of the screen. *Implemented:* `src/perception/render.ts`, with stable element ids from `data-scu` stamping.
- **Use the cheapest channel**, in this order: API → network → DOM/accessibility → draw calls → pixels. Pixels are the fallback. *Implemented:* DOM layer and network logging. *Planned:* network-layer compilation, then a pixel fallback for canvas apps.
- **Match the output to the information in the action.** Picking one of about 300 elements carries about 8 bits; agents often spend hundreds of tokens of reasoning plus coordinates on it. *Implemented:* element-id tools with `strict: true`. Reasoning depth is set by `effort`.

## 2. Don't think: compile habits

- **Tracing JIT.** The model is the interpreter and a successful run is the trace. Compile the trace into a program protected by guards: the page we expect to be on, the element signature, and the post-condition. When a guard fails, deoptimise to the model from the current screen, then patch the trace. *Implemented:* `src/runtime.ts` and `src/compiler/`.
- **Parameter lifting.** Typed values that match task parameters become `{{slots}}`, so one habit serves every instance of a template.
- **Result classification.** An answer that comes from the parameters is templated, so a replay needs zero model calls. An answer read off the page (an id, a total) costs one extraction call on the final screen, not a whole episode.
- **Zipf.** A small set of task types carries most of the volume. Compiling that set is where the 100x is; the model handles the long tail.
- *Planned:* **network-layer compilation** (lift the XHR/fetch log of a GUI run into direct API calls) and a **shared affordance graph** (screen states as nodes, actions as edges, gathered across agents).

## 3. Don't wait: event-driven and reversible

- **Settle, don't sleep.** The page is settled once, since the action began, the DOM has been quiet for N ms, no short timers are pending (debounces, deferred renders), and the network is idle. Long timers and deep timer chains are ignored, so pollers can't stall it. *Implemented:* `SETTLE_PROBE_SCRIPT` and `BrowserSubstrate.settle()`.
- **Batching.** The model can issue several actions per turn when it can already see every target. A batch stops early when an action fails or the page navigates. *Implemented.*
- *Planned:* **reversible substrate** (fork browser contexts or VMs, search in parallel, hold back side-effecting actions as commit points), **speculative action batches** (a small model proposes, the large model verifies), and **two-speed control** (a slow planner with a fast local executor).

## Reliability

Per-step success rates compound: 0.95 per step over 50 steps leaves about 8% end to end. So fewer steps (compilation, API lifting) raise reliability exponentially, guards turn silent failures into detected ones, and forking makes most errors cheap to undo. The tool that makes agents faster also makes them more reliable.

## Experiments that would falsify this

1. **Surprise rate.** Median fraction of elements and text changed per step on real trajectories. If it is under 5%, deltas pay off.
2. **Repetition.** Fraction of real tasks whose skeleton matches an earlier task. This is the ceiling on gains from compilation.
3. **Guard survival.** Replay a trace across UI versions and data. If over 90% of replays complete without a deopt, the model is the exception handler, not the engine.
4. **Idle share.** Time spent in fixed sleeps compared with inference in today's agents.

`npm run bench -- --policy claude` measures 1 to 3 on the fixture. Repeating it on real sites is roadmap item 1.
