# Cycle D final report (T11.5)

Status: report only. No task is marked complete by this document, and `tasks.md`, `requirements.md` and `design.md` were not edited. Facts come from `git status`, the records in `.sandbox/`, the live run reports under `.sandbox/live/`, `tasks.md` and the spec documents. Nothing was run for this report except `git status`, file listings and a read-only count of usage records. No Gemini call, no `.env*` file, no `server/data` read, no port 3001.

Companion document: `cost-estimate.md` (T12.8, awaiting your approval of the spending limit).

## 1. Headline

| Item | Value |
|---|---|
| Latest recorded full suite | 174 files, 2,197 passed, 4 todo (2,201 total), 14:19 to 14:20 on 2026-11-27 (`.sandbox/reg-vitest.txt`) |
| Type checks and lint, same time | `tsc` exit 0, server type check (`stsc`) exit 0, `eslint .` exit 0 |
| Live Gemini, cumulative | 61 calls, 547,454 tokens, 0.357 USD at official prices (paid-tier equivalent) |
| Live full repeat (T11.3, run c39d1) | 17 of 18 cases accepted, 15 of 18 on the first attempt |
| Hard failures in live runs | 0 original blocks changed, 0 leaks (key, model id, quota numbers) in the T5.13 page and traffic scans |
| Open items for you | spending limit (T12.8), tier (T13.9), known limits in section 4 |

## 2. Files changed

Source of truth: `git status --short` (301 entries: 39 modified, 8 deleted, 254 untracked paths, several of them directories). Names only, no contents quoted, no secrets. `server/.env` is git-ignored (`.gitignore` line 29) and `.sandbox/` is git-ignored (line 36).

### Server (`server/`)

- Modified: `src/index.ts`, `src/routes/ai.ts`, `src/services/ai.ts`, `src/services/aiPrompt.ts`, `src/writeJsonAtomic.ts`, `package.json`, `tsconfig.json`.
- New: `src/config.ts`; `src/gateway/` (AI gateway, limits, friendly errors); `src/live/` (live harness code); `src/storage/` (document storage and snapshots); `src/routes/{aiHandlers,aiStatus,chat,documents}.ts`; `src/services/{aiProvider,assistantPipeline,assistantPrompt,chatErrors,documentDiff,extractionValidators}.ts`; `scripts/{liveAi,liveExtract,smokeGemini}.ts`.

### Shared (`shared/`)

- Modified: `document/schema.ts`.
- New: `assistant/`, `format/`, `document/{freshness,ownership,provenance,relationshipRules}.ts`.

### Frontend core and state (`src/core`, `src/store`, `src/services`)

- Modified: `core/document/{createDocument,index,operations,schema,tableUtils}.ts`, `store/documentStore.ts`, `services/api.ts`.
- New: `core/document/{changeSet,freshness,hash,ownership,proposal,provenance}.ts`, `core/format/`, `core/layout/`, `core/views/`, `store/{aiStatusStore,aiUpdateActions,chatStore,extractActions,navigationStore,proposalActions,proposalFreshness,proposalStore,selectionStore,updateActions}.ts`.

### Frontend components (`src/components`, `src/App.tsx`, CSS)

- Modified: `App.tsx`, `omni.css`, `flowchart/FlowchartView.tsx`, `grid/{GridView.tsx,grid.css,gridCommit.ts}`, `mindmap/MindMapView.tsx`, `shared/{blockUtils,pendingEdits}.ts`, `shell/AppShell.tsx`, `text/{TextBlock.tsx,TextView.tsx,text.css}`.
- Deleted (8): `grid/TableEditor.tsx`, `grid/gridModel.ts`, `repl/ReplView.tsx`, `repl/replParser.ts`, `repl/replUtils.ts`, `shell/DocumentControls.tsx`, `text/inlineFormat.tsx`, and the test `__tests__/replParser.test.ts`.
- New: `chat/`, `flowchart/{flowchartLabel,selectionHandlers,useEdgeLabelEdit}.ts`, `grid/{DerivedTableEditor,GridSheet,SheetTabs,Spreadsheet}.tsx` and the model files `clipboard`, `derivedSheetModel`, `rangeModel`, `selectionHandlers`, `sheetActions`, `spreadsheetModel`, `spreadsheetStructure`, `mindmap/{mindmapActions,mindmapModel,selectionHandlers}.ts`, `shared/` (EmptyViewState, ExtractProposalPanel, LinkStatusBadge, NodeInspector, PushConfirmDialog, UpdateAllUneditedButton, UpdateConfirmPanel, selection and update models, nodeInspector.css, selection.css), `shell/{HistoryList,HistoryMenu,NewDocumentControl,NewDocumentForm,SandboxBadge,WelcomePanel,backendInfo,documentList,viewMode}`, `text/selectionHandlers.ts`.

### Tests (`src/__tests__`)

