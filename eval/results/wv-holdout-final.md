# WebVoyager results: `wv-holdout-final`

All agents: model `claude-opus-5-5`, effort `medium`, max 30 model calls, 8-minute deadline per task, same headless Chromium, user agent and network, run concurrently on the same tasks. Judge: WebVoyager's official auto-eval prompt (last 3 screenshots + final answer) with `claude-opus-5-5` instead of GPT-4V; identical for every agent.

Tasks: 60 (explicit task list), from 467 eligible of 643.

| Agent | Success | 95% CI | Mean $/task | $/success | Median time | Mean time | Model calls | Actions | Input tok/task | Output tok/task |
|---|---|---|---|---|---|---|---|---|---|---|
| **scu** | 49/60 (81.7%) | 70.1%–89.4% | $0.106 | $0.129 | 27s | 54s | 5.7 | 2.8 | 65,305 | 1,592 |
| **browser-use** | 54/60 (90.0%) | 79.9%–95.3% | $0.053 | $0.059 | 31s | 37s | 5.3 | 4.5 | 31,654 | 1,266 |
| **browser-use-nostart** | 54/60 (90.0%) | 79.9%–95.3% | $0.052 | $0.058 | 23s | 29s | 4.7 | 3.9 | 30,385 | 1,233 |
| **claude-computer-use** | 50/60 (83.3%) | 72.0%–90.7% | $0.106 | $0.127 | 33s | 44s | 6.0 | 14.8 | 78,166 | 1,072 |

### How agents got their answers

| Agent | Left the task's site | Used raw HTTP from code | Runs with <3 judge screenshots |
|---|---|---|---|
| scu | 10.0% | 1.7% | 0 |
| browser-use | 13.3% | 21.7% | 3 |
| browser-use-nostart | 10.0% | 16.7% | 6 |
| claude-computer-use | 10.0% | 0.0% | 0 |

### Excluding 12 tasks where any agent reported a bot wall

| Agent | Success | 95% CI |
|---|---|---|
| scu | 43/48 (89.6%) | 77.8%–95.5% |
| browser-use | 42/48 (87.5%) | 75.3%–94.1% |
| browser-use-nostart | 43/48 (89.6%) | 77.8%–95.5% |
| claude-computer-use | 45/48 (93.8%) | 83.2%–97.9% |

Walled tasks: Allrecipes--17, Allrecipes--18, Allrecipes--4, Allrecipes--44, Cambridge Dictionary--12, Cambridge Dictionary--13, Cambridge Dictionary--15, Cambridge Dictionary--21, Cambridge Dictionary--31, Google Search--2, Google Search--29, Google Search--32

## Head to head (paired, same tasks)

| scu vs | scu passed, other failed | other passed, scu failed | McNemar p | Both passed | Other is N× slower (geo-mean) | Other costs N× more (geo-mean) |
|---|---|---|---|---|---|---|
| browser-use | 3 | 8 | 0.227 | 46 | 1.07× | 0.50× |
| browser-use-nostart | 3 | 8 | 0.227 | 46 | 0.86× | 0.50× |
| claude-computer-use | 1 | 2 | 1.000 | 48 | 1.28× | 1.11× |

## By site

| Site | scu | browser-use | browser-use-nostart | claude-computer-use |
|---|---|---|---|---|
| Allrecipes | 4/5 | 5/5 | 4/5 | 3/5 |
| Apple | 5/5 | 5/5 | 4/5 | 5/5 |
| ArXiv | 5/5 | 5/5 | 5/5 | 5/5 |
| BBC News | 5/5 | 4/5 | 5/5 | 5/5 |
| Cambridge Dictionary | 0/5 | 5/5 | 5/5 | 0/5 |
| Coursera | 5/5 | 5/5 | 5/5 | 5/5 |
| ESPN | 4/5 | 5/5 | 4/5 | 4/5 |
| GitHub | 4/5 | 4/5 | 4/5 | 4/5 |
| Google Map | 3/5 | 3/5 | 4/5 | 4/5 |
| Google Search | 4/5 | 4/5 | 5/5 | 5/5 |
| Huggingface | 5/5 | 5/5 | 5/5 | 5/5 |
| Wolfram Alpha | 5/5 | 4/5 | 4/5 | 5/5 |

Total agent spend: $19.048; judge spend: $8.283.

## Per task

