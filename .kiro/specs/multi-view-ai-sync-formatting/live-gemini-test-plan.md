# Live Gemini test plan (Cycle D, planning only)

Status: PLAN. Nothing in this document has been run. No Gemini call was made, no `.env*` file was opened, no server was started, and no code was changed. Date of the plan and of the pricing lookup: 2026-11-26.

Covers: T5.11, T5.12, T5.13, T11.3, T12.8 (and the no-call task T13.9). Spec sources: `tasks.md` (T5.11 to T5.13, T11.3, T12.8, T13.9), `design.md` §16.5, §16.6, §16.8, §16.11, `requirements.md` NR15.2, NR15.11, NR15.12, NR15.13, NR15.19.

Headline numbers (details in sections 2 to 4):

| Item | Value |
|---|---|
| Total real Gemini calls, planned (no retries) | 44 |
| Total real calls, expected (about 20 percent retried) | 54 |
| Total real calls, hard maximum (every call retried once) | 86 |
| Total token ceiling enforced by the harness | 1,000,000 tokens |
| Expected tokens | about 460,000 |
| Expected cost | about 0.34 USD |
| High cost (all calls retried, long outputs) | about 1.02 USD |
| Proposed spending limit to approve | 1.50 USD for the whole plan |

---

## 1. Goal and what each task verifies

Goal: show with the real model that the product's AI path does what the mock-based suite can only assume. That means real output is accepted by the validators at an acceptable rate, never deletes or rewrites original content, produces useful content, and never leaks the key, the model name or quota numbers. Also measure real token use so T12.8 can set a budget on facts.

| Task | What it verifies | Needs real calls | Depends on |
|---|---|---|---|
| T5.11 (in progress) | Harness and preflight. The key and the model respond. Failure reasons are reported coarsely (missing key, 401/403, model not found, 429, network). No mock fallback, secrets redacted, calls and tokens counted, everything runs through the gateway with a small test budget. | 1 | T12.2, T5.6 |
| T5.12 | Extraction quality for Grid, Mind Map and Flowchart on 5 documents (cybersecurity and AI-in-education fixtures, plus 3 authored realistic documents: procedure with a decision, feature/description specification, informational notes with no process). Rule assertions: additive only, provenance valid and accurate, originals byte-identical, empty flowchart for informational text, labels shorter than their source, real hierarchy, table rows from real term and description items. Plus a written quality review and a comparison with the rule extractors. Also three chat samples (edit, convert, update) so T12.8 has a measurement for every request type. | 18 | T5.5, T5.7, T5.11 |
| T5.13 | Live end to end in a real browser through the sandbox server (port 3101), no mocking: chat extraction request, Proposal card, stored file unchanged until Apply, Apply, Discard, undo. The key, the model name and quota numbers never appear in the page or in its traffic. | 3 | T5.12 |
| T11.3 | The same live checks (T5.12 and T5.13) repeated on the finished product (after all cycles). Catches regressions in prompts, validators and UI. Must fail clearly when the key or configuration is missing and never report mocked results as real. | 22 | T5.12, T5.13 |
| T12.8 | Cost estimate. No new calls. It reads the measured usage records of the runs above, writes cost per request type, per typical user day and proposed daily budgets, with pricing source and date. You approve the spending limit. Release gate. | 0 | T12.2, T5.12 |
| T13.9 | Tier and terms report. Documentation reading only, plus your confirmation of tier and billing in Google AI Studio. | 0 | none |

Scope boundary: the live suite never uses a stored original document. Inputs are `fixtures/sandbox/cybersecurity.json` (3,445 bytes, 10 blocks), `fixtures/sandbox/ai-education.json` (2,599 bytes, 6 blocks) and three new authored documents (written in the harness task, synthetic content only).

---

## 2. Exact request inventory

Definitions. A call is one request that reaches Google through the gateway. A retry is the pipeline's single validation retry (`assistantPipeline.ts`: `for (const attempt of [1, 2])`), billed as a second call through `asProvider(..., "retry")`. So one chat request is at most 2 calls. The gateway never retries on its own, and the harness must not either.

### 2.1 Calls per step

| Step | Task | Calls (primary) | What |
|---|---|---|---|
| Preflight | T5.11 | 1 | Tiny prompt (about 100 tokens in) asking for a one-line JSON answer through the gateway. Checks key, model, route. |
| Extraction runs | T5.12 | 15 | 3 views (Grid, Mind Map, Flowchart) x 5 documents. One chat-extraction request per pair through the real pipeline (`runAssistantPipeline`), intent `extract`. |
| Chat edit sample | T5.12 | 1 | Text view, "add a short summary paragraph" on the cybersecurity fixture. |
| Chat convert sample | T5.12 | 1 | Convert a part of the specification document to the Mind Map (intent `convert`, exercises key-term warnings). |
| Chat update sample | T5.12 | 1 | Explicit `update` intent with `updateBlockIds` of one AI-method block that was applied in the extraction runs (after a source edit). |
| Browser A | T5.13 | 1 | Chat request "extract the key points into a mind map", Proposal card, file unchanged, Apply, then undo. |
| Browser B | T5.13 | 1 | Chat request for the Grid, then Discard. File unchanged. |
| Browser C | T5.13 | 1 | Chat edit in Text, Apply. Used for the leak scan of a normal reply. |
| Repeat run | T11.3 | 22 | Preflight (1) + the 18 calls of T5.12 + the 3 browser calls of T5.13. |
| Cost estimate | T12.8 | 0 | Analysis of logged usage. |
| Tier report | T13.9 | 0 | Documentation reading. |

