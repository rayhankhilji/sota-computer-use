Tasks compared: 158 (finished by every run)

| Run | Passed | Success | 95% CI | $/task | Median time | Mean turns |
|---|---|---|---|---|---|---|
| wav-hard | 117/158 | **74.1%** | 66.7%–80.3% | $0.085 | 24s | 5.8 |
| wav-hard-v2 | 122/158 | **77.2%** | 70.1%–83.1% | $0.115 | 28s | 7.6 |

By site:

| site | n | wav-hard | wav-hard-v2 |
|---|---|---|---|
| reddit | 42 | 85.7% | 88.1% |
| reddit+shopping | 5 | 40.0% | 20.0% |
| shopping | 56 | 71.4% | 82.1% |
| shopping_admin | 55 | 70.9% | 69.1% |

By task type:

| task type | n | wav-hard | wav-hard-v2 |
|---|---|---|---|
| MUTATE | 88 | 73.9% | 71.6% |
| NAVIGATE | 16 | 75.0% | 81.3% |
| RETRIEVE | 54 | 74.1% | 85.2% |

Paired: only wav-hard passed 6, only wav-hard-v2 passed 11; exact McNemar p = 0.332
