# WebVoyager results: `wv-main`

All agents: model `claude-opus-5-5`, effort `medium`, max 30 model calls, 8-minute deadline per task, same headless Chromium, user agent and network, run concurrently on the same tasks. Judge: WebVoyager's official auto-eval prompt (last 3 screenshots + final answer) with `claude-opus-5-5` instead of GPT-4V; identical for every agent.

Tasks: 61 (seeded per-site sample, seed 42), from 467 eligible of 643.

| Agent | Success | 95% CI | Mean $/task | $/success | Median time | Mean time | Model calls | Actions | Input tok/task | Output tok/task |
|---|---|---|---|---|---|---|---|---|---|---|
| **scu** | 43/61 (70.5%) | 58.1%–80.4% | $0.084 | $0.119 | 27s | 35s | 6.6 | 7.7 | 67,860 | 1,132 |
| **browser-use** | 57/61 (93.4%) | 84.3%–97.4% | $0.065 | $0.069 | 26s | 40s | 5.7 | 4.9 | 44,928 | 1,415 |
| **claude-computer-use** | 50/61 (82.0%) | 70.5%–89.6% | $0.127 | $0.155 | 39s | 50s | 7.0 | 19.2 | 104,289 | 1,307 |

### How agents got their answers

| Agent | Left the task's site | Used raw HTTP from code | Runs with <3 judge screenshots |
|---|---|---|---|
| scu | 9.8% | 0.0% | 10 |
| browser-use | 9.8% | 24.6% | 13 |
| claude-computer-use | 9.8% | 0.0% | 1 |

### Excluding 15 tasks where any agent reported a bot wall

| Agent | Success | 95% CI |
|---|---|---|
| scu | 38/46 (82.6%) | 69.3%–90.9% |
| browser-use | 45/46 (97.8%) | 88.7%–99.6% |
| claude-computer-use | 43/46 (93.5%) | 82.5%–97.8% |

Walled tasks: Allrecipes--1, Allrecipes--26, Allrecipes--36, Allrecipes--40, Allrecipes--8, Cambridge Dictionary--11, Cambridge Dictionary--30, Cambridge Dictionary--4, Cambridge Dictionary--41, Cambridge Dictionary--6, Google Map--40, Google Search--0, Google Search--14, Google Search--34, Google Search--41

## Head to head (paired, same tasks)

| scu vs | scu passed, other failed | other passed, scu failed | McNemar p | Both passed | Other is N× slower (geo-mean) | Other costs N× more (geo-mean) |
|---|---|---|---|---|---|---|
| browser-use | 0 | 14 | 0.000 | 43 | 0.87× | 0.56× |
| claude-computer-use | 4 | 11 | 0.118 | 39 | 1.30× | 1.43× |

## By site

| Site | scu | browser-use | claude-computer-use |
|---|---|---|---|
| Allrecipes | 2/5 | 5/5 | 3/5 |
| Apple | 3/5 | 5/5 | 4/5 |
| ArXiv | 5/5 | 5/5 | 5/5 |
| BBC News | 4/5 | 5/5 | 5/5 |
| Cambridge Dictionary | 1/5 | 3/5 | 0/5 |
| Coursera | 5/5 | 5/5 | 5/5 |
| ESPN | 4/5 | 5/5 | 4/5 |
| GitHub | 5/5 | 5/5 | 5/5 |
| Google Flights | 1/1 | 1/1 | 1/1 |
| Google Map | 3/5 | 5/5 | 5/5 |
| Google Search | 3/5 | 4/5 | 4/5 |
| Huggingface | 4/5 | 4/5 | 4/5 |
| Wolfram Alpha | 3/5 | 5/5 | 5/5 |

Total agent spend: $16.810; judge spend: $5.867.

## Per task