- Modified (6): `documentLifecycle`, `gridCommit`, `gridModel`, `idResolution`, `pendingEditRecovery`, `textEditorModel`.
- New: 163 test files at the top level of `src/__tests__/`, plus `helpers/` and `setup/`. Tests tied to Cycle D work in the records: `mindmapHeadingPrompt`, `narrowLayoutStyle`, `legacyDockUpdateProposals`, `liveExtractEval`, `liveExtractReliability`, `liveExtractResume`, `liveHarness`, `liveStageT113`, `sdkRetrySwitch`, `secretScan`.

### Tooling and configuration

- Modified: `.gitignore`, `package.json`, `package-lock.json`, `vitest.config.ts`, `docs/person-2-text-editor.md`.
- New: `scripts/` (`sandbox.mjs`, `checkBundleSecrets.mjs`), `fixtures/` (`sandbox/` and `live/`, synthetic documents only), `seeds.txt`, `.kiro/` (spec documents).

### Outside the source tree

- `server/data/documents/0fc38654-recovery-backup.txt` shows as untracked. It was modified on 2026-11-22 11:03 and is in the session-start file listing, so it predates every Cycle D run. I did not create or touch it. Please confirm it is yours.

## 3. Tests

I ran nothing new. Latest recorded runs in `.sandbox/` (newest first):

| Record | Result |
|---|---|
| `reg-vitest.txt` (2026-11-27 14:20, regression stage) | 174 files, 2,197 passed, 4 todo |
| `reg-tsc-exit.txt`, `reg-stsc-exit.txt`, `reg-lint-exit.txt` | all exit 0 |
| `reg-stage-test.txt` | `mindmapHeadingPrompt.test.ts`, 5 passed |
| `fix-vitest.txt` (14:14, mind map fix) | 174 files, 2,196 passed, 4 todo |
| `t113-vitest.txt` (14:05, T11.3 stage) | 173 files, 2,192 passed, 4 todo |
| `.sandbox/e2e/cycleD.out.txt` (T11.2, mock-only browser run, ports 5174 and 3101) | 154 of 154 checks passed |
| `.sandbox/e2e/cycleDcss.out.txt` | 93 of 93 checks passed |
| `.sandbox/e2e/cycleC.out.txt` | 160 of 160 checks passed |
| Live browser T5.13, segment 1 (`t513-live-20261127053023`) | 18 of 23: failed A7 (undo changed file bytes, `updatedAt` only), B and Z (Grid request answered 502), H4 (the 502 as console error), K4 (startup banner printed the model id; fixed later) |
| Live browser T5.13, segment 2 (`t513-live-seg2-20261127`) | 18 of 20: failed B and Z (stopped because one more request could need two calls and the stage budget did not allow it) |
| Live browser T5.13, segment 3 (`t513-live-seg3`) | 20 of 22: failed B7 and B8 (after undo, `updatedAt` and `blocks` differ in the stored JSON; see section 4) |

Not recorded: a production build (`tsc -b && vite build`) and `npm run check:bundle`. T11.1 is still unchecked in `tasks.md`.

## 4. Known limits

1. **Flat mind map prompt fix.** The prompt change that addresses flat maps (depth 1) was validated on 5 cases only (2 in the fix run, 3 in the regression run). All 5 were accepted, 2 of 5 on the first attempt.
2. **First-attempt acceptance varies.** Extraction requests accepted on the first attempt: 10 of 15 (67 percent) in T5.12 and 12 of 15 (80 percent) in the T11.3 repeat. The retry brings both to 14 of 15 per run (one failure each: Grid on the cybersecurity fixture in T5.12, Mind Map on the notes document in T11.3).
3. **Undo is not byte-identical in the stored JSON.** After Apply and undo, blocks and relationships match exactly, but the stored file differs in `updatedAt` (segment 1) and in `updatedAt` and key order of `blocks` (segment 3). These are the refinements R1 and R2 of the T5.13 criterion. The strict byte-hash check (A7) and the R1/R2 checks (B7, B8) are recorded as failed; this report does not treat them as passed.
4. **Grid answers HTTP 502 after two validation failures.** The user sees a plain message and no Proposal; nothing is applied. Seen once in the browser (segment 1) and once in T5.12 (the cybersecurity Grid case).
5. **Chat edit, convert and update are thin samples.** One case each, 2 recorded calls each (T5.12 and the T11.3 repeat, same inputs). The browser runs cover chat extraction only.
6. **Exact-key leak check was not run.** The T5.13 driver did not hold the key, so the report reads "exact key comparison: not available". The pattern, model id and quota-number scans ran and were clean (K1, K2; K4 clean in segments 2 and 3).
7. **Backup hash check not done.** The offline copy and hash list of `server/data/documents` (T0.8) and any `verify:originals` run are the user's tasks and are not recorded.
8. **Findings from T11.2 left unfixed** (`.sandbox/e2e/cycleD-findings.md`): a duplicate confirmation for one update Proposal, the row-update approval tick wording, the "Undo last AI change" label also covering non-AI changes, a fixed 1,200 px minimum graph canvas that scrolls sideways, and large source edits (about 25 percent or more) reading "source unclear".
9. **Quality findings** (T11.3 written review): the AI education Mind Map came out flat before the fix; the cybersecurity Grid mixes risks and practices in one table; long Grid cells (81 to 106 characters) raise soft-limit warnings.
10. **Two upstream errors in T5.12** (one overloaded 5xx, one unexpected response) cost a call each and reported no usage.
11. **Cost figures are paid-tier equivalents.** The key is on the free tier (your D2), so the real bill is 0 and Google may use the content. Synthetic content only was sent.