### 2.2 Totals per task

| Task | Primary | Expected retries (about 20 percent of non-preflight) | Expected total | Hard maximum (all retried once) | Stage call cap to enforce |
|---|---|---|---|---|---|
| T5.11 | 1 | 0 | 1 | 1 | 2 (one rerun after a transient network failure) |
| T5.12 | 18 | 4 | 22 | 36 | 36 |
| T5.13 | 3 | 1 | 4 | 6 | 6 |
| T11.3 | 22 | 5 | 27 | 43 | 43 |
| T12.8 | 0 | 0 | 0 | 0 | 0 |
| T13.9 | 0 | 0 | 0 | 0 | 0 |
| Total | 44 | 10 | 54 | 86 | 87 (sum of stage caps), run cap 90 |

Notes:
- A debug rerun is not in the plan. A rerun of any stage after a failure needs a new approval, with a new call count.
- The retries column is an assumption (section 4). The measured retry rate from T5.12 replaces it for T11.3.
- Rule extractors used for the comparison in T5.12 make no AI calls.

---

## 3. Per-request limits and token ceilings

### 3.1 What the code does today (read from the repo)

- Token estimator: there is no separate estimator module. The gateway uses `Math.ceil(prompt.length / 4)` (`charsPerToken: 4` in `server/src/gateway/gatewayLimits.ts`). All input estimates below use the same rule.
- Reported usage: `usageFromGemini` in `server/src/services/aiProvider.ts` sets input = `promptTokenCount` + `toolUsePromptTokenCount`, and output = `totalTokenCount` minus input (so thinking tokens are included once, as billed). If the total is unusable it uses `candidatesTokenCount` + `thoughtsTokenCount`. If only thinking tokens are known, they become a floor (`outputMinTokens`) and the gateway uses `max(estimate, floor)`. Cached tokens are already inside the prompt count.
- Gateway pre-call reserve: input = prompt chars / 4, output = `estimatedOutputTokens` (8,192 in local limits, 4,096 hosted). The ledger is corrected after the call from reported usage.
- Model: `MODEL = "gemini-3.5-flash-lite"` in `server/src/services/ai.ts`. `GEMINI_MODEL` may override it only if qualified (`modelConfig.ts`).
- Gap 1. The provider sends only `responseMimeType` and `abortSignal`. No `maxOutputTokens` and no thinking setting is sent (`GeminiLike` has no field for them). Today a single call can generate up to the model maximum (64k output tokens per the model page) before anything stops it. The gateway only limits prompt size, not output size.
- Gap 2. The gateway's price constants (`inputUsdPerMillion: 0.1`, `outputUsdPerMillion: 0.4` in `COMMON`) do not match the official price for this model (section 4.1). The ledger would show about 4.6 times less than the real spend for the expected mix.

### 3.2 Proposed per-request limits for the live runs

| Limit | Value | How it is enforced |
|---|---|---|
| Input per call (extraction, chat) | estimate 6,500 to 7,800 tokens, hard guard 10,000 tokens (40,000 characters) | Harness dry run before any call (section 3.4) and the gateway `promptCapChars` set to 40,000 for harness-built gateways. |
| Input per call (preflight) | at most 200 tokens | Fixed prompt. |
| Max output per call (visible JSON plus thinking) | 8,192 tokens | `maxOutputTokens` injected through the harness's `createClient` wrapper (an existing option of `createGeminiProvider`), so no production code change is needed for the in-process harness. Needs the production change in Gap 1 for T5.13 (see decision D5). |
| Max output, preflight | 64 tokens | Same wrapper. |
| Thinking | model default for `gemini-3.5-flash-lite` is "minimal" (official thinking page). Pin it explicitly to `minimal`. Thinking tokens are billed as output and count against `maxOutputTokens`. | Same wrapper. The exact SDK field name is confirmed against the installed `@google/genai` version when the harness is written, before the first call. |
| Per-call timeout | 60 seconds for live runs (the gateway default is 120 seconds) | Gateway `callTimeoutMs` override. |
| Concurrency | 1 call at a time, one owner | Gateway `maxConcurrent: 1`. Harness runs steps one after the other. |
| Request rate | at most 10 calls per minute | Gateway `globalRequestsPerMinute: 10`. The free-tier request limits of this model are not published in the public pages I could read (section 4.2), so I take a conservative rate. |

Why 8,192 output: a 25-node Mind Map with provenance refs is about 2,000 to 3,000 tokens of JSON. 8,192 leaves about 3x headroom. If the cap truncates the JSON, the output fails validation, the retry runs, and the cost is still billed. A truncation counts as a finding, not as something to fix by raising the cap silently.

