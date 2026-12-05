# WebVoyager results: `wv-final`

All agents: model `claude-opus-5-5`, effort `medium`, max 30 model calls, 8-minute deadline per task, same headless Chromium, user agent and network, run concurrently on the same tasks. Judge: WebVoyager's official auto-eval prompt (last 3 screenshots + final answer) with `claude-opus-5-5` instead of GPT-4V; identical for every agent.

Tasks: 61 (seeded per-site sample, seed 42), from 467 eligible of 643.

| Agent | Success | 95% CI | Mean $/task | $/success | Median time | Mean time | Model calls | Actions | Input tok/task | Output tok/task |
|---|---|---|---|---|---|---|---|---|---|---|
| **scu** | 51/61 (83.6%) | 72.4%–90.8% | $0.095 | $0.113 | 27s | 35s | 5.8 | 3.4 | 60,979 | 1,540 |
| **browser-use** | 58/61 (95.1%) | 86.5%–98.3% | $0.056 | $0.059 | 23s | 36s | 5.2 | 4.4 | 36,456 | 1,241 |
| **claude-computer-use** | 50/61 (82.0%) | 70.5%–89.6% | $0.106 | $0.129 | 34s | 45s | 5.8 | 14.3 | 76,309 | 1,067 |

### How agents got their answers

| Agent | Left the task's site | Used raw HTTP from code | Runs with <3 judge screenshots |
|---|---|---|---|
| scu | 8.2% | 0.0% | 0 |
| browser-use | 9.8% | 23.0% | 5 |
| claude-computer-use | 8.2% | 0.0% | 0 |

### Excluding 9 tasks where any agent reported a bot wall

| Agent | Success | 95% CI |
|---|---|---|
| scu | 47/52 (90.4%) | 79.4%–95.8% |
| browser-use | 50/52 (96.2%) | 87.0%–98.9% |
| claude-computer-use | 47/52 (90.4%) | 79.4%–95.8% |

Walled tasks: Allrecipes--1, Allrecipes--40, Allrecipes--8, Cambridge Dictionary--11, Cambridge Dictionary--30, Cambridge Dictionary--4, Cambridge Dictionary--41, Cambridge Dictionary--6, Google Search--14

## Head to head (paired, same tasks)

| scu vs | scu passed, other failed | other passed, scu failed | McNemar p | Both passed | Other is N× slower (geo-mean) | Other costs N× more (geo-mean) |
|---|---|---|---|---|---|---|
| browser-use | 1 | 8 | 0.039 | 50 | 0.96× | 0.52× |
| claude-computer-use | 4 | 3 | 1.000 | 47 | 1.22× | 1.16× |

## By site

| Site | scu | browser-use | claude-computer-use |
|---|---|---|---|
| Allrecipes | 5/5 | 5/5 | 4/5 |
| Apple | 4/5 | 5/5 | 5/5 |
| ArXiv | 5/5 | 5/5 | 4/5 |
| BBC News | 4/5 | 4/5 | 4/5 |
| Cambridge Dictionary | 1/5 | 5/5 | 0/5 |
| Coursera | 5/5 | 5/5 | 4/5 |
| ESPN | 5/5 | 5/5 | 5/5 |
| GitHub | 5/5 | 5/5 | 5/5 |
| Google Flights | 1/1 | 1/1 | 1/1 |
| Google Map | 4/5 | 5/5 | 5/5 |
| Google Search | 3/5 | 4/5 | 4/5 |
| Huggingface | 4/5 | 4/5 | 4/5 |
| Wolfram Alpha | 5/5 | 5/5 | 5/5 |

Total agent spend: $15.675; judge spend: $6.222.

## Per task