## 5. Live results per stage

Numbers come from `usage.json`, ledgers and `report.json` (counts only). Cost at 0.30 / 2.50 USD per million tokens.

| Stage | Run id | Calls | Tokens (input / output, thinking 0) | Cost USD | Result |
|---|---|---|---|---|---|
| T5.11 preflight | 20261126-134821-1e670 | 1 | 13 / 5 | 0.0000164 | pass |
| T5.12 extraction evaluation | 20261126-151027-5148f | 25 (2 errored, no usage) | 182,619 / 29,897 | 0.129528 | 17 of 18 cases accepted, 13 of 18 on the first attempt, 1 failed (Grid, cybersecurity); 5 retries; warnings on 5 of 17 accepted cases |
| T5.13 browser, 3 segments | t513-live-20261127053023, -seg2-20261127, -seg3 | 6 (3 + 2 + 1) | 47,218 / 13,240 | 0.047265 | Proposal card, unchanged file until Apply, Apply, Discard, undo (blocks and relationships exact), no leaks; open points in section 4 |
| T11.3 full repeat | 20261127-055922-c39d1 | 21 | 166,273 / 22,343 | 0.105739 | 17 of 18 accepted, 15 of 18 on the first attempt, 1 failed (Mind Map, notes); 3 retries; warnings on 4 of 17 |
| T11.3 mind map fix | 20261127-061240-b501c | 3 | 23,906 / 7,971 | 0.027099 | 2 of 2 accepted (one after a retry); ledger check MATCH |
| T11.3 regression | 20261127-061817-e7f2f | 5 | 39,791 / 14,178 | 0.047382 | 3 of 3 Mind Map cases accepted (two after a retry) |
| **Cumulative** | | **61** | **459,820 / 87,634 = 547,454** | **0.357031** | no stop condition fired in any harness run |

Remaining against the plan's run caps (90 calls, 1,000,000 tokens, 1.50 USD): 29 calls, 452,546 tokens, 1.143 USD. Measured cost per request type, rates and the proposed daily budget are in `cost-estimate.md`.

T5.13 requests: mind map, 1 call, 200; Grid, 2 calls, 502 after two validation failures; mind map (segment 2), 2 calls, 200 after one retry; Flowchart (segment 3), 1 call, 200, 15 blocks added.

## 6. Deferred and open

- **T11.4** (superseded banner on the old AI spec): handled separately, not done here.
- **T11.6** (optional, fate of `/api/ai/edit` and `/api/ai/generate`): not started.
- **T11.7** (release gate review, T13.14) and **T11.8** (final checkpoint): depend on Cycle E (Phase 13, T13.1 to T13.14, all unchecked).
- **T12.8**: `cost-estimate.md` is written and waits for your approval. Not marked complete.
- **T11.1**: full suite, lint, type-check and production build with `check:bundle`; the build and bundle check have no record.
- **Phases 0 to 2 `[VERIFY]` tasks are unchecked**: T0.1 to T0.7, T1.1 to T1.8, T2.1 to T2.5. T1.9 (property P20), T0.8 and T2.6 (yours) are also unchecked.
- **T13.9** (tier and terms report) and the Google-side backstop (T13.13) are still to do.

## 7. Confirmation: sandbox only, originals and secrets untouched

Scope of what I can state for this task: I read only `.sandbox/` records, the spec files, `gatewayLimits.ts`, and ran `git status`, file listings and a read-only token count of usage files. I did not open any `.env*` file or anything under `server/data`, did not start a server, and made no network call.

Evidence from the records for the earlier Cycle D work:
- Live and browser runs used the sandbox only. T5.13 check S1 (sandbox server on port 3101, data root label "sandbox"), H1 (only ports 5174 and 3101 contacted) and H2 (nothing sent to port 3001) passed in all three segments. Cycle C and D browser runs also report H2 passing.
- Run data lives under `.sandbox/live/` and `.sandbox/live-data-*` (git-ignored). The plan (`live-gemini-test-plan.md` §5 and §7) requires a fresh ledger and data root per run, refuses `server/data`, and seeds only from `fixtures/`.
- `server/data/documents/` files carry modification times from 2026-11-12 to 2026-11-22. Every Cycle D live run is dated 2026-11-26 or 2026-11-27, so no document there changed during that work.
- The key reached only the server process (dotenv inside the server, as the plan describes). The T5.13 leak scans (K1, K2) found no key pattern, model id or quota number in 164 to 166 scanned responses and 154 modules per segment. Segment 1 K4 found the model id in the server startup banner (server console only); segments 2 and 3 found none.

What I cannot prove: that no earlier agent session ever opened `server/.env` or a `server/data` file. No record I read shows it. Your own `verify:originals` run (T0.8) would settle it for the two original documents.