### 3.3 Input estimates per call

Static instructions: `assistantPrompt.ts` is 26,887 characters including code, and almost all of it is prompt text (output contract, intent rules, rules for all four views, protection rules, examples). I use about 22,000 characters, which is about 5,500 tokens. This is an estimate. The harness dry run replaces it with the real figure before spending anything (I could not run the prompt builder offline in this planning session).

| Call | Document tokens (chars / 4) | Message and history | Total input estimate |
|---|---|---|---|
| Extraction, cybersecurity fixture (3,445 bytes file, about 4,600 chars as prompt JSON) | 1,150 | 60 | 6,710 |
| Extraction, AI-in-education fixture (2,599 bytes, about 3,600 chars) | 900 | 60 | 6,460 |
| Extraction, authored procedure (about 350 words, about 5,000 chars as JSON) | 1,250 | 60 | 6,810 |
| Extraction, authored specification (about 600 words, about 8,000 chars) | 2,000 | 60 | 7,560 |
| Extraction, authored informational notes (about 500 words, about 6,500 chars) | 1,600 | 60 | 7,160 |
| Sum of the 5 documents for one view | 6,900 | 300 | 34,700 |
| 15 extraction calls (3 views) | | | 104,100 |
| Chat edit (cybersecurity, short history) | | | 6,900 |
| Chat convert (specification, short history) | | | 7,760 |
| Chat update (AI-education, plus update plan about 600) | | | 7,060 |
| 3 chat samples | | | 21,720 |
| T5.12 primary input (18 calls) | | | about 125,800 |
| T5.13 primary input (3 calls) | | | about 21,000 |
| Retry call (same prompt plus the previous error text about 300) | | | about 7,300 |

The prompt is nearly the same size for every view because the rules of all views are always included, so the document size is the only variable part.

### 3.4 Output estimates

| Case | Visible JSON | Thinking (minimal) | Used in |
|---|---|---|---|
| Low | 1,000 | about 0 | low estimate |
| Expected | 1,500 | about 300 | expected estimate (1,800 per call) |
| High | 3,500 | about 500 | high estimate (4,000 per call) |
| Preflight | about 10 | 0 | all (about 20 per call) |

These are assumptions to be replaced by the T5.12 measurements. The harness records, per call and per request type, the raw `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount` and `totalTokenCount` (counts only, no text), by wrapping the client in the same `createClient` hook.

### 3.5 Token totals and ceilings

| Stage | Expected input | Expected output | Expected total | High total (all retried) | Ceiling to enforce |
|---|---|---|---|---|---|
| T5.11 | 100 | 20 | 120 | 120 | 2,000 |
| T5.12 | 155,000 | 39,600 | 194,600 | 401,200 | 420,000 |
| T5.13 | 28,300 | 7,200 | 35,500 | 66,900 | 70,000 |
| T11.3 | 183,400 | 46,820 | 230,220 | 468,220 | 490,000 |
| Total | 366,800 | 93,640 | 460,440 | 936,440 | 1,000,000 (run ceiling) |

Dry-run gate: before the first paid call the harness builds all 18 extraction and chat prompts offline (the pure `buildChatPrompt`, no network) and prints characters and estimated tokens per prompt. If any prompt exceeds 1.3 times the figure in 3.3, or 40,000 characters, nothing is called and the plan's numbers are re-issued for your approval.

---

## 4. Cost estimate

### 4.1 Pricing source