| Task | scu | browser-use | claude-computer-use |
|---|---|---|---|
| Allrecipes--1 | ✅ $0.044 32s | ✅ $0.078 53s | ✅ $0.099 53s |
| Allrecipes--26 | ✅ $0.078 34s | ✅ $0.136 190s | ✅ $0.162 97s |
| Allrecipes--36 | ✅ $0.037 45s | ✅ $0.057 51s | ❌ $0.046 44s |
| Allrecipes--40 | ✅ $0.040 20s | ✅ $0.067 56s | ✅ $0.083 40s |
| Allrecipes--8 | ✅ $0.065 44s | ✅ $0.050 46s | ✅ $0.099 61s |
| Apple--15 | ✅ $0.364 117s | ✅ $0.049 24s | ✅ $0.083 29s |
| Apple--17 | ✅ $0.070 26s | ✅ $0.046 17s | ✅ $0.084 35s |
| Apple--25 | ✅ $0.035 11s | ✅ $0.018 12s | ✅ $0.080 26s |
| Apple--35 | ❌ $0.044 12s | ✅ $0.020 10s | ✅ $0.140 88s |
| Apple--38 | ✅ $0.367 118s | ✅ $0.044 19s | ✅ $0.074 23s |
| ArXiv--10 | ✅ $0.057 10s | ✅ $0.018 11s | ✅ $0.047 12s |
| ArXiv--19 | ✅ $0.142 48s | ✅ $0.064 36s | ✅ $0.122 49s |
| ArXiv--27 | ✅ $0.061 11s | ✅ $0.019 12s | ✅ $0.043 9s |
| ArXiv--35 | ✅ $0.156 25s | ✅ $0.036 18s | ❌ $0.081 29s |
| ArXiv--6 | ✅ $0.297 27s | ✅ $0.024 13s | ✅ $0.316 96s |
| BBC News--1 | ❌ $0.124 40s | ✅ $0.082 39s | ❌ $0.347 94s |
| BBC News--17 | ✅ $0.107 45s | ❌ $0.038 22s | ✅ $0.220 83s |
| BBC News--31 | ✅ $0.058 27s | ✅ $0.026 15s | ✅ $0.067 21s |
| BBC News--32 | ✅ $0.060 34s | ✅ $0.067 35s | ✅ $0.096 43s |
| BBC News--34 | ✅ $0.054 27s | ✅ $0.042 27s | ✅ $0.182 73s |
| Cambridge Dictionary--11 | ✅ $0.052 72s | ✅ $0.013 23s | ❌ $0.073 33s |
| Cambridge Dictionary--30 | ❌ $0.038 45s | ✅ $0.041 22s | ❌ $0.099 49s |
| Cambridge Dictionary--4 | ❌ $0.043 43s | ✅ $0.013 11s | ❌ $0.084 45s |
| Cambridge Dictionary--41 | ❌ $0.046 121s | ✅ $0.082 77s | ❌ $0.093 99s |
| Cambridge Dictionary--6 | ❌ $0.043 47s | ✅ $0.068 85s | ❌ $0.084 83s |
| Coursera--0 | ✅ $0.050 18s | ✅ $0.023 17s | ✅ $0.048 16s |
| Coursera--27 | ✅ $0.094 36s | ✅ $0.054 47s | ✅ $0.157 79s |
| Coursera--37 | ✅ $0.075 26s | ✅ $0.046 35s | ❌ $0.114 52s |
| Coursera--40 | ✅ $0.094 41s | ✅ $0.068 42s | ✅ $0.125 63s |
| Coursera--5 | ✅ $0.081 33s | ✅ $0.050 43s | ✅ $0.074 36s |
| ESPN--0 | ✅ $0.088 25s | ✅ $0.037 20s | ✅ $0.068 22s |
| ESPN--12 | ✅ $0.045 14s | ✅ $0.028 20s | ✅ $0.063 24s |
| ESPN--28 | ✅ $0.074 28s | ✅ $0.010 12s | ✅ $0.072 24s |
| ESPN--42 | ✅ $0.081 26s | ✅ $0.021 18s | ✅ $0.062 22s |
| ESPN--7 | ✅ $0.134 50s | ✅ $0.056 40s | ✅ $0.103 54s |
| GitHub--1 | ✅ $0.039 18s | ✅ $0.031 24s | ✅ $0.050 15s |
| GitHub--10 | ✅ $0.090 24s | ✅ $0.040 19s | ✅ $0.120 51s |
| GitHub--15 | ✅ $0.049 17s | ✅ $0.022 14s | ✅ $0.065 21s |
| GitHub--33 | ✅ $0.023 10s | ✅ $0.037 18s | ✅ $0.112 41s |
| GitHub--36 | ✅ $0.073 23s | ✅ $0.034 15s | ✅ $0.059 19s |
| Google Flights--40 | ✅ $0.084 27s | ✅ $0.069 47s | ✅ $0.098 39s |
| Google Map--0 | ✅ $0.092 31s | ✅ $0.038 32s | ✅ $0.117 53s |
| Google Map--21 | ✅ $0.038 17s | ✅ $0.024 18s | ✅ $0.062 23s |
| Google Map--29 | ✅ $0.025 13s | ✅ $0.020 17s | ✅ $0.046 14s |
| Google Map--32 | ✅ $0.112 30s | ✅ $0.153 89s | ✅ $0.267 116s |
| Google Map--40 | ❌ $0.077 28s | ✅ $0.179 108s | ✅ $0.202 89s |
| Google Search--0 | ✅ $0.036 14s | ✅ $0.026 16s | ✅ $0.068 18s |
| Google Search--14 | ❌ $0.594 124s | ❌ $0.623 197s | ❌ $0.549 186s |
| Google Search--34 | ✅ $0.053 36s | ✅ $0.025 15s | ✅ $0.045 11s |
| Google Search--35 | ❌ $0.063 19s | ✅ $0.056 26s | ✅ $0.074 24s |
| Google Search--41 | ✅ $0.037 12s | ✅ $0.047 24s | ✅ $0.077 32s |
| Huggingface--1 | ❌ $0.221 77s | ❌ $0.083 57s | ❌ $0.074 31s |
| Huggingface--14 | ✅ $0.132 15s | ✅ $0.059 11s | ✅ $0.057 19s |
| Huggingface--28 | ✅ $0.079 21s | ✅ $0.055 26s | ✅ $0.091 34s |
| Huggingface--31 | ✅ $0.057 16s | ✅ $0.045 23s | ✅ $0.061 17s |
| Huggingface--37 | ✅ $0.044 19s | ✅ $0.024 20s | ✅ $0.061 20s |
| Wolfram Alpha--20 | ✅ $0.038 14s | ✅ $0.019 18s | ✅ $0.046 15s |
| Wolfram Alpha--27 | ✅ $0.117 51s | ✅ $0.026 40s | ✅ $0.063 29s |
| Wolfram Alpha--36 | ✅ $0.056 24s | ✅ $0.018 18s | ✅ $0.074 34s |
| Wolfram Alpha--4 | ✅ $0.155 64s | ✅ $0.035 37s | ✅ $0.086 35s |
| Wolfram Alpha--7 | ✅ $0.092 36s | ✅ $0.045 44s | ✅ $0.060 20s |
