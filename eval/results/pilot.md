# WebVoyager results: `pilot`

All agents: model `claude-opus-5-5`, effort `medium`, max 30 model calls, 8-minute deadline per task, same headless Chromium, user agent and network, run concurrently on the same tasks. Judge: WebVoyager's official auto-eval prompt (last 3 screenshots + final answer) with `claude-opus-5-5` instead of GPT-4V; identical for every agent.

Tasks: 3 (seeded per-site sample, seed 42), from 467 eligible of 643.

| Agent | Success | 95% CI | Mean $/task | $/success | Median time | Mean time | Model calls | Actions | Input tok/task | Output tok/task |
|---|---|---|---|---|---|---|---|---|---|---|
| **scu** | 3/3 (100.0%) | 43.8%–100.0% | $0.036 | $0.036 | 18s | 18s | 3.3 | 2.3 | 12,205 | 454 |
| **browser-use** | 3/3 (100.0%) | 43.8%–100.0% | $0.030 | $0.030 | 24s | 25s | 2.3 | 1.3 | 8,976 | 358 |
| **claude-computer-use** | 2/3 (66.7%) | 20.8%–93.9% | $0.057 | $0.086 | 22s | 21s | 3.0 | 6.0 | 24,651 | 391 |

### Excluding 1 tasks where any agent reported a bot wall

| Agent | Success | 95% CI |
|---|---|---|
| scu | 2/2 (100.0%) | 34.2%–100.0% |
| browser-use | 2/2 (100.0%) | 34.2%–100.0% |
| claude-computer-use | 2/2 (100.0%) | 34.2%–100.0% |

Walled tasks: Google Search--0

## Head to head (paired, same tasks)

| scu vs | scu passed, other failed | other passed, scu failed | McNemar p | Both passed | Other is N× slower (geo-mean) | Other costs N× more (geo-mean) |
|---|---|---|---|---|---|---|
| browser-use | 0 | 0 | 1.000 | 3 | 1.42× | 0.87× |
| claude-computer-use | 1 | 0 | 1.000 | 2 | 1.16× | 1.91× |

## By site

| Site | scu | browser-use | claude-computer-use |
|---|---|---|---|
| Apple | 1/1 | 1/1 | 1/1 |
| Google Search | 1/1 | 1/1 | 0/1 |
| Wolfram Alpha | 1/1 | 1/1 | 1/1 |

Total agent spend: $0.369; judge spend: $0.271.

## Per task

| Task | scu | browser-use | claude-computer-use |
|---|---|---|---|
| Apple--25 | ✅ $0.026 16s | ✅ $0.030 22s | ✅ $0.080 26s |
| Google Search--0 | ✅ $0.043 18s | ✅ $0.030 24s | ❌ $0.046 22s |
| Wolfram Alpha--20 | ✅ $0.039 19s | ✅ $0.031 29s | ✅ $0.045 15s |
