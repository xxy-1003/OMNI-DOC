# Cost estimate from measured live usage (T12.8)

Status: DRAFT FOR YOUR APPROVAL. The spending limit is a release gate (NR15.12). Nothing in this document is approved. Public access stays off until you approve it.

How this was made: counts only, read from the usage records and ledgers under `.sandbox/live/`. No Gemini call, no browsing, no `.env*` file, no key, no port 3001, nothing under `server/data`. The only code file read was `server/src/gateway/gatewayLimits.ts` (for today's limit values). Prices and their source come from `live-gemini-test-plan.md` §4.1 (read there on 2026-11-26, not re-checked).

Model: the single model configured on the server (named in the plan; not repeated here). Thinking tokens recorded: 0 in every call.

## 1. Headline numbers

| Item | Value |
|---|---|
| Cumulative live use, all stages | **61 calls**, 459,820 input + 87,634 output (thinking 0) = **547,454 tokens**, **0.3570 USD** at the official prices |
| Remaining against the plan's run caps (90 calls, 1,000,000 tokens, 1.50 USD) | 29 calls, 452,546 tokens, 1.1430 USD |
| Mean call | 7,934 input + 1,431 output = 9,365 tokens, 0.00596 USD |
| Typical user day (5 AI requests, 20 percent retried) | **0.0273 USD**, about 53,800 tokens |
| Proposed `AI_DAILY_BUDGET_USD` | **2.00 USD** (about 73 typical user days, about 58 heavy) |
| Real bill if the key is on the free tier | 0 (D2). The figures are the paid-tier equivalent. |

## 2. Pricing source

| Item | Value | Source | Date read |
|---|---|---|---|
| Input | 0.30 USD per million tokens (text) | [Gemini API pricing](https://aistudio.google.com/docs/pricing), as recorded in `live-gemini-test-plan.md` §4.1 | 2026-11-26 |
| Output, including thinking | 2.50 USD per million tokens | same | 2026-11-26 |
| Free tier | free of charge for this model; content may be used to improve Google products (paid tier: no) | same | 2026-11-26 |

Formula: `cost = input x 0.30e-6 + (visible output + thinking) x 2.50e-6`. The gateway constants now hold 0.3 and 2.5 (`gatewayLimits.ts`, comment "checked 2026-11-26"), so D1 is applied.

## 3. Cumulative live usage (all stages)

| Stage (run id) | Calls | Input | Output (thinking 0) | Total tokens | Cost USD |
|---|---|---|---|---|---|
| T5.11 preflight (20261126-134821-1e670) | 1 | 13 | 5 | 18 | 0.0000164 |
| T5.12 (20261126-151027-5148f, incl. resumes) | 25 (23 with usage, 2 upstream errors without usage) | 182,619 | 29,897 | 212,516 | 0.129528 |
| T5.13 browser (3 segments, ledger counts) | 6 | 47,218 | 13,240 | 60,458 | 0.047265 |
| T11.3 full repeat (20261127-055922-c39d1) | 21 | 166,273 | 22,343 | 188,616 | 0.105739 |
| T11.3 mind map fix (20261127-061240-b501c) | 3 | 23,906 | 7,971 | 31,877 | 0.027099 |
| T11.3 regression (20261127-061817-e7f2f) | 5 | 39,791 | 14,178 | 53,969 | 0.047382 |
| **Total** | **61** | **459,820** | **87,634** | **547,454** | **0.357031** |

Checks:
- The regression run's own console record (`.sandbox/reg-live.txt`) ends at 61 calls and 547,454 tokens, and its prior-use line plus its own 0.047382 gives 0.357030 USD. These agree with the sums above.
- Your expected figure of about 64 calls is not supported by the records. The count is 61. The T5.13 split is 3 + 2 + 1 calls (segments 1, 2, 3).
- 59 of the 61 calls reported usage. The two without usage are the T5.12 upstream errors (one overloaded 5xx, one unexpected response). They count as calls and add no tokens or cost.
- Dry runs (seven directories under `.sandbox/live/` with no usage records) made no calls.
- "Remaining" is measured against the run caps in the plan (§5.2). The stage approvals you gave in conversation are not recorded in the files I read, so confirm them against your own record.

## 4. Measured tokens per request type

Pooled over the four harness runs that have per-call records (T5.12, T11.3 full, fix, regression; 52 calls with usage) plus the preflight. Retries are the second validation attempt (attempt 2) of a case. Median of an even count is the mean of the two middle values. Thinking is 0 everywhere, so output is visible output only.

| Request type | n | Input min / median / max | Output min / median / max | Total min / median / max | Cost USD min / median / mean / max |
|---|---|---|---|---|---|
| Preflight | 1 | 13 | 5 | 18 | 0.0000164 |
| Extract Grid | 14 | 7,477 / 7,846.5 / 8,175 | 71 / 516 / 950 | 7,677 / 8,398.5 / 8,938 | 0.0025 / 0.0035 / 0.0036 / 0.0048 |
| Extract Mind Map | 22 | 7,538 / 7,942 / 8,242 | 854 / 2,787.5 / 4,159 | 8,392 / 10,820 / 12,399 | 0.0044 / 0.0094 / 0.0089 / 0.0129 |
| Extract Flowchart | 10 | 7,511 / 7,751 / 8,022 | 65 / 71.5 / 2,855 | 7,577 / 8,092 / 10,495 | 0.0024 / 0.0026 / 0.0039 / 0.0094 |
| Chat edit (thin sample) | 2 | 7,705 | 108 / 115.5 / 123 | 7,813 / 7,820.5 / 7,828 | 0.0026 |
| Chat convert (thin sample) | 2 | 8,475 | 1,330 / 1,331 / 1,332 | 9,805 / 9,806 / 9,807 | 0.0059 |
| Chat update (thin sample) | 2 | 9,405 / 9,565 / 9,725 | 122 / 123 / 124 | 9,529 / 9,688 / 9,847 | 0.0031 / 0.0032 / 0.0032 / 0.0032 |
| Retry (attempt 2, any type) | 11 | 7,812 / 8,123 / 8,242 | 429 / 2,714 / 4,159 | 8,358 / 10,837 / 12,399 | 0.0035 / 0.0092 / 0.0079 / 0.0129 |
| All calls with usage | 52 | 7,477 / 7,881.5 / 9,725 | 65 / 950 / 4,159 | 7,577 / 9,150 / 12,399 | 0.0024 / 0.0048 / 0.0060 / 0.0129 |

Notes:
- Thin samples. Chat edit, convert and update are one case each. The same case ran in two full runs (T5.12 and the T11.3 repeat), so there are 2 recorded calls per type, both on identical or near-identical input. Treat their costs as single observations, not distributions.
- Mind Map has the largest output (median 2,788) and the highest cost. Before the flat-map prompt fix (14 calls) the median output was 2,788 and the mean cost 0.0087 USD. After it (8 calls) the median output was 2,865 and the mean cost 0.0093 USD. The fix did not change the cost class.
- Flowchart outputs of about 65 to 72 tokens occur in 6 of 10 calls (the other four are 673, 674, 1,722 and 2,855), which is a near-empty result. The content was not read for this document, so I do not state which documents they were.
- T5.13 browser calls have only ledger totals, not per-call records, so they are not in the table. Per request: mind map, 1 call, 11,118 tokens; Grid, 2 calls, 17,766 tokens, answered HTTP 502 after two validation failures; mind map (segment 2), 2 calls, 21,124 tokens, answered 200 after one retry; Flowchart (segment 3), 1 call, 7,670 input + 2,780 output = 10,450 tokens, 0.009251 USD.
- The highest output in 52 calls is 4,159 tokens (a Mind Map retry). That is 51 percent of the 8,192 cap in the plan. No stop condition fired in any of the four runs (`stopped: null`).

## 5. Rates

| Measure | T5.12 | T11.3 full | Fix (Mind Map) | Regression (Mind Map) |
|---|---|---|---|---|
| Cases | 18 | 18 | 2 | 3 |
| Accepted on the first attempt | 13 of 18 (extractions 10 of 15 = 67 percent, chat 3 of 3) | 15 of 18 (extractions 12 of 15 = 80 percent, chat 3 of 3) | 1 of 2 | 1 of 3 |
| Accepted in the end | 17 of 18 | 17 of 18 | 2 of 2 | 3 of 3 |
| Failed after the retry | 1 (Grid, first fixture) | 1 (Mind Map, notes document) | 0 | 0 |
| Retry calls | 5 | 3 | 1 | 2 |
| Upstream errors without usage | 2 | 0 | 0 | 0 |
| Accepted cases with a warning | 5 of 17 (8 warnings) | 4 of 17 (12 warnings) | 1 of 2 (2 warnings) | 0 of 3 |

Totals:
- Retry rate: 11 retry calls for 41 case requests = 26.8 percent. Retry calls are 11 of 52 calls with usage (21.2 percent). The plan assumed 20 percent.
- First-attempt acceptance for the 30 extraction requests in the two full runs: 22 of 30 (73 percent), within the 67 to 80 percent spread of the two runs.
- Failure after the retry (validation): 2 of 41 harness case requests (4.9 percent), plus 1 of 4 browser requests (the Grid 502). Together 3 of 45 (6.7 percent).
- Warning rate: 10 of 39 accepted harness cases carried at least one warning (25.6 percent), 22 warnings in total.
- Truncation: none recorded.
- Provider errors: 2 of 61 calls (3.3 percent), both in T5.12, both without usage.
- Thinking tokens: 0 in 52 of 52 calls with usage.

## 6. Prompt size

| Measure | Value |
|---|---|
| Static part of every prompt (empty document), dry-run record | 23,771 characters (5,943 tokens by chars / 4) |
| Prompts sent, range | 26,308 to 32,874 characters (extraction 26,308 to 29,181 including retries, chat edit 27,133, convert 29,928, update 32,089 to 32,874) |
| Measured characters per token | 3.38 to 3.57, median 3.52 |
| Measured input vs the gateway estimate (chars / 4) | 1.12 to 1.18 times higher, median 1.135 |

At the measured 3.52 characters per token the static part is about 6,750 tokens (23,771 / 3.52), or about 86 percent of the median input of 7,882 tokens. The plan assumed 5,500 tokens (77 percent).

## 7. Comparison with the gateway ledger

- Every harness run ends with a ledger check. For the fix run the record says MATCH on all eight lines: ledger requests, input, output and spend equal the reported usage and the recomputation (3 requests, 23,906 / 7,971 tokens, 0.0270993 USD).
- The T5.12 ledger (two daily files, 11-26 and 11-27) sums to 23 requests, 182,619 input, 29,897 output, 0.1295282 USD. That equals the usage record, except that the ledger holds 23 requests and the usage record counts 25 calls. The 2 extra calls are the upstream errors with no usage.
- The T5.13 ledgers equal the cost recomputed from their token counts at 0.30 / 2.50 within 0.000001 USD in all three segments (check L1 passed).
- With the old constants (0.1 / 0.4) the ledger would have recorded 0.0810 USD for the 459,820 + 87,634 tokens, against the real 0.3570 USD (4.4 times lower). D1 closes this gap.
- The gateway's token estimate before a call (chars / 4) is 12 to 18 percent below the real input. The ledger is corrected from reported usage after the call, so spend is right. Only the pre-call reserve is a little low.

## 8. Plan against measurement

| Item | Plan (§3 to §4) | Measured |
|---|---|---|
| Calls up to T11.3 | 54 expected, 86 maximum | 61 (preflight, T5.12, T5.13, T11.3 repeat, fix, regression) |
| Cost | 0.34 USD expected, 1.02 USD high | 0.357 USD |
| Input per call | 6,460 to 7,810 tokens | 7,477 to 9,725 (median 7,882) |
| Output per call | 1,800 expected (300 thinking), 4,000 high | mean 1,431, median 950, max 4,159, thinking 0 |
| Retry rate | 20 percent | 21 percent of calls, 27 percent of case requests |

## 9. Cost per typical user day

Proposed day (plan §9): 5 AI requests = 2 extractions, 2 chat edits, 1 update, with 20 percent of requests retried (1 retry per day). Extraction cost is the mean of the Grid, Mind Map and Flowchart means (0.00549 USD, 9,088 tokens). The retry call is the measured mean retry call (0.00795 USD, 10,276 tokens).

| Part | Cost USD | Tokens |
|---|---|---|
| 2 extractions | 0.01099 | 18,176 |
| 2 chat edits (thin sample) | 0.00520 | 15,641 |
| 1 update (thin sample) | 0.00318 | 9,688 |
| 1 retry (20 percent of 5 requests) | 0.00795 | 10,276 |
| **Typical user day** | **0.0273** | **about 53,800** |
| Heavy user day (both extractions are Mind Maps) | 0.0342 | about 56,700 |

Chat convert is not in the typical day. One convert costs 0.0059 USD (a thin sample), about the price of an extraction. The estimate rests on thin samples for 3 of the 5 requests, so read it as 0.027 plus or minus about 30 percent.

## 10. What a daily budget buys

Users per day = budget / cost per user day (design §16.8).

| Daily budget USD | Typical users (0.0273) | Heavy users (0.0342) |
|---|---|---|
| 0.50 | 18 | 15 |
| 1.00 | 36 | 29 |
| 2.00 | 73 | 58 |
| 5.00 | 183 | 146 |
| 10.00 | 366 | 293 |
| 25.00 | 915 | 731 |

## 11. Proposed values (for your decision)

Today's hosted values are from `HOSTED_LIMITS` in `gatewayLimits.ts`.

| Setting | Today (hosted) | Proposed | Basis |
|---|---|---|---|
| `AI_DAILY_BUDGET_USD` | no default (explicit value required) | **2.00** | About 73 typical or 58 heavy users a day. Pressure becomes "conserving" at 80 percent (1.60 USD). Raise it once real use is known. |
| `ownerDailyTokens` | 600,000 | **150,000** | 2.8 typical user days (53,800) or 16 average calls. At the cap one owner costs about 0.095 USD, 4.8 percent of the budget, so 21 owners at their cap would use it up. Today's 600,000 would let one owner use about 0.38 USD, 19 percent. |
| `ownerBurstTokens` (60 s) | 60,000 | **45,000** | One call reserves about 13,000 (prompt / 4 plus 5,000 output). A retried request reserves about 26,000 and then settles at about 21,000 real tokens, so 45,000 leaves room for a second request. Keeping 60,000 is also acceptable. |
| `ipBurstTokens` (60 s) | 240,000 | **135,000** | 3 owner bursts, for a small shared address (home, class). |
| `globalRequestsPerMinute` | 60 | **30** | Calls take about 5 to 6 seconds (4.8 to 6.4 s in the fix run) and `maxConcurrent` is 4, so about 40 a minute is the physical ceiling. 30 a minute at the mean cost is about 0.18 USD a minute, and the daily budget stops that within about 11 minutes. |
| `promptCapChars` | 60,000 | **keep 60,000** (decision for you) | Largest measured prompt is 32,874 characters (23,771 static plus about 9,100 of document and message). 60,000 admits about 36,000 characters of document and costs at most about 0.016 USD a call at the cap. Under "conserving" the cap halves to 30,000: it still admits every measured extraction (26,308 to 29,181), edit (27,133) and convert (29,928) prompt, but not the 32,874 update prompt. Raise to 66,000 if update must work while conserving. |
| `estimatedOutputTokens` | 4,096 | **5,000** | The measured maximum, 4,159 (a Mind Map retry), is above 4,096. Median Mind Map output is 2,788 and median over all calls 950. The reserve is corrected after the call, so this only keeps admission honest. |
| `charsPerToken` (optional) | 4 | **3.5** | Measured median 3.52 characters per token. Not in your list; included because the pre-call estimate is 12 to 18 percent low. |
| Output cap sent to Google (`GEMINI_MAX_OUTPUT_TOKENS`) | not set in code | keep 8,192 | The cap used in the live runs. The highest output measured is about half of it. |

## 12. Google-side backstop (T13.13)

| Control | Recommended | Basis |
|---|---|---|
| Billing alert | 30 USD a month | Half of the 60 USD a month that a 2.00 USD daily budget allows (30 days). |
| Spend cap | 60 USD a month, if your plan allows one | 30 days x 2.00 USD. |
| Request quota on the key | 450 a day | The budget buys about 336 calls at the mean cost (2.00 / 0.00596). 450 is 1.3 times that, so the gateway stops first. |
| Token quota on the key | 4,000,000 a day | 336 calls x 9,365 mean tokens = 3.14 million. 4,000,000 is 1.3 times that. |
| Per-minute quota | check in AI Studio | The public pages I read did not list per-model per-minute limits (plan §4.2). |

## 13. Tier and content note (D2)

Your answer to D2 is the free tier. On the free tier the real bill is 0 for this model and Google may use the content to improve its products (plan §4.1). Live runs used only synthetic content (fixtures and authored documents), which is acceptable for testing. It is not acceptable for real user documents. T13.9 settles the tier and terms before public access, and T13.8 words the privacy notice from them. If hosted use moves to the paid tier, the numbers above are the real spend.

## 14. Approval requested

This is a release gate. Public access to the hosted site stays off until you approve. **Nothing below is approved.** All boxes are open.

Proposed spending limit and gateway values:

- [ ] `AI_DAILY_BUDGET_USD` = 2.00 USD a day
- [ ] `ownerDailyTokens` = 150,000
- [ ] `ownerBurstTokens` = 45,000 per 60 s
- [ ] `ipBurstTokens` = 135,000 per 60 s
- [ ] `globalRequestsPerMinute` = 30
- [ ] `promptCapChars` = 60,000 (unchanged) or 66,000
- [ ] `estimatedOutputTokens` = 5,000
- [ ] `charsPerToken` = 3.5 (optional)
- [ ] Google-side: billing alert 30 USD a month, spend cap 60 USD a month if available, quota 450 requests and 4,000,000 tokens a day

Facts that support the request:
- Measured cost of a typical user day: 0.0273 USD (heavy 0.0342). A 2.00 USD budget serves about 73 typical users a day.
- Cumulative live spend so far: 0.357 USD in 61 calls (paid-tier equivalent), inside the plan's 1.50 USD run cap with 1.143 USD left.
- Thin samples: chat edit, convert and update are one case each. The estimate is accurate to about plus or minus 30 percent, so review the budget after the first week of real use.

One-line reply format: `approve: AI_DAILY_BUDGET_USD <n>; ownerDailyTokens <n>; ownerBurstTokens <n>; ipBurstTokens <n>; globalRequestsPerMinute <n>; promptCapChars <n>; estimatedOutputTokens <n>; Google backstop <done|later>`

## 15. Sources

- Prices, free-tier terms and the model's pricing page: as recorded in `.kiro/specs/multi-view-ai-sync-formatting/live-gemini-test-plan.md` §4.1 and §4.2 ([pricing](https://aistudio.google.com/docs/pricing), [rate limits](https://aistudio.google.com/docs/rate-limits)), read 2026-11-26, content paraphrased there. Not re-read for this document.
- Usage: `usage.json` of runs 20261126-134821-1e670, 20261126-151027-5148f, 20261127-055922-c39d1, 20261127-061240-b501c, 20261127-061817-e7f2f; ledger files and `report.json` of t513-live-20261127053023, t513-live-seg2-20261127, t513-live-seg3; prompt sizes from the dry-run reports in `.sandbox/live/`.