| Task | scu | browser-use | claude-computer-use |
|---|---|---|---|
| Allrecipes--1 | ❌ $0.022 26s | ✅ $0.157 121s | ✅ $0.277 129s |
| Allrecipes--26 | ❌ $0.237 114s | ✅ $0.093 63s | ✅ $0.307 107s |
| Allrecipes--36 | ✅ $0.115 51s | ✅ $0.059 51s | ❌ $0.070 31s |
| Allrecipes--40 | ❌ $0.087 45s | ✅ $0.059 43s | ✅ $0.120 49s |
| Allrecipes--8 | ✅ $0.134 42s | ✅ $0.102 64s | ❌ $0.071 31s |
| Apple--15 | ❌ $0.033 15s | ✅ $0.054 25s | ✅ $0.098 36s |
| Apple--17 | ❌ $0.288 96s | ✅ $0.055 26s | ❌ $0.283 132s |
| Apple--25 | ✅ $0.016 10s | ✅ $0.015 13s | ✅ $0.080 24s |
| Apple--35 | ✅ $0.052 17s | ✅ $0.021 9s | ✅ $0.112 37s |
| Apple--38 | ✅ $0.064 33s | ✅ $0.058 30s | ✅ $0.111 46s |
| ArXiv--10 | ✅ $0.072 17s | ✅ $0.019 12s | ✅ $0.048 11s |
| ArXiv--19 | ✅ $0.143 56s | ✅ $0.066 33s | ✅ $0.107 51s |
| ArXiv--27 | ✅ $0.060 9s | ✅ $0.014 9s | ✅ $0.085 27s |
| ArXiv--35 | ✅ $0.110 24s | ✅ $0.053 22s | ✅ $0.107 35s |
| ArXiv--6 | ✅ $0.304 58s | ✅ $0.025 13s | ✅ $0.327 119s |
| BBC News--1 | ✅ $0.094 79s | ✅ $0.090 50s | ✅ $0.474 159s |
| BBC News--17 | ❌ $0.000 0s | ✅ $0.069 25s | ✅ $0.224 78s |
| BBC News--31 | ✅ $0.066 40s | ✅ $0.026 13s | ✅ $0.058 18s |
| BBC News--32 | ✅ $0.048 42s | ✅ $0.061 55s | ✅ $0.087 47s |
| BBC News--34 | ✅ $0.072 60s | ✅ $0.034 20s | ✅ $0.254 99s |
| Cambridge Dictionary--11 | ✅ $0.052 62s | ✅ $0.012 25s | ❌ $0.085 45s |
| Cambridge Dictionary--30 | ❌ $0.040 40s | ✅ $0.096 39s | ❌ $0.112 56s |
| Cambridge Dictionary--4 | ❌ $0.041 46s | ✅ $0.022 20s | ❌ $0.085 40s |
| Cambridge Dictionary--41 | ❌ $0.049 91s | ❌ $0.098 88s | ❌ $0.123 84s |
| Cambridge Dictionary--6 | ❌ $0.041 43s | ❌ $0.075 50s | ❌ $0.084 41s |
| Coursera--0 | ✅ $0.050 23s | ✅ $0.023 17s | ✅ $0.047 18s |
| Coursera--27 | ✅ $0.085 35s | ✅ $0.077 57s | ✅ $0.159 81s |
| Coursera--37 | ✅ $0.111 32s | ✅ $0.089 66s | ✅ $0.113 48s |
| Coursera--40 | ✅ $0.081 51s | ✅ $0.058 43s | ✅ $0.176 84s |
| Coursera--5 | ✅ $0.070 31s | ✅ $0.035 35s | ✅ $0.085 37s |
| ESPN--0 | ✅ $0.066 20s | ✅ $0.045 27s | ✅ $0.067 23s |
| ESPN--12 | ❌ $0.038 15s | ✅ $0.028 25s | ✅ $0.085 32s |
| ESPN--28 | ✅ $0.068 27s | ✅ $0.014 14s | ❌ $0.034 9s |
| ESPN--42 | ✅ $0.061 21s | ✅ $0.027 18s | ✅ $0.067 24s |
| ESPN--7 | ✅ $0.114 36s | ✅ $0.055 29s | ✅ $0.117 50s |
| GitHub--1 | ✅ $0.036 15s | ✅ $0.025 17s | ✅ $0.056 20s |
| GitHub--10 | ✅ $0.159 46s | ✅ $0.064 26s | ✅ $0.146 53s |
| GitHub--15 | ✅ $0.035 12s | ✅ $0.032 22s | ✅ $0.050 13s |
| GitHub--33 | ✅ $0.029 14s | ✅ $0.058 22s | ✅ $0.192 73s |
| GitHub--36 | ✅ $0.039 13s | ✅ $0.031 16s | ✅ $0.061 18s |
| Google Flights--40 | ✅ $0.086 31s | ✅ $0.074 40s | ✅ $0.110 45s |
| Google Map--0 | ✅ $0.072 32s | ✅ $0.047 35s | ✅ $0.163 70s |
| Google Map--21 | ✅ $0.039 29s | ✅ $0.023 16s | ✅ $0.058 22s |
| Google Map--29 | ✅ $0.023 12s | ✅ $0.019 16s | ✅ $0.049 23s |
| Google Map--32 | ❌ $0.000 0s | ✅ $0.078 35s | ✅ $0.201 79s |
| Google Map--40 | ❌ $0.080 37s | ✅ $0.370 349s | ✅ $0.364 157s |
| Google Search--0 | ✅ $0.043 12s | ✅ $0.015 11s | ✅ $0.066 17s |
| Google Search--14 | ❌ $0.566 137s | ✅ $0.598 209s | ❌ $0.534 184s |
| Google Search--34 | ✅ $0.033 19s | ✅ $0.017 12s | ✅ $0.045 10s |
| Google Search--35 | ✅ $0.050 24s | ✅ $0.084 30s | ✅ $0.071 25s |
| Google Search--41 | ❌ $0.029 14s | ❌ $0.065 30s | ✅ $0.073 25s |
| Huggingface--1 | ❌ $0.063 20s | ❌ $0.087 50s | ❌ $0.078 39s |
| Huggingface--14 | ✅ $0.109 20s | ✅ $0.075 12s | ✅ $0.057 16s |
| Huggingface--28 | ✅ $0.077 24s | ✅ $0.076 29s | ✅ $0.061 20s |
| Huggingface--31 | ✅ $0.066 22s | ✅ $0.041 16s | ✅ $0.115 44s |
| Huggingface--37 | ✅ $0.052 25s | ✅ $0.029 16s | ✅ $0.060 19s |
| Wolfram Alpha--20 | ✅ $0.034 13s | ✅ $0.019 19s | ✅ $0.045 14s |
| Wolfram Alpha--27 | ❌ $0.051 18s | ✅ $0.028 38s | ✅ $0.080 40s |
| Wolfram Alpha--36 | ✅ $0.055 22s | ✅ $0.022 19s | ✅ $0.058 22s |
| Wolfram Alpha--4 | ❌ $0.191 88s | ✅ $0.027 27s | ✅ $0.090 39s |
| Wolfram Alpha--7 | ✅ $0.133 46s | ✅ $0.055 50s | ✅ $0.110 50s |
