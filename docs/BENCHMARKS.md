# Benchmark results (December 2026)

## Odysseys2: long live-web tasks (15-task test split)

[Odysseys2](https://odysseys.dev) has 100 long tasks on the live web, typically 10–60 minutes each, such as "compare every laptop on two Amazon results pages and build a workbook". Each task has a rubric of about 10 items, 982 items in all. The published score for a run is 100 × items met ÷ items, or 0 if the judge suspects fabrication.

**How we ran it.** The release includes the tasks, the rubrics, the judge's exact system prompt and the scoring rule, but no runner, so we wrote `eval/odysseys/run.ts`.
- **Split.** A seeded shuffle, fixed before any run, chose 15 test tasks stratified by category and 3 separate dev tasks. Published Opus 5.5 averages 69.1 on these 15 and 71.2 on all 100.
- **Tuning.** We tuned the harness only on the dev tasks, then froze it and ran each test task once.
- **Agent.** Claude Opus 5.5 at effort `high`, as in the published BrowserCode runs. Limits: 60 minutes, as published, and $6 of model spend per task.
- **Judge.** We use the released prompt byte for byte, with the published deterministic scoring. Each judge gets the numbered trajectory (actions, tool results, the page observations the agent received), the deliverable files and step-labelled screenshots. **Our judge is Claude Opus 5.5, not the official GPT-5.6 Luna** (it costs about $1 per task), so the scores are close to the official grading but not identical.
- **Browser and network.** One headless Chromium in a cloud container with a datacenter IP. The published runs used Browser Use Cloud browsers. Google, DuckDuckGo, Yelp (DataDome), a Cloudflare-protected court docket and Dealroom blocked us. We never try to get past a bot wall; the agent logs the block and uses another legitimate route.

**What the harness adds for long tasks** (`src/tools/`):
- a workspace where the agent writes `PLAN.md` and its deliverables (CSV, Markdown); the files also act as memory that survives context compaction;
- `read_pages`: up to 30 URLs read in parallel in background tabs by Claude Haiku 5.5, about 1/40 of Opus's price, with verbatim quotes. It reads PDFs with page citations;
- server-side compaction;
- a cost budget and a deadline, with warnings and a final turn to deliver;
- a review pass against `PLAN.md` and the files before `done` is accepted.

| | All 15 | Without the 2 blocked tasks | Perfect runs | Median minutes |
|---|---|---|---|---|
| **scu (Opus 5.5)** | **64.9** | **71.4** | 0 | **17** |
| Opus 5.5, BrowserCode high (published) | 69.1 | 69.7 | 1 | 30 |
| GPT-6 Astra (published) | 83.5 | 85.6 | 6 | 30 |
| Grok 4.7, BrowserCode high (published) | 62.0 | 63.1 | 1 | 24 |
| GPT-5.6 Luna, BrowserCode high (published) | 61.0 | 67.0 | 1 | 13 |

**Paired with the same model:**
- Against Opus 5.5 in BrowserCode, our mean is −4.1 points on all 15 tasks, with a 95% interval of ±16.2.
- Without the 2 blocked tasks it's +1.8 (±16.0).
- **We read this as level with the same model in BrowserCode, not better.**
- We used about 60% of BrowserCode's median time.
- We spent $4.07 per task on the agent and about $1 on judging.
- Per-task results: [`eval/results/ody2-test.md`](../eval/results/ody2-test.md).

**What the judge's findings showed:**
- **No perfect runs.** Almost every task lost one or two items to self-inflicted errors: rows breaking the agent's own stated rules, derived values presented as observed, a known error left unfixed.
- **Blocks cut both ways.** The Maryland rate-case docket was behind Cloudflare, so the agent scored 20 against Opus's 80. On a dev task where Yelp blocked every page, documenting the block honestly scored 100, because that rubric accepts empty tables in that case. We report the score both with and without blocked tasks.
- **Two harness bugs, both fixed after the test run:**
  - The Haiku reader said "not on page" for two prices that load late.
  - One run ended when the agent's own script crashed its tab. We scored it as it stood, with no re-run.
- **Dev iterations** (dev tasks only):
  - The first version quit early and sometimes wrote inferred values as observed, which the judge zeroed as suspected fabrication.
  - Fixes: whole-scope coverage, labelling derived values, deliverable skeletons created first, progress reminders, and page observations included in the trace so the judge can see what the agent saw.
  - Effect: one dev task went from 50 to 90, and another from 0 (zeroed) to 40.

**What we did not run:** Cua Driver Bench. It measures a macOS desktop-control layer (MCP tools driving native apps), not a browser, so there's nothing comparable to run in this Linux container.

## WebArena-Verified, hard subset

[WebArena-Verified](https://github.com/ServiceNow/webarena-verified) is ServiceNow's audited release of WebArena. Every task, reference answer and checker has been reviewed by hand.
- **Apps:** real web apps run locally in Docker (a Magento admin panel, a Magento shop, a Postmill forum).
- **Scoring:** deterministic, with no AI judge. The official evaluator checks the agent's final JSON answer and the **HTTP requests it actually sent**. A "change the page title" task passes only if the save request carried the new title.
- **Hard subset:** 258 tasks chosen because the 8 agents in the authors' study mostly failed them; 48% have a predicted success rate of 20% or less.

**What we ran:** all hard-subset tasks for the three sites that fit on our machine's disk: Shopping Admin 55, Shopping 56, Reddit 42, plus the 5 that use both Shopping and Reddit. That's **158 of 258**.
- **GitLab (57 tasks):** not run. Its image is about 34 GB unpacked, more than was left on the disk next to the other three.
- **Wikipedia and Map (36 tasks):** not run. They need roughly 60 to 100 GB of data downloads.

**Setup:**
- Both agents use the same Claude model at effort `medium`, with caps of 50 model calls and 15 minutes per task.
- Both get the benchmark's **official prompt** (`examples/prompts/<site>.md`), unmodified.
- Both log in through the images' header auto-login and have their HAR recorded the same way.
- A site is reset to its pristine image after any task that sent a state-changing request.
- Each task was run once per agent, in the same order; the two agents ran one after the other, not at the same time.
- The agent was not changed after the first smoke test: no tuning on these tasks.

| Agent | Passed | Success | 95% CI | $/task | Median time | Mean time | Model calls/task | Input tokens/task |
|---|---|---|---|---|---|---|---|---|
| **scu** | 117/158 | **74.1%** | 66.7–80.3% | **$0.085** | **24 s** | **31 s** | **5.8** | **59k** |
| Claude computer use | 118/158 | **74.7%** | 67.4–80.8% | $0.181 | 46 s | 71 s | 9.9 | 197k |

| | n | scu | computer use |
|---|---|---|---|
| Reddit | 42 | 85.7% | 92.9% |
| Shopping | 56 | 71.4% | 69.6% |
| Shopping Admin | 55 | 70.9% | 72.7% |
| Reddit + Shopping | 5 | 40.0% | 0.0% |
| *Retrieve* | 54 | 74.1% | 81.5% |
| *Mutate* | 88 | 73.9% | 71.6% |
| *Navigate* | 16 | 75.0% | 68.8% |

**Reading it:**
- **Accuracy is a tie.** Only one of the two agents passed 15 tasks: 7 scu, 8 computer use (exact McNemar p = 1.0). 110 tasks were passed by both and 125 by at least one.
- **Cost and time are not a tie.** On the same tasks scu used **2.1x less money**, **2.3x less time** and **3.3x fewer input tokens**. In total that is $13.47 against $28.54, and 82 minutes against 187.
- **Computer use is better at reading:** retrieve tasks, 81.5% against 74.1%.
- **scu is slightly better at changing things:** mutate and navigate tasks.
- **For reference:** a [third-party report](https://arxiv.org/abs/2611.02102) lists about 70% for the same model on the *full* 812-task set. We could only read that number in a summary, not the paper's own table, and we found no published hard-subset numbers.

**Where scu fails (41 tasks), from the evaluator's messages:**
- **Answer content (14):** the wrong sort order ("most recent" read off a feed sorted by popularity), lists missing an item, full product names where only an attribute was asked for, or a found answer where the correct status was "not found".
- **Changes that weren't made (23):**
  - it typed a form but never submitted it, yet still reported success;
  - it used bulk actions that this image deliberately disables, without checking the result;
  - it changed the right thing through a different page from the one the checker expects (bulk attribute update instead of the product's save);
  - wrong field values.
- **Wrong final page (4):** NAVIGATE tasks that ended on a page with the wrong filter or sort.

The most common failure is reporting success without checking the outcome. A verify step after state-changing actions is the obvious next fix. It has not been applied or measured here.

Reproduce: `eval/webarena/run.ts` (`--agent scu` or `--agent claude-computer-use`), `eval/webarena/report.ts`. Per-task results: [`eval/results/wav-hard.json`](../eval/results/wav-hard.json), [`eval/results/wav-hard.md`](../eval/results/wav-hard.md).

### Harness v2/v3: write receipts and answer review (December 2026)

**What changed.**
- **Write receipts.** The substrate records every write request: POST, PUT and DELETE, plain form submits included. After each turn the agent sees what the page actually sent to the server, with decoded fields and status codes.
- **Review.** A claimed change is checked against that write log before the answer is accepted.
- **Rules.** Change things through the page's own controls rather than hand-built requests. Reach filtered or sorted views with the site's own controls. Copy values in full. Take the closest option when none matches exactly. Lists must cover every page.

**How we tested it.** The changes were designed from the hard-subset failures, so the hard subset is no longer a clean test. For a clean test we ran the old (v1) and new harness on **two seeded random samples of 60 WebArena-Verified tasks outside the hard subset**, drawn on our three sites and never examined: [`eval/webarena/unseenA-tasks.json`](../eval/webarena/unseenA-tasks.json) and [`unseenB-tasks.json`](../eval/webarena/unseenB-tasks.json). Both use the official evaluator, the same model (Opus 5.5 at medium effort) and the same limits.

| Set | v1 | v2/v3 | Only v1 passed | Only new passed | $/task v1 → new | Median time |
|---|---|---|---|---|---|---|
| Unseen A (60), v2 | 75.0% | **78.3%** | 1 | 3 | $0.064 → $0.091 | 18 s → 24 s |
| Unseen B (60), v3 | 78.3% | **80.0%** | 0 | 1 | $0.070 → $0.094 | 21 s → 23 s |
| **Both unseen (120)** | 76.7% | **79.2%** | 1 | 4 | | |
| Hard subset (158; changes designed from its failures) | 74.1% | **77.2%** | 6 | 11 | $0.085 → $0.115 | 24 s → 28 s |

**The gain is real but small:** +2.5 points on unseen tasks, not statistically significant (McNemar p ≈ 0.4).
- Lookups improved the most: 74% to 85% on the hard subset.
- Changes did not improve.
- The changes that still fail are mostly hard for everyone. Claude computer use fails them as well, and several hinge on checker-specific expectations:
  - per-item saves rather than the admin's bulk actions;
  - a duplicated review title kept twice in one task and dropped in another;
  - a contact form the task says not to submit, but whose checker expects a submit request.
- **One rule backfired.** "Prefer the exact name" made the agent refuse a "games forum" task, because the forum is actually named "gaming". We replaced it with "take the closest match", and v3 uses that version.

**For context** (other agents' numbers are self-reported, on different subsets, and not directly comparable):
- The only published hard-258 score we found is **38.4%** (SKILL.nb, arXiv 2606.08049), on all six sites.
- The best full-812 scores we found are 73.9% (NorthCUA-Pro), 71.6% (GPT-6 Astra) and 70.3% (Opus 5.5) (NorthCUA report, arXiv 2611.02102).
- Our 77–80% is on three of the six sites. GitLab, Map, Wikipedia and most cross-site tasks were not run, and those are the hardest groups for every published agent.

## WebVoyager

Three ways of putting **the same model** (`claude-opus-5-5`, effort `medium`) on the web, run head to head on live WebVoyager tasks:

| Agent | What it is |
|---|---|
| **scu** (this repo) | Semantic DOM snapshots with deltas, element-id tools, `read_page`, `run_js`, event-driven settle. Habit compilation is off: benchmark tasks are one-offs. |
| **Browser Use** 1.0.9 | Open-source leader. Its default agent gives the model one tool: a persistent Python REPL with raw CDP, `js()` and `http_get`. |
| **Claude computer use** | Anthropic's `computer_toolset_20260801`: screenshots and pixel coordinates, plus a `navigate` tool. |

All three agents share the same setup:
- the same identically spawned Chromium, reached over CDP;
- the same user agent and network;
- the same caps: 30 model calls and 8 minutes per task;
- the same autonomy instruction;
- the same start (the task's website open);
- the same screenshot recorder for the judge.

Each task was run once per agent, with the agents running concurrently.

**Judge:** WebVoyager's official auto-eval prompt (the final answer plus the last 3 screenshots, SUCCESS / NOT SUCCESS). The judge model is `claude-opus-5-5` instead of GPT-4V, and it is the same for every agent.

## Headline: held-out set (60 unseen tasks, scu v4)

These tasks were drawn after all development was finished. They are disjoint from the 61-task test set and the 12-task dev set used while building v3 and v4.

| Agent | All tasks | 95% CI | Tasks without bot walls (48) | $/task | Median time | Input tokens/task |
|---|---|---|---|---|---|---|
| Browser Use | **90.0%** | 80–95% | 87.5% | **$0.053** | 31s | 31.7k |
| Claude computer use | 83.3% | 72–91% | **93.8%** | $0.106 | 33s | 78.2k |
| **scu v4** | 81.7% | 70–89% | 89.6% | $0.106 | **27s** | 65.3k |

Pairwise, none of these differences is statistically significant on 60 tasks (McNemar p ≥ 0.23).

**Where the gap comes from.** The 12 tasks with bot walls (Cloudflare on Cambridge Dictionary and Allrecipes, Google's "unusual traffic" page) separate the agents:
- Browser Use passed all 5 Cambridge tasks. Each time it hit the challenge in the browser, waited, then fetched the raw HTML with `http_get` from Python, going around the browser. It used raw HTTP in 22% of all runs.
- We did not build a way around bot walls. scu only waits for a challenge page to clear, as a person would.

Without the walls, scu and Browser Use are level, and Claude computer use is ahead.

## Earlier test set (61 tasks, scu v3)

| Agent | All tasks | Without walls (52) | $/task | Median time |
|---|---|---|---|---|
| Browser Use | 95.1% | 96.2% | $0.056 | 23s |
| **scu v3** | 83.6% | 90.4% | $0.095 | 27s |
| Claude computer use | 82.0% | 90.4% | $0.106 | 34s |

Browser Use vs scu: McNemar p = 0.04. On this run Browser Use did not yet have to start on the task's website (it went straight to deep links, which on this network meant fewer bot walls). That asymmetry is fixed in the held-out run.

## What changed between versions, and why

| Version | Change | Found by |
|---|---|---|
| v1 → v3 | `read_page(query)`: whole-page text in one call instead of many scrolls | v1 failures on long pages |
| | Paragraphs were cut at 300 characters; now 4000 | v1 answers saying "text was cut off" |
| | Rating stars drawn as SVG icons rendered as ★/½/☆; labelled icons by label | dev set (Allrecipes) |
| | Native `getBoundingClientRect` saved before page scripts can patch it | crash on a Google page |
| | Retry instead of crash when a turn hits `max_tokens` | test run |
| v3 → v4 | `run_js`: exact in-page extraction with selectors | Browser Use source review |
| | Evidence rules: verify outcomes; check filters, dates, counts; never answer from memory | Browser Use's system prompt |
| | "2 turns left, deliver now" warning | v3 runs that timed out with no answer |
| | A query read scrolls the passage into view, so screenshots show the evidence | judge failing correct answers as "unsupported" |
| | Wait up to 30s for challenge interstitials to clear | Browser Use's wait loops |

On the dev set: v2 scored 8/12, v3 9/12, v4 11/12 (the one miss was a Cloudflare wall). On held-out tasks v4 scored 81.7%, or 89.6% without walls.

## Harness bugs found and fixed along the way (and why the first run was discarded)

The first full run (scu v1 70.5%, Claude computer use 82.0%, Browser Use 93.4%) is kept in `eval/results/wv-main.md`, but it is confounded:
- **Different browser launches.** The Playwright-launched agents and the CDP-spawned Browser Use saw different bot-wall rates.
- **Too few screenshots for fast runs.** Browser Use's 3-second recorder left the judge with 0–2 screenshots on fast runs, so it judged them on the answer text alone.

Both issues are fixed: one browser and one recorder for all agents.

## Context: published WebVoyager numbers (not comparable)

These use different judges, task subsets, patches and dates. Many are self-reported.

| System | Reported | Notes |
|---|---|---|
| browser-control (Fable 5) | 99.2% | self-reported; GPT-5.5 judge; 615 tasks |
| Magnitude | 93.9% | 590 tasks after patches; LLM judge with manual review |
| browser-control (Opus 4.8) | 90.4% | self-reported |
| Browser Use (gpt-4o, 2024) | 89.1% | 586 tasks |
| OpenAI Operator | 87.0% | evaluator not stated; an independent human re-evaluation found 68.6% |
| Agent-E | 73.1% | human evaluation |
| WebVoyager (GPT-4V) | 59.1% | the original paper |

## Caveats

- **Sample size.** 60 tasks give confidence intervals about ±10 points. Most differences here are within noise.
- **The judge is the same model as the agents.** Any self-preference applies to all three equally. The judge reads 3 screenshots, so evidence that never appears on screen counts against an agent.
- **Bot walls depend on this cloud IP and change over the day.** Results on a residential network would differ, for all agents.
- **Task set.** Amazon and Booking were excluded, because they block this network for everyone. So were tasks pinned to dates now in the past, and Google Flights has only one task left.
- **Browser Use ran its default local agent** (no cloud browser, proxy or captcha solver). That is the fair comparison here; their cloud product would do better on walled sites.
- **Total spend:** about $77 recorded over 651 agent runs plus the judge, and a few dollars more in interrupted runs.

Reproduce with `eval/README.md`. Per-task results, answers, screenshots and judge reasoning are written to `eval/.runs/` (not committed). Summaries are in `eval/results/`.
