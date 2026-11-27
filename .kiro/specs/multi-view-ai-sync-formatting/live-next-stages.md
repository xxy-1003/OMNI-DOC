# Live stages after T5.12: readiness notes

Status: preparation only. No call was made, no `.env*` file was opened, no server was started. Numbers come from `live-gemini-test-plan.md` (section 5.2) and from run `20261126-151027-5148f`.

## Budget position

| | Used so far | Worst case after T5.12 (stage caps reached) | Left for T5.13 + T11.3 | Needed (stage caps) |
|---|---|---|---|---|
| Calls (cap 90) | 4 (preflight 1, T5.12 3) | 1 + 36 = 37 | 53 | 6 + 43 = 49 |
| Tokens (cap 1,000,000) | 16,818 | 18 + 420,000 | 579,982 | 70,000 + 490,000 = 560,000 |
| Spend (cap 1.50 USD) | 0.0079 | about 0.33 (stage cap) | about 1.17 | 0.10 + 0.60 = 0.70 |

The caps fit even if T5.12 uses its whole stage allowance. Tokens are the tightest line (19,982 spare), so T11.3 should be approved with the measured numbers, not the plan's.

## T5.12 resume (for reference)

- Exists: `live:extract -- run --resume <run-id> [--from <case>] [--plan]`. Plan is offline. Resume keeps the 3 calls, tokens and spend already used, skips decided cases, and does not repeat the failed Grid cybersecurity case.
- Approval line: `approve: resume T5.12 run 20261126-151027-5148f at extract-mindmap-cybersecurity; at most 33 more calls (stage cap 36, 3 used); stage spend cap 0.33 USD; cumulative limits unchanged (90 calls, 1,000,000 tokens, 1.50 USD)`.

## T5.13: live end to end in the browser (6 calls at most)

Exists
- Sandbox server: `node scripts/sandbox.mjs server --root <fresh root> --port 3101` (sets `OMNI_SANDBOX=1`, data dir, port).
- Production gateway with the official prices (0.30 / 2.50) and the output cap and thinking level read from `GEMINI_MAX_OUTPUT_TOKENS` and `GEMINI_THINKING_LEVEL` (`server/src/gateway/index.ts`).
- Key reaches only the server process (environment or server dotenv). `scripts/checkBundleSecrets.mjs` checks the built bundle.
- Proposal card, Apply, Discard and undo in the client.

Still to build
1. A browser driver script (no browser tool is in the repo or in `package.json`). It runs plan 3.1 "Browser A, B, C": mind map request then Apply and undo; Grid request then Discard; Text edit then Apply. It checks the stored file hash before and after each step, counts every `/api/chat` request and stops at 6.
2. A leak check over the page text, the network traffic and the console for the key, key patterns, the model id and quota numbers.
3. A way to stop the SDK from retrying inside the sandbox server. The harness does this (`noRetry`), but the server provider uses the SDK default of 5 attempts, which retries 429 and 5xx upstream and could bill more calls than the browser script counts. Needs a small server option (for example an environment flag read in `gateway/index.ts`) with a test.
4. Server start values for the run: fresh data root, `AI_DAILY_BUDGET_USD` at the approved cap, `OMNI_MODE` unset, output cap 8192 and thinking level minimal (environment only, nothing in code).
5. A cumulative record: the driver reads the T5.12 `usage.json` totals and the new ledger so the 90-call, 1,000,000-token and 1.50 USD limits hold across stages; it writes its own report under `.sandbox/live/<run-id>/`.

Approval line: `approve: T5.13 now; at most 6 calls; stage tokens 70,000; stage spend 0.10 USD; sandbox server on port 3101 with a fresh data root; key from the server process environment only; cumulative limits unchanged`.

Preconditions: T5.12 report read by the user; items 1 to 3 built and tested on a mock provider.

## T11.3: repeat of T5.12 and T5.13 on the finished product (43 calls at most)

Exists
- `live:extract` (18 cases, one retry each), `live:preflight` (1 call), ledger verification, leak scan, resume and plan. T5.13 driver from above once built.

Still to build
1. Stage parameters in the runner. `t512Limits` and `T511_PRIOR` are fixed to T5.12. T11.3 needs its own stage (43 calls, 490,000 tokens, 0.60 USD) and a prior built from the totals of all earlier stages, passed in, not hard-coded.
2. A fresh run id for the repeat (a resume of the T5.12 directory must stay impossible).
3. A comparison section: acceptance rates (first attempt 11 of 15, after retry 14 of 15), usage per request type and failures against the T5.12 numbers, to show regressions.
4. The T5.12 findings applied first (Grid retry result, Mind Map outcome), then the full offline suite green on the finished product.
5. Clear failure without a key or configuration, and no mock result ever reported as live (already true for the runner; the T5.13 driver must do the same).

Approval line: `approve: T11.3 now; at most 43 calls; stage tokens 490,000; stage spend 0.60 USD; new run id; measured numbers of T5.12 and T5.13 reviewed; cumulative limits unchanged (90 calls, 1,000,000 tokens, 1.50 USD)`.

Preconditions: T5.12 and T5.13 reports accepted, all cycles finished, a new approval that quotes the measured numbers (plan section 10).