| Task | scu | browser-use | browser-use-nostart | claude-computer-use |
|---|---|---|---|---|
| Allrecipes--10 | ✅ $0.058 132s | ✅ $0.030 33s | ✅ $0.066 71s | ✅ $0.123 121s |
| Allrecipes--17 | ❌ $0.153 160s | ✅ $0.076 43s | ✅ $0.070 34s | ❌ $0.060 29s |
| Allrecipes--18 | ✅ $0.077 67s | ✅ $0.071 47s | ❌ $0.063 50s | ✅ $0.280 78s |
| Allrecipes--4 | ✅ $0.038 78s | ✅ $0.030 30s | ✅ $0.059 21s | ✅ $0.118 69s |
| Allrecipes--44 | ✅ $0.070 42s | ✅ $0.100 62s | ✅ $0.079 42s | ❌ $0.049 15s |
| Apple--10 | ✅ $0.129 50s | ✅ $0.106 43s | ✅ $0.099 36s | ✅ $0.103 35s |
| Apple--24 | ✅ $0.063 12s | ✅ $0.027 18s | ❌ $0.019 11s | ✅ $0.070 24s |
| Apple--30 | ✅ $0.071 22s | ✅ $0.051 23s | ✅ $0.041 18s | ✅ $0.122 43s |
| Apple--40 | ✅ $0.045 11s | ✅ $0.013 11s | ✅ $0.013 9s | ✅ $0.107 34s |
| Apple--6 | ✅ $0.096 28s | ✅ $0.026 20s | ✅ $0.047 15s | ✅ $0.074 27s |
| ArXiv--1 | ✅ $0.134 32s | ✅ $0.111 35s | ✅ $0.080 27s | ✅ $0.165 50s |
| ArXiv--22 | ✅ $0.092 20s | ✅ $0.030 16s | ✅ $0.030 16s | ✅ $0.078 28s |
| ArXiv--25 | ✅ $0.165 55s | ✅ $0.061 38s | ✅ $0.090 38s | ✅ $0.158 67s |
| ArXiv--33 | ✅ $0.120 19s | ✅ $0.047 23s | ✅ $0.036 16s | ✅ $0.067 20s |
| ArXiv--39 | ✅ $0.136 15s | ✅ $0.021 14s | ✅ $0.021 16s | ✅ $0.068 21s |
| BBC News--0 | ✅ $0.061 27s | ✅ $0.034 23s | ✅ $0.031 20s | ✅ $0.134 45s |
| BBC News--12 | ✅ $0.056 21s | ✅ $0.067 33s | ✅ $0.053 17s | ✅ $0.099 43s |
| BBC News--15 | ✅ $0.046 25s | ✅ $0.037 32s | ✅ $0.048 32s | ✅ $0.083 32s |
| BBC News--25 | ✅ $0.142 59s | ❌ $0.065 37s | ✅ $0.071 29s | ✅ $0.125 54s |
| BBC News--3 | ✅ $0.072 22s | ✅ $0.039 16s | ✅ $0.036 14s | ✅ $0.075 22s |
| Cambridge Dictionary--12 | ❌ $0.044 219s | ✅ $0.059 42s | ✅ $0.019 14s | ❌ $0.082 35s |
| Cambridge Dictionary--13 | ❌ $0.044 253s | ✅ $0.062 62s | ✅ $0.024 24s | ❌ $0.096 49s |
| Cambridge Dictionary--15 | ❌ $0.045 222s | ✅ $0.073 66s | ✅ $0.015 11s | ❌ $0.083 37s |
| Cambridge Dictionary--21 | ❌ $0.044 212s | ✅ $0.040 74s | ✅ $0.014 11s | ❌ $0.072 27s |
| Cambridge Dictionary--31 | ❌ $0.045 227s | ✅ $0.127 85s | ✅ $0.136 51s | ❌ $0.099 45s |
| Coursera--18 | ✅ $0.067 27s | ✅ $0.027 41s | ✅ $0.036 28s | ✅ $0.085 36s |
| Coursera--2 | ✅ $0.099 27s | ✅ $0.042 49s | ✅ $0.040 35s | ✅ $0.138 62s |
| Coursera--23 | ✅ $0.090 32s | ✅ $0.035 38s | ✅ $0.044 34s | ✅ $0.069 31s |
| Coursera--32 | ✅ $0.072 26s | ✅ $0.098 126s | ✅ $0.076 50s | ✅ $0.087 37s |
| Coursera--41 | ✅ $0.053 19s | ✅ $0.027 32s | ✅ $0.041 23s | ✅ $0.099 45s |
| ESPN--22 | ✅ $0.094 27s | ✅ $0.037 21s | ✅ $0.038 18s | ✅ $0.065 19s |
| ESPN--36 | ✅ $0.298 65s | ✅ $0.101 56s | ✅ $0.065 34s | ✅ $0.196 109s |
| ESPN--37 | ✅ $0.126 28s | ✅ $0.026 29s | ✅ $0.028 18s | ✅ $0.062 21s |
| ESPN--40 | ❌ $0.629 121s | ✅ $0.124 75s | ❌ $0.245 110s | ❌ $0.516 235s |
| ESPN--8 | ✅ $0.104 22s | ✅ $0.034 22s | ✅ $0.035 18s | ✅ $0.050 14s |
| GitHub--21 | ✅ $0.115 31s | ✅ $0.160 81s | ✅ $0.190 84s | ✅ $0.190 113s |
| GitHub--25 | ✅ $0.070 24s | ✅ $0.035 27s | ✅ $0.038 23s | ✅ $0.090 33s |
| GitHub--27 | ✅ $0.037 12s | ✅ $0.019 16s | ✅ $0.023 16s | ✅ $0.049 14s |
| GitHub--30 | ✅ $0.138 46s | ✅ $0.059 59s | ✅ $0.075 42s | ✅ $0.091 38s |
| GitHub--40 | ❌ $0.046 30s | ❌ $0.050 44s | ❌ $0.064 51s | ❌ $0.059 21s |
| Google Map--17 | ✅ $0.141 39s | ✅ $0.110 45s | ✅ $0.109 54s | ✅ $0.169 72s |
| Google Map--23 | ✅ $0.044 17s | ✅ $0.024 21s | ✅ $0.026 19s | ✅ $0.045 10s |
| Google Map--3 | ❌ $0.103 40s | ✅ $0.099 60s | ✅ $0.104 65s | ✅ $0.116 71s |
| Google Map--33 | ❌ $0.065 27s | ❌ $0.100 63s | ❌ $0.055 35s | ❌ $0.073 30s |
| Google Map--9 | ✅ $0.410 133s | ❌ $0.049 32s | ✅ $0.044 32s | ✅ $0.074 34s |
| Google Search--2 | ✅ $0.036 16s | ✅ $0.024 17s | ✅ $0.024 18s | ✅ $0.085 32s |
| Google Search--29 | ✅ $0.082 21s | ✅ $0.023 14s | ✅ $0.017 12s | ✅ $0.085 25s |
| Google Search--32 | ✅ $0.048 12s | ✅ $0.019 15s | ✅ $0.016 9s | ✅ $0.046 70s |
| Google Search--4 | ❌ $0.074 32s | ❌ $0.035 23s | ✅ $0.038 25s | ✅ $0.109 44s |
| Google Search--8 | ✅ $0.066 21s | ✅ $0.076 91s | ✅ $0.033 38s | ✅ $0.074 31s |
| Huggingface--11 | ✅ $0.091 23s | ✅ $0.085 30s | ✅ $0.060 23s | ✅ $0.095 33s |
| Huggingface--13 | ✅ $0.597 151s | ✅ $0.033 23s | ✅ $0.029 28s | ✅ $0.172 65s |
| Huggingface--18 | ✅ $0.174 48s | ✅ $0.050 25s | ✅ $0.054 18s | ✅ $0.345 122s |
| Huggingface--29 | ✅ $0.061 17s | ✅ $0.079 25s | ✅ $0.096 26s | ✅ $0.080 22s |
| Huggingface--42 | ✅ $0.033 13s | ✅ $0.016 9s | ✅ $0.017 8s | ✅ $0.055 16s |
| Wolfram Alpha--19 | ✅ $0.058 18s | ✅ $0.021 20s | ✅ $0.028 32s | ✅ $0.061 20s |
| Wolfram Alpha--24 | ✅ $0.037 15s | ✅ $0.020 20s | ✅ $0.032 21s | ✅ $0.059 20s |
| Wolfram Alpha--28 | ✅ $0.051 18s | ❌ $0.023 13s | ❌ $0.013 9s | ✅ $0.059 21s |
| Wolfram Alpha--41 | ✅ $0.037 11s | ✅ $0.018 19s | ✅ $0.019 16s | ✅ $0.045 15s |
| Wolfram Alpha--8 | ✅ $0.055 19s | ✅ $0.026 30s | ✅ $0.026 28s | ✅ $0.070 22s |