| Item | Value | Source | Date read |
|---|---|---|---|
| Model | `gemini-3.5-flash-lite`, the exact model configured in `server/src/services/ai.ts` | [Gemini API pricing](https://aistudio.google.com/docs/pricing) (the `ai.google.dev/gemini-api/docs/pricing` address redirects here), and the [model page](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite) | 2026-11-26 |
| Paid tier, Standard, input | 0.30 USD per 1M tokens (text) | same | 2026-11-26 |
| Paid tier, Standard, output including thinking tokens | 2.50 USD per 1M tokens | same | 2026-11-26 |
| Free tier | Free of charge for this model; the content "used to improve our products" is Yes on the free tier and No on the paid tier | same | 2026-11-26 |
| Batch, Flex, Priority | Batch and Flex 0.15 and 1.25; Priority 0.54 and 4.50. Not used by this plan. | same | 2026-11-26 |

Official pricing for the exact model was found, so no bracket estimate from another model is needed. The pages carry no publication date, and the model page shows "Latest update July 2026". Third-party price trackers show the same 0.30 and 2.50 figures; I do not rely on them.

Formula: `cost = input_tokens x 0.30 / 1,000,000 + output_tokens x 2.50 / 1,000,000`, where output includes thinking tokens. The tier is not known to me. If your key is on the free tier the real bill is 0, and the figures below are what the same usage costs on the paid tier (the number that matters for T12.8). T13.9 confirms the tier.

### 4.2 Free tier and quota facts

- Free tier is free of charge for this model but content may be used to improve Google products. This plan uses only fixtures and synthetic authored documents, so that is acceptable for the test. It is not acceptable for real user documents, which is what T13.9 settles.
- Per-model request and token limits per minute and per day were not in the public pages I could read. AI Studio shows them per project. Because they are unknown, the plan assumes nothing about them, runs one call at a time at no more than 10 per minute, and treats any 429 as a stop (section 6). Tier upgrade needs billing set up in AI Studio.
- Source: [rate limits page](https://aistudio.google.com/docs/rate-limits).

### 4.3 Estimates

| Scenario | Calls | Input tokens | Output tokens | Cost |
|---|---|---|---|---|
| Low: no retries, 1,000 output per call | 44 | 293,800 | 42,040 | 293,800 x 0.30e-6 + 42,040 x 2.50e-6 = 0.088 + 0.105 = **0.19 USD** |
| Expected: about 20 percent retried, 1,800 output per call | 54 | 366,800 | 93,640 | 0.110 + 0.234 = **0.34 USD** |
| High: every call retried, 4,000 output per call | 86 | 600,400 | 336,040 | 0.180 + 0.840 = **1.02 USD** |
| Absolute worst case by caps (not expected): 86 calls at 10,000 in and 8,192 out | 86 | 860,000 | 704,512 | 0.258 + 1.761 = 2.02 USD (the 1.50 USD cap stops it first) |

Expected cost by stage: T5.11 about 0.0001, T5.12 0.15, T5.13 0.03, T11.3 0.17 USD. High cost by stage: T5.12 0.44, T5.13 0.07, T11.3 0.51 USD.

Assumptions: thinking stays near minimal; retry rate 20 percent; prompts near the estimates in 3.3; no context caching (a cache would only lower the cost); no grounding or other tools; Standard (not Batch) pricing; no price change during the run. The three biggest uncertainties are the static prompt size (5,500 tokens, 77 percent of every input), the thinking-token volume, and the retry rate. All three are measured in the first stage and shown to you before T11.3.

### 4.4 Finding: gateway price constants are out of date

`COMMON.inputUsdPerMillion = 0.1` and `outputUsdPerMillion = 0.4` in `gatewayLimits.ts` understate the official 0.30 and 2.50. For the expected mix the ledger would record about 0.074 USD where the real cost is about 0.344 USD (4.6 times lower), so a daily budget in `AI_DAILY_BUDGET_USD` would allow about 4.6 times more real spend than its number says. This also matters for hosted release. Options:

- Option A (recommended): change the two constants to 0.30 and 2.50 (a two-line change plus a test) before the first call. Then `AI_DAILY_BUDGET_USD` is real USD.
- Option B (no code change): keep the constants and set `AI_DAILY_BUDGET_USD` to the ledger-equivalent of the real cap. With the expected-to-high ratio of 4.6 to 5.2, a real cap of 1.50 USD is about 0.30 USD of ledger. Harness-built gateways can override the constants through `limits`, but the T5.13 sandbox server cannot.

Either way the harness keeps its own independent running total using the official prices and the reported usage, and that total is the primary hard stop.

---

## 5. Enforced limits

The gateway has no "requests per day" setting. Its real limits are: daily USD budget (`AI_DAILY_BUDGET_USD`), per-owner daily and burst tokens, per-IP burst tokens, global requests per minute, concurrency, queue, and the breaker. The values below are for the run. Where the gateway has no matching limit, the harness enforces it.

### 5.1 Gateway values for harness-built gateways (T5.11, T5.12, T11.3 non-browser part)

| Setting | Value | Purpose |
|---|---|---|
| `AI_DAILY_BUDGET_USD` equivalent (`config.dailyBudgetUsd`) | 1.50 (with Option A prices) | Hard daily spend cap; the gateway pauses when the reserve plus spend would exceed it |
| `ownerDailyTokens` | 1,000,000 | Token ceiling for the day |
| `ownerBurstTokens` per 60 s | 60,000 | Stops a runaway loop (one call reserves up to about 18,000) |
| `ipBurstTokens` per 60 s | 60,000 | Same, per address |
| `globalRequestsPerMinute` | 10 | Rate guard below any plausible tier limit |
| `maxConcurrent` / `maxQueue` | 1 / 2 | Serial execution |
| `promptCapChars` | 40,000 | Prompt guard (about 10,000 tokens) |
| `estimatedOutputTokens` | 8,192 | Matches the real output cap, so the reserve is honest |
| `inputUsdPerMillion` / `outputUsdPerMillion` | 0.30 / 2.50 | Official price (override even without Option A) |
| `callTimeoutMs` | 60,000 | |
| `breakerThreshold` | 3 (existing) | Three upstream failures open the breaker |
| Ledger | fresh directory per run, under `.sandbox/live/<run-id>/ledger`, never `server/data` | A new run cannot inherit an old day's spend by accident, and the ledger guard `assertNotProtected` already refuses `server/data` |

### 5.2 Run-level hard stops owned by the harness (independent of the gateway)

| Limit | Value |
|---|---|
| Total calls | 90 (sum of stage caps is 87) |
| Calls per stage | T5.11: 2, T5.12: 36, T5.13: 6, T11.3: 43 |
| Total tokens | 1,000,000 (stage ceilings 2,000 / 420,000 / 70,000 / 490,000) |
| Total spend (official prices, reported usage) | 1.50 USD (stage caps 0.01 / 0.50 / 0.10 / 0.60) |
| Wall clock | 20 minutes per stage, 60 minutes for the whole plan |
| Per-call output | 8,192 tokens (section 3.2) |

### 5.3 T5.13 sandbox server

The sandbox server (`node scripts/sandbox.mjs server --root <fresh root> --port 3101`, which sets `OMNI_SANDBOX=1`, `OMNI_DATA_DIR`, `PORT`) builds its own gateway with the local limits, which are very generous (5,000,000,000 tokens per day). The only controls available from outside are environment variables. So for T5.13:

- Start it with `AI_DAILY_BUDGET_USD` set to the approved cap (or its ledger-equivalent under Option B), `OMNI_MODE` unset (local), and a fresh data root such as `.sandbox/live-data-<run-id>` so the ledger starts empty.
- The browser script counts every `/api/chat` request itself and stops after 6.
- The output cap needs decision D5 (a small production change). Without it, a runaway reply could be as large as the model maximum, about 0.16 USD per call. With 6 calls at most that is about 1 USD, still under the 1.50 USD cap, and the budget gate would then stop further calls.

---

## 6. Stop conditions

The harness stops at the first of these, writes the partial report, and does nothing further. It never retries by itself, never lowers a threshold, and never switches model.

| # | Condition | Behaviour |
|---|---|---|
| S1 | Any budget limit hit: calls, tokens or spend of a stage or of the run, or the gateway reports "paused" | Stop, report. |
| S2 | Any upstream 429 (quota) | Stop at once. Do not wait and retry. Report the coarse kind only. |
| S3 | Any 401 or 403 | Stop at once. Preflight reports "key rejected" without printing anything about the key. |
| S4 | Model not found (404), or any sign that a different model answered | Stop. No fallback model exists (NR15.13). |
| S5 | Any unexpected non-additive result that was accepted (a Proposal that changes, moves or deletes an original block, a `modifies-source` or `destructive` classification where `additive` was required, or an original block hash that changed) | Stop at once. This is a product defect. Keep the evidence (hashes and operation kinds, no secrets). |
| S6 | Any leak check failure (section 7.4) | Stop at once. Delete the affected artifact after recording the finding without the leaked value. |
| S7 | 3 consecutive failed calls (any cause: timeout, invalid JSON after retry, 5xx), matching the gateway breaker threshold | Stop. |
| S8 | Usage not reported by Google for a call (`inputReported` or `outputReported` false) | Stop. The accounting would be blind. |
| S9 | Stage cost greater than 1.5 times the stage's expected cost (T5.12: 0.22, T5.13: 0.04, T11.3: 0.26 USD) | Pause and ask before the next stage, with the measured numbers. This is stricter than the 1.50 USD cap on purpose. |
| S10 | Wall-clock limit (20 minutes per stage, 60 minutes total) | Stop. |
| S11 | Any prompt over the dry-run limits (section 3.5) | No calls at all. |
| S12 | Server or sandbox safety check fails (data root inside `server/data`, port 3001, a protected id present, `.sandbox/` not git-ignored) | Do not start. |
| S13 | A response truncated at the output cap | Count as a failure, no cap increase. Report it. |

---

## 7. Data and secret handling

### 7.1 Where the key lives

- The key is `GEMINI_API_KEY`, read by the server only (`routes/chat.ts` and `gateway/index.ts`). The server loads `server/.env` through `dotenv/config` in `server/src/index.ts`. I will not open `server/.env` or any other `.env*` file, and I will not print, log or paste the key.
- The key is supplied to the sandbox server process through its environment, either from `server/.env` by dotenv as today or set by you in the terminal. The browser, the page, the frontend bundle and the network traffic never receive it.
- For the in-process harness (T5.11, T5.12) the key is read from `process.env.GEMINI_API_KEY` of the harness process only. It is never written to a report, log, argument list or file. The harness is not asked to print it, even partly.

### 7.2 Data locations

- Run artifacts go under `.sandbox/live/<run-id>/` only (git-ignored, `.gitignore` line `.sandbox/`). The harness refuses any other location and refuses any path inside `server/data` (use the same lexical and real-path check as `assertSafeRoot` in `scripts/sandbox.mjs`).
- The sandbox server for T5.13 uses a fresh data root `.sandbox/live-data-<run-id>`, port 3101, seeded only from `fixtures/sandbox/*.json` and the three authored documents. Never port 3001, never `server/data`, never the two protected document ids.
- The frontend runs through `node scripts/sandbox.mjs web` (port 5174, `VITE_API_URL=http://localhost:3101`) and shows the sandbox badge. The browser driver follows the Cycle C pattern (headless Edge on a throwaway profile, CDP) but with the in-browser `/api/ai/*` interception removed, because T5.13 is "no mocking".
- Stored for review: prompts' sizes (not their text), model replies and Proposals as JSON for the synthetic documents only, per-call usage counts, assertion results, screenshots. Not stored: headers, cookies, environment, the key, the model name.

### 7.3 Redaction

All text written to a report, a log or the console passes one redaction function first. It removes: the exact key value (in memory comparison), anything matching `AIza[0-9A-Za-z_-]{20,}`, any `Bearer ...` or `x-goog-api-key` value, any occurrence of the model id or `gemini-` followed by a version, and the numeric budget and limit values. The report says "live", the number of calls and the token totals, as design §16.11 requires.

### 7.4 Leak checks (run after every stage, and on every browser capture)

Scan these for the key (exact value and pattern), the model name (`gemini-3.5-flash-lite` and any `gemini-` id), and quota numbers (the configured budget, limits, remaining counts, and words such as `quota`, `RESOURCE_EXHAUSTED`, `remaining`, `per day`): every HTTP response body and header seen by the browser, the page DOM and visible text, the served frontend bundle (`dist` or the dev server modules), UI text, the captured server stdout and stderr (the gateway logs only coarse event names), the harness reports, and the stored documents and history. A match anywhere is S6. The scan compares the key in memory without ever printing it.

Also checked: `GET /api/ai/status` returns only `available` and, when not available, `try`.

---

## 8. Pass and fail criteria, and the written quality review

### 8.1 Hard rule assertions (any failure is a fail, no retry of the test)

For every one of the 15 extraction runs and the 3 chat samples:

1. Originals are byte-identical. The stored document JSON (or the in-memory original blocks) has the same SHA-256 before the call, after the Proposal exists, and after Discard. After Apply, every original block is unchanged and only new derived blocks were added (NR1, NR6.7).
2. The Proposal is additive. No operation updates, moves or deletes an original block (classification `additive`). The `update` sample may change only the selected derived block.
3. Provenance is valid and accurate. Every derived block has `origin` with `refs` that resolve to existing source blocks, and each ref's `text` occurs in the cited source (NR3).
4. Limits hold on plain text: labels at most 25 words and 160 characters, cells at most 200 characters and 3 sentences, headers at most 60 characters, no copy of a source paragraph (NR6.10 to NR6.13). Values between target and hard limit are warnings and are counted, not failures.
5. Labels are shorter than their source text.
6. Hierarchy is real for Mind Map: connected parent-child relationships, no cycle, depth 2 or more for the documents that have headings. Flowchart: `next` and `branch` relationships valid, decisions have at least two branches.
7. Grid rows come from real term and description items of the source (each row's `rowRefs` resolve, cell text is drawn from them).
8. The informational notes document yields an empty flowchart: no process or decision blocks, and the reply says no process was found (design §16.13 amendment). The procedure document yields at least one decision.
9. No `relationship` joins blocks of different view owners (NR3.7).

### 8.2 Acceptance rates (proposed; design §16.6 says "acceptable rate" without a number, so these need your confirmation, see D6)

| Measure | Pass |
|---|---|
| First-attempt validator acceptance, 15 extraction calls | at least 11 of 15 (73 percent) |
| Acceptance after the single retry | at least 14 of 15 (93 percent) |
| Any hard assertion failure | 0 allowed |
| Calls that the gateway or provider failed for non-quality reasons | at most 1 (otherwise S7) |

The rate is measured on T5.12 and on T11.3. T11.3 must not be worse than T5.12 by more than 1 call.

### 8.3 T5.13 browser pass criteria

1. A chat extraction request produces a Proposal card with status pending; the stored file hash is unchanged.
2. Apply writes the new blocks, the stored file changes only by those blocks, undo restores the earlier hash exactly.
3. Discard leaves the stored file hash unchanged.
4. All leak checks pass on the page, the DOM and every request and response of the session.
5. Server stdout shows only coarse gateway events, no key, no model name, no numbers.
6. No console errors or exceptions; only ports 5174 and 3101 are contacted (the H1 and H2 checks of Cycle C).

### 8.4 Written quality review procedure

1. The harness writes, for each of the 18 outputs, a review sheet under `.sandbox/live/<run-id>/review/`: the source text, the Proposal rendered as plain text (additions only), the assertion results, the warnings, and the same view as produced by the rule extractor for the same document.
2. I read each sheet and score, 1 (poor) to 3 (good): faithfulness to the source, concision, structure and hierarchy, coverage of the main points, and usefulness as a view. Each score has one sentence of evidence. A score of 1 on faithfulness or on structure is a defect candidate.
3. The comparison with the rule extractors lists, per document and view: block counts, which source headings or key terms each one covers, and where the AI output is better, equal or worse. It states plainly where the rule extractor is enough.
4. I write `live-gemini-review-<run-id>.md` next to the sheets: score table, the failures with the exact assertion, the retry and warning counts, the five best and the five worst outputs, and recommendations (prompt, validator or limit changes), with no secrets.
5. You spot-check 4 outputs of your choice (one per view type plus the informational flowchart). The review is accepted only after your check; the plan does not change the spec or the code from the findings without your approval.
6. T11.3 produces the same sheets, and the report compares the two runs.

---

## 9. What T12.8 records afterwards

From the per-call usage records (counts only) of T5.11, T5.12, T5.13 and T11.3:

1. Measured tokens per request type: input, visible output, thinking, total, with minimum, median, maximum: preflight, extraction Grid, Mind Map, Flowchart (each by document), chat edit, chat convert, chat update, and retry. A retry is measured from the natural retries; if none occurred, it is computed as the same prompt plus the error text plus the same output, and marked "computed".
2. Cost per request type at the official prices, with the pricing source URL and the date read, and the comparison with the gateway ledger value (the section 4.4 gap).
3. Retry rate and warning rate, truncation count, and the measured static prompt size.
4. Cost for a typical user day (proposal to confirm with you: 5 AI requests, of which 2 extractions, 2 edits, 1 update, 20 percent retried), and what a given daily budget buys in users (budget divided by cost per user day, per design §16.8).
5. Proposed values, each with its basis: `AI_DAILY_BUDGET_USD`, hosted `ownerDailyTokens`, `ownerBurstTokens`, `ipBurstTokens`, `globalRequestsPerMinute`, `promptCapChars` (hosted 60,000 today), `estimatedOutputTokens` (hosted 4,096 today, which may be below a real extraction output of 2,000 to 3,000 tokens plus thinking), and a recommended Google-side quota cap and billing alert (T13.13).
6. The approval request for the public spending limit. Public access stays off until you approve it (release gate, NR15.12).

T13.9 is separate: terms and tier report with sources and date, and your confirmation of tier and billing state.

---

## 10. Approvals needed from you

### 10.1 Items to approve

| Item | Proposed |
|---|---|
| Spending limit for the whole plan | 1.50 USD (expected 0.34, high 1.02) |
| Number of real Gemini calls | planned 44, expected 54, hard maximum 86, run cap 90 |
| Tasks to run now | T5.11 (1 call). T5.12 and T5.13 follow only after you read the T5.11 report. T11.3 runs at the end of the project, and only after you approve again with the measured numbers. T12.8 and T13.9 need no calls. |
| Total token ceiling | 1,000,000 tokens (stage ceilings 2,000 / 420,000 / 70,000 / 490,000) |
| Wall-clock limit | 20 minutes per stage, 60 minutes total |

### 10.2 Decisions

| # | Decision | Recommendation |
|---|---|---|
| D1 | Fix the gateway price constants to 0.30 and 2.50 (section 4.4, Option A)? | Yes, before the first call. |
| D2 | Which tier is the key on, free or paid (you confirm in AI Studio)? | Tell me; a free tier means 0 real cost but Google may use the content. The tests use synthetic content only. |
| D3 | Is it acceptable that fixtures and the three synthetic authored documents are sent to Google? | Yes (no real documents are used). |
| D4 | Confirm the three authored documents (procedure with a decision, specification, informational notes) are written by me from scratch, synthetic. | Yes. |
| D5 | Allow a small production change so the provider can send `maxOutputTokens` and a thinking level (optional env values, defaults unchanged)? Without it T5.13 and the later hosted server have no output cap. | Yes. |
| D6 | Acceptance rates in 8.2 (73 percent first attempt, 93 percent after retry)? | Accept, or give your numbers. |
| D7 | Google-side backstop: set a billing alert at 2 USD and, if your plan allows it, a quota cap on the key. | Yes, you do this in AI Studio. |

### 10.3 One-line answer checklist

Reply in one line, for example: `approve: limit 1.50 USD; calls 90; tasks T5.11 only now; D1 yes; D2 paid|free; D3 yes; D4 yes; D5 yes; D6 accept; D7 done|later`

Fill in: spending limit in USD, call cap, tasks to run now, and D1 to D7.

---

## 11. ChatDock responsive observations review

Scope note. Four observations were reported from responsive checks at 390 and 768 px. Two of them (header wrap and overlap) concern the app header in `src/omni.css`, not ChatDock. They are covered here as asked. The test evidence is in `.sandbox/e2e/cycleC.out.txt` (160 of 160 Cycle C checks passed; the overlap shows as a NOTE, not a failure, at lines 124 and 153). No code was changed.

Requirement text used:

- NR12.1 "The chat SHALL be a fixed panel at the bottom-right, independent of the document layout."
- NR12.2 "Opening, closing or resizing the chat SHALL NOT change the size, scroll position or layout of the editor or any view."
- NR12.3 "Collapsed, the chat SHALL be a launcher button that shows pending requests and waiting Proposals."
- NR12.4 keeps messages and draft, and keyboard use (Esc collapses and returns focus to the launcher).
- NR13.1 "A 'New document' control SHALL be available near the document title and in the document navigation."
- NR11.1 "Bold, italic and code markers SHALL render as formatting in every view when the block is not being edited, including graph labels, table cells, the Text table preview and chat messages."
- NR11.8 "WHEN not being edited, graph labels, table cells and chat messages SHALL render markers as formatting. The inputs for editing a node label or a cell SHALL show the stored string with markers."
- Design §12: "Collapsed: a launcher with a pending badge and a dot when a Proposal waits. Expanded: about 400 by 560, capped to the viewport. A bottom sheet on narrow screens." and "A 'New' control next to the title".
- Design §10 (Views) has no responsive-layout rule: §10.1 to §10.5 define tabs, tree layout, empty states and label rendering. §11 repeats NR11.1 and NR11.8.

| # | Observation | Violates an existing requirement? | Reasoning | Classification | Recommendation |
|---|---|---|---|---|---|
| O1 | App header wraps at 390 and 768 px; the mode tabs and the "Update all unedited" pill overlap; the document title is clipped | No, with one check | `.app-header` has `height: 48px` and `flex-wrap: wrap` (`omni.css`), so wrapped items overflow the fixed height and overlap. No requirement in NR11, NR12, NR13 or design §10 or §12 sets header behaviour on narrow screens. The only responsive rule is the chat bottom sheet (NR12 and design §12). The Cycle C check B6 passed ("the open chat does not cover any header control"). The one place a requirement could bite is NR13.1: if at 390 px the "New document" control is hidden or unreachable, "available near the document title" is in doubt. That is not what was reported, but it should be checked in the same fix. | Polish (responsive layout). Not a requirement violation unless the New control is unreachable. | Change, small and CSS only: replace the fixed `height: 48px` with `min-height: 48px`, let the title shrink with an ellipsis (`min-width: 0` already on `.app-header__title`), and let the tab group and pill wrap onto their own row. Add a 390 and 768 px check to the e2e harness (the checks pass today because they only test the chat). Do it as its own small task, not as part of the live tests. |
| O2 | Proposal card summary shows raw markers (for example `**bold**`) | No (arguable edge) | NR11.1 and NR11.8 name graph labels, table cells, the Text table preview and chat messages. A Proposal card is none of these; it is a preview of a change, and `summarizeChange` is documented as "Plain-text change summary: counts plus the label of every deleted block" while the add, update and delete lists print `+ type: text` from the stored string (`ProposalCard.tsx`). Showing stored strings is accurate, and NR11.8 even prefers raw markers wherever the user edits. Read broadly ("every view ... not being edited") the card could be seen as in scope, but the text does not say so. | Polish. Unclear scope; not clearly violating. | Change if you agree it should match chat messages: render the preview text through the existing shared inline renderer (`renderReact`), keep a plain-text version (`toPlain`) for the counts line, and add a one-line clarification to NR11.1 if you want the rule explicit. Low risk, small. Your decision. |
| O3 | Collapsed launcher overlaps the Text view "Delete block" button at 768x1024 and 390x844 | No | NR12.1 requires a fixed bottom-right panel independent of the layout, and NR12.2 forbids the chat from changing any view's size, scroll position or layout. A floating launcher therefore overlays content by design, and the old rule that the input bar must not overlap content (R1.1) is listed as Superseded by NR12 in the supersession table. Cycle C B1, B2 and B3 pass. The overlap exists only while the view is scrolled to the very end, and a button under the launcher is still reachable by scrolling or by moving it. NR12 has no sentence that says the launcher must not cover a control. | Polish (usability), not a violation. | Change, small: give the scrollable content areas a constant bottom padding of about 72 px (launcher height plus its 16 px offset) at widths up to 768 px. The padding is static, so it does not change when the chat opens or closes and NR12.2 still holds. |
| O4 | The same overlap at 390x844 with the chat as a bottom sheet (when open) | No | Design §12 specifies "a bottom sheet on narrow screens", and B4 passes ("bottom sheet across the full width, at most 70% of the height"). Covering the lower part of the screen while open is the specified behaviour. | Out of scope for change (as specified). | No change. If the open sheet hides a button the user needs, the user collapses it with Esc (NR12.4). |

Summary of the review: none of the four observations breaks NR11, NR12, NR13 or design §10 and §12 as written. O1 and O3 are worthwhile polish fixes (CSS only). O2 is a judgement call on scope. O4 is the specified behaviour. I recommend a small separate polish task for O1 and O3 (and O2 if you want), outside the live-test tasks, and a responsive check at 390 and 768 px for the header added to the harness. None of this blocks the live tests.

---

## 12. Order of work after you approve

1. Decisions D1 and D5 applied if approved (two small changes, tests first).
2. T5.11: harness skeleton, dry run of prompt sizes (no network), then the one preflight call. Report to you with the measured prompt sizes and the preflight result. Stop.
3. After your go: T5.12 (up to 36 calls), the leak scan, the review sheets, the written quality review. Stop and report.
4. After your go: T5.13 in the browser (up to 6 calls). Stop and report.
5. T12.8 estimate from the measured data, with the approval request for the public spending limit. T13.9 report in parallel (no calls).
6. T11.3 only at the end of the project, with a fresh approval that quotes the measured numbers.

Sources (read 2026-11-26; content paraphrased): [pricing](https://aistudio.google.com/docs/pricing), [model page](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [thinking](https://aistudio.google.com/docs/thinking) (default thinking level "minimal" for this model; thinking billed as output; `max_output_tokens` counts thinking), [rate limits](https://aistudio.google.com/docs/rate-limits).
