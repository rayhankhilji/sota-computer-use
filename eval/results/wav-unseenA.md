Tasks compared: 60 (finished by every run)

| Run | Passed | Success | 95% CI | $/task | Median time | Mean turns |
|---|---|---|---|---|---|---|
| wav-unseen-v1 | 45/60 | **75.0%** | 62.8%–84.2% | $0.064 | 18s | 4.2 |
| wav-unseen-v2 | 47/60 | **78.3%** | 66.4%–86.9% | $0.091 | 24s | 6.2 |

By site:

| site | n | wav-unseen-v1 | wav-unseen-v2 |
|---|---|---|---|
| reddit | 16 | 81.3% | 81.3% |
| shopping | 25 | 64.0% | 72.0% |
| shopping_admin | 19 | 84.2% | 84.2% |

By task type:

| task type | n | wav-unseen-v1 | wav-unseen-v2 |
|---|---|---|---|
| MUTATE | 27 | 70.4% | 70.4% |
| NAVIGATE | 8 | 62.5% | 75.0% |
| RETRIEVE | 25 | 84.0% | 88.0% |

Paired: only wav-unseen-v1 passed 1, only wav-unseen-v2 passed 3; exact McNemar p = 0.625
