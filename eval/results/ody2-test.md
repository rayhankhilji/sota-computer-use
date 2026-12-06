| Task | Category | scu (ours) | Items met | Opus 5.5 (BrowserCode, high) | GPT-6 Astra (default effort) | Grok 4.7 (BrowserCode, high) | GPT-5.6 Luna (BrowserCode, high) | Our $ | Our min | Blocked |
|---|---|---|---|---|---|---|---|---|---|---|
| cmub-004 Inventory Santorini stays on Booking.com | Local & travel | **50.0** | 5/10 | 10.0 | 90.0 | 10.0 | 0.0 | $6.20 | 23 |  |
| cmub-009 Find Estonian GovTech startups to back | Research | **25.0** | 2/8 | 50.0 | 50.0 | 50.0 | 25.0 | $4.73 | 20 | yes |
| cmub-010 Match Walmart stores to food-inspection records | Research | **88.9** | 8/9 | 77.8 | 88.9 | 88.9 | 66.7 | $4.35 | 19 |  |
| cmub-012 Find jewelry brands using product-only photos | Directories | **60.0** | 6/10 | 90.0 | 100.0 | 0.0 | 70.0 | $3.02 | 13 |  |
| cmub-023 Map YC Winter 2025 B2B companies | Directories | **54.5** | 6/11 | 72.7 | 72.7 | 72.7 | 54.5 | $4.26 | 15 |  |
| cmub-028 Price a walnut countertop at Home Depot | Shopping | **60.0** | 6/10 | 80.0 | 80.0 | 70.0 | 70.0 | $4.39 | 17 |  |
| cmub-033 Brief a Maryland gas rate case | Finance & law | **20.0** | 2/10 | 80.0 | 90.0 | 60.0 | 20.0 | $3.92 | 17 | yes |
| cmub-037 Test a betting-odds pattern in Turkish football | Media & games | **60.0** | 6/10 | 80.0 | 90.0 | 10.0 | 80.0 | $2.71 | 26 |  |
| cmub-066 Collect Hunter Health plans for an ACT quote | Finance & law | **90.0** | 9/10 | 100.0 | 100.0 | 50.0 | 60.0 | $4.18 | 15 |  |
| cmub-069 Get a Huawei trade-in price | Shopping | **81.8** | 9/11 | 18.2 | 100.0 | 90.9 | 100.0 | $5.19 | 24 |  |
| cmub-071 Choose a used 2022 Toyota RAV4 trim | Shopping | **80.0** | 8/10 | 90.0 | 0.0 | 90.0 | 70.0 | $4.31 | 22 |  |
| cmub-078 Find which discharge destinations are growing | Research | **80.0** | 8/10 | 90.0 | 100.0 | 100.0 | 90.0 | $3.09 | 12 |  |
| cmub-091 Compare rentals at Halletts Point | Property | **88.9** | 8/9 | 44.4 | 100.0 | 66.7 | 55.6 | $3.05 | 12 |  |
| cmub-094 Shortlist used skid steers in Idaho and Utah | Shopping | **54.5** | 6/11 | 72.7 | 90.9 | 90.9 | 63.6 | $4.05 | 17 |  |
| cmub-098 List Bynez perfume podcast coverage | Media & games | **80.0** | 8/10 | 80.0 | 100.0 | 80.0 | 90.0 | $3.55 | 13 |  |

**All tasks** (n = 15)

| | Mean score | Perfect (100) | Median minutes |
|---|---|---|---|
| scu (ours) | **64.9** | 0 | 17.2 |
| Opus 5.5 (BrowserCode, high) | 69.1 | 1 | 29.9 |
| GPT-6 Astra (default effort) | 83.5 | 6 | 30.3 |
| Grok 4.7 (BrowserCode, high) | 62.0 | 1 | 24.0 |
| GPT-5.6 Luna (BrowserCode, high) | 61.0 | 1 | 13.1 |

Paired difference vs Opus 5.5 (BrowserCode, high): -4.1 points (SD 32.0, ~95% CI ±16.2); ours higher on 4, lower on 10, tied on 1.

**Excluding tasks where the primary source blocked us** (n = 13)

| | Mean score | Perfect (100) | Median minutes |
|---|---|---|---|
| scu (ours) | **71.4** | 0 | 17.2 |
| Opus 5.5 (BrowserCode, high) | 69.7 | 1 | 27.8 |
| GPT-6 Astra (default effort) | 85.6 | 6 | 29.9 |
| Grok 4.7 (BrowserCode, high) | 63.1 | 1 | 26.4 |
| GPT-5.6 Luna (BrowserCode, high) | 67.0 | 1 | 13.1 |

Paired difference vs Opus 5.5 (BrowserCode, high): 1.8 points (SD 29.4, ~95% CI ±16.0); ours higher on 4, lower on 8, tied on 1.

Agent cost: $61.01 total, $4.07/task. Judge cost: $15.51.
- cmub-009 blocked: Partial: Startup Estonia / Dealroom funding database (named source) returned HTTP 403; the business register worked.
- cmub-033 blocked: Maryland PSC e-docket (the task's primary source) returned a Cloudflare check on every request; filings could not be opened.
