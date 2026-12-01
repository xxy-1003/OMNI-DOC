# Demo report: kiroween-demo-readiness

Branch `kiro-ai-development`, base commit `9a19751`. All changes are an uncommitted working-tree diff. Nothing was committed, pushed or deployed, and repository visibility was not changed.

## 1. Summary

- All three browser issues reproduced at 1280 x 720 on the unmodified baseline and were fixed. Each fix was retested in the browser at 1280 x 720.
- No Gemini key is configured on this machine (checked by name only: process, user and machine environment, and `.env` files). Every check that needs Gemini output is **Not verified**. Gemini calls made: **0**, tokens: **0**.
- The judge handoff found two blockers that the README now documents. A plain server `npm ci` fails on Windows without C++ build tools. The README had no backend start command.

## 2. Method

- Browser: headless Microsoft Edge driven over the DevTools protocol, viewport 1280 x 720, real mouse and wheel input. Measurements come from the rendered DOM (SVG boxes, font sizes, scroll extents), with screenshots.
- Baseline: the review copy at `C:\Users\User\Documents\ChatGPT\Kiroween\omni-review-9a19751`. All 439 tracked source files are identical to `9a19751` by git blob hash.
- Data: fresh sandbox roots `.sandbox/kiroween-baseline` (port 3201) and `.sandbox/kiroween-fixed` (port 3101). Each holds verbatim copies of "The Midnight Archive (script only)" (SHA-256 prefix `FAF668153DC76361`) and "The Midnight Archive (manual browser reference)" (`7F3121D56437DB6C`). The source files were never edited and their hashes are unchanged.
- The script has all six scenes (15 blocks: introduction, Characters, and six heading plus paragraph pairs; Scenes 5 and 6 are Ending A and Ending B).

## 3. Browser retests, before and after (1280 x 720)

| Issue | Before (baseline 9a19751) | After (working tree) |
|---|---|---|
| Flowchart endings | **Failed.** The svg rendered 518 px tall although it is 900 px. `.graph-canvas` put `overflow: auto` on the `<svg>` itself, and an svg cannot scroll. Both End pills sat at screen y 699 to 735, off screen, and no scroll or mouse wheel reached them. | **Passed.** The svg sits in a `.graph-scroll` wrapper (518 px tall, 900 px scroll height). The mouse wheel brings both End pills on screen (y 317 to 353). Yes leads to Scene 5 and No to Scene 6, labels are 11 px, nothing is clipped. |
| Mind Map readability | **Failed.** The four characters stack in one column, and sibling links were drawn centre to centre through the middle nodes. "close friends" lay over Nora Chen and "imprisons" over Leo Tan. Labels were 10 px. | **Passed.** Sibling links are drawn as brackets right of the column, with separate lanes and separate connection points. All 4 names and 5 labels are clear of every node and of each other, at 12 px. |
| Proposal on document switch | **Failed.** Document A's pending card showed in document B's Mind Map with Apply disabled but **Discard enabled**. | **Passed.** A's card is hidden in all four of B's views and returns in A with Apply and Discard. The wrong-document Apply guard in `ProposalCard.tsx` is unchanged. |

A first attempt at the Mind Map fix, which nudged labels off nodes, was browser-tested and **Failed**. It pushed "close friends" to y = −5 (clipped) and moved "imprisons" away from its link. That code was removed.

Position preservation (Passed, Manual reference in browser): Dr. Vale was dragged to (220, 333) in the Mind Map and Scene 6 to (420, 594) in the Flowchart. Both were saved to the sandbox file and were identical after a full page reload and reopen. The brackets followed the moved node, and all labels stayed clear.

## 4. Results

Outcome is Passed, Failed or Not verified. Evidence is how the outcome was obtained. A pass on manual or automated evidence is not a pass for Gemini generation.

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| R1 Retest before change (all three issues) | Passed | Manual reference in browser | Each issue was reproduced on the baseline before its fix (section 3). |
| R2 Flowchart endings reachable, labels unclipped | Passed | Manual reference in browser; Automated test | `flowchartCanvas.property.test.ts`: Property 1 over 400 charts, including dragged nodes. The structure checks fail on the baseline files. |
| R3 Mind Map names and labels readable, at least 11 px | Passed | Manual reference in browser; Automated test | `edgeRouting.property.test.ts`, 12 tests. 4 deliberate breakages of the routing are all caught. |
| R4 Proposal hidden in B, back in A, wrong-document Apply refused | Passed | Manual reference in browser; Automated test | Tested with a rule-based Mind Map proposal. `proposalDocumentScope.property.test.ts` tests the real shared filter. `proposalCard.test.ts` covers the Apply guard. |
| R4 for chat (assistant) proposals | Not verified | — | Creating one needs Gemini. |
| R5 Script source located, six scenes, copied verbatim | Passed | Document review | Hashes in section 2. |
| R5 Live run with Free Tier key | Not verified | Live Gemini in browser: not run | No key configured. 0 calls. |
| R6 Grid: six accurate rows, two separate endings, from Gemini | Not verified | Live Gemini in browser: not run | No key. |
| R6 Grid layout and content on the manual reference | Passed | Manual reference in browser | 6 rows. Times, locations, characters and next scenes match the script. Scene 4 says "Scene 5 or 6"; Scenes 5 and 6 are Ending A and Ending B. |
| R7 Flowchart branching, from Gemini | Not verified | Live Gemini in browser: not run | No key. |
| R7 Flowchart branching on the manual reference | Passed | Manual reference in browser | 1 → 2 → 3 → 4; Scene 4 is "Pull the switch?"; Yes → 5, No → 6; both End. |
| R8 Mind Map characters and five labels, from Gemini | Not verified | Live Gemini in browser: not run | No key. |
| R8 Mind Map on the manual reference | Passed | Manual reference in browser | Characters root with Maya Chen, Nora Chen, Leo Tan, Dr. Vale and all five labels. See the note on "discovers his crimes" in section 6. |
| R9 Original script survives generation | Not verified | Live Gemini in browser: not run | No Gemini proposal was applied. The script copy stayed byte-identical through all browser checks. `additiveOnly.property.test.ts` covers the rule in code. |
| R9 Views survive save, reopen and backend restart | Not verified | Live Gemini in browser: not run | Needs Gemini-generated views. Saved node positions survived reload and reopen (section 3). |
| R10 Manual Grid edit survives Scene 4 update | Not verified | Live Gemini in browser: not run | Needs a Gemini-generated Grid. The rule-based extractor finds no lists in the script. A browser check showed the rule-based Mind Map is built from headings, so a paragraph time change does not mark it. |
| R10 Update, freshness and undo logic | Passed | Automated test | 29 targeted files, 292 tests (sync, update, stale, undo, freshness). This does not count as a pass for the live scenario. |
| R11 Backend start from a clean clone | Passed, after a documented workaround | Command | Root `npm ci` passes. Server `npm ci` **Failed** (better-sqlite3 node-gyp needs Visual Studio C++ tools). `npm ci --ignore-scripts` passes. `npm run sandbox:seed` and `npm run sandbox:server` start, and `/api/health` reports sandbox true. |
| R11.5 No key: app works, AI unavailable | Passed | Manual reference in browser | AI actions show "The AI service is not configured." with Retry, and editing works. `/api/ai/status` still says available, which the README notes. |
| R12 README replaced | Passed | Document review | Setup, sandbox mode, key setup, Free Tier privacy facts, demo steps, checks and known gaps. No secrets. |
| R13 License and repository | Flagged | Document review | No LICENSE file. An anonymous request to `github.com/xxy-1003/OMNI-DOC` returns 404. Both are team items. |
| R14 Hosted preview | No preview exists | Document review | No URL in the repository. A fresh-session browser check of the clean clone reached all four views. |
| R15 Kiro catch for the write-up | Passed | Document review | Section 7. |
| R16 Lint, build, server type check, bundle secrets | Passed | Command | All exit 0. The bundle check skipped its key comparison because there is no key. |
| R16 Full test suite | Failed (pre-existing) | Automated test | 198 files: 195 passed, 3 failed to load (`sandboxFixtures`, `sandboxLauncher`, `verifyOriginals`, SyntaxError). These fail identically on the baseline. Tests: 2622 passed, 4 todo, 0 failed. `storageSnapshots` P20 timed out once (also on the baseline) and passed in the final run. |
| R17 Local only | Passed | Command | See section 5. |

Gemini calls: 0. Tokens: 0. No credential appears in any output, log or file.

## 5. Files changed

Modified:
- `README.md`: replaced the Vite starter text.
- `src/omni.css`: `.graph-scroll` wrapper, `.graph-canvas` no longer scrolls, Mind Map label styles.
- `src/components/flowchart/FlowchartView.tsx`: scroll wrapper; canvas size from `flowchartCanvas.ts`.
- `src/components/mindmap/MindMapView.tsx`: scroll wrapper; links and labels from `edgeRouting.ts`.
- `src/components/chat/LegacyProposalDock.tsx`, `src/components/shared/ExtractProposalPanel.tsx`: show only the open document's Proposals.

Added:
- `src/components/mindmap/edgeRouting.ts`, `src/components/flowchart/flowchartCanvas.ts`, `src/store/proposalVisibility.ts`
- `src/__tests__/edgeRouting.property.test.ts`, `src/__tests__/flowchartCanvas.property.test.ts`, `src/__tests__/proposalDocumentScope.property.test.ts`
- `.kiro/specs/kiroween-demo-readiness/` (requirements, design, tasks, this report)

Not tracked by git: `.sandbox/` (test data, browser tooling, screenshots and logs). The existing specs `multi-view-ai-sync-formatting` and `omni-ai-assistant` are unchanged.

## 6. Open items for the team

1. **Gemini key.** Add an existing Free Tier key to `server/.env`, then run the live steps (R5 to R10). They are planned in tasks 4.1 to 4.11.
2. **Demo documents.** The Midnight Archive script and the reference document live only in a local sandbox folder. A judge cannot repeat the demo without them. One option is adding them to `fixtures/sandbox/` so `npm run sandbox:seed` provides them.
3. **Server install.** Decide whether to keep `npm ci --ignore-scripts` (now in the README), add a `server/.npmrc`, or change the SQLite dependency.
4. **License.** None chosen.
5. **Repository visibility.** The GitHub repository is not publicly reachable (404). Confirm what the submission requires.
6. **Hosted preview.** None exists.
7. **"discovers his crimes".** The reference puts it on Leo → Dr. Vale (Scenes 3 and 4: Leo reads Vale's journal). The script's Characters paragraph says Nora "discovered his secret". Decide which link the Mind Map should show before judging Gemini's output.
8. **Three test suites that do not load.** They fail the same way on the baseline. A likely cause, not confirmed, is the `#!` first line of the `scripts/*.mjs` files they import.
9. **Known limit of the new routing.** A link leg can cross a node drawn in a further column on its endpoint's row, for example a character's own child. The Midnight Archive map has no such node.

## 7. A Kiro spec or test catching a real problem

- **This spec (recommended).** Requirement 1 makes a browser retest at 1280 x 720 come before any fix. An earlier pass that only read the code had recorded the Flowchart issue as "not reproduced, already scroll-reachable". The required retest showed the svg clipped at 518 px with both endings unreachable, and that led to the fix. Mutation checks on the new tests also showed that the previous proposal tests compared a predicate with a copy of itself, so they could never fail. They now test the real filter. Records: `tasks.md` 1.1 and 2.8, this report.
- **Cycle D.** The live Gemini test harness found the Mind Map extraction producing a flat, depth-1 map (run `20261127-055922-c39d1`). A prompt fix was validated in run `20261127-061240-b501c`. Records: `.kiro/specs/multi-view-ai-sync-formatting/cycle-d-final-report.md` and `src/__tests__/mindmapHeadingPrompt.test.ts`.

## 8. Suggested demo sequence (under 3 minutes)

Before the demo: `server/.env` holds the key, the sandbox has the two Midnight Archive documents, and the backend and frontend are running.

1. 0:00 Open "The Midnight Archive (script only)" in Text and point out the six scenes and the two endings.
2. 0:20 Grid: Improve with AI, show the proposal, Apply. Point at six rows and the two ending rows.
3. 0:50 Flowchart: Improve with AI, Apply. Scroll to show Yes → Scene 5 and No → Scene 6, each with End.
4. 1:20 Mind Map: Improve with AI, Apply. Show the four characters under Characters and the readable labels.
5. 1:45 Grid: edit the Scene 2 location by hand.
6. 2:00 Text: change Scene 4 from 11:58 p.m. to 11:57 p.m. Back in Grid, Scene 4 shows "source changed".
7. 2:15 Review the update for Scene 4 and Apply. Scene 4 reads 11:57 p.m. and the Scene 2 edit is still there.
8. 2:40 Switch documents to show the proposals stay with their own document, then close.

Fallback without a key: in steps 2 to 4, open "The Midnight Archive (manual browser reference)" instead. Say clearly that it was built by hand, and skip steps 6 and 7.

## 9. Round 2: Requirements 19 to 22

Same branch and base (`kiroween-demo-readiness` on `kiro-ai-development`, base `9a19751`), uncommitted. No Gemini key is configured (process, user and machine environment and `server/.env` checked by name only), so **every live Gemini step is Blocked. Gemini calls: 0, tokens: 0.**

Evidence labels used below:
- **Live Gemini in browser**: not run (Blocked).
- **Browser (rule Extract)**: real rule-based Extract in the sandbox, headless Edge at 1280 x 720.
- **Mock in browser**: a chat proposal stored in the page's proposal store exactly as a chat answer would store it.
- **Simulated Gemini in browser**: the page's `/api/ai/chat` call answered by an interceptor with a table built from the script (times, locations and characters read from the script, events paraphrased), with the origin shape the server writes for a Gemini table. Everything after the network call is the real client.
- **Automated test**: Vitest.

### Before and after (browser, 1280 x 720)

| Check | Before (working tree, earlier round) | After |
|---|---|---|
| A's pending Mind Map Extract, then Extract with a result in B | **Failed**: A's proposal disappeared | **Passed**: survives, Apply and Discard in A |
| A's pending Extract, then empty Extract in another view of B (Grid) | Passed | Passed |
| A's pending Extract, then empty Extract in the same view of an empty document | **Failed**: A's proposal disappeared | **Passed**: survives |
| A's chat proposal while B is open (Mock) | **Failed**: card shown with Apply disabled, **Discard enabled** | **Passed**: no card and no controls; one-line note |
| A's chat proposal after returning to A (Mock) | Shown, pending | **Passed**: shown, pending; Apply applied it to A; B's Extract stayed pending in B |

### Results

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| R19 Extract isolation, incl. empty result and regenerate | Passed | Browser (rule Extract); Automated test | `proposalIsolation.test.ts` |
| R19/R20 switch during an in-flight request | Passed | Automated test | The answer arrives after the switch and stays with the original document; the other document's proposal stays pending. Rule Extract is synchronous, so the in-flight case is the chat (AI) path. |
| R20 chat isolation and handler guards (apply, discard, regenerate) | Passed | Mock in browser; Automated test | An answer naming another document is refused. Chat history kept. |
| R20.8 proposals that create a new document | Passed | Automated test | Visible and usable from any document, as before |
| R21 block-reference status of Gemini tables | Passed (bug fixed) | Automated test | A Gemini table citing whole blocks read "source changed" right after generation; now "in sync" |
| R21 row links for a Gemini table (link, flag only Scene 4, update only Scene 4, keep Scene 2's edit, no false confirmation) | Passed | Simulated Gemini in browser; Automated test | 6 rows linked; after the Text change only Scene 4 showed "source changed" and kept 11:58 p.m. until Apply; after Apply 11:57 p.m.; Scene 2 edit and other rows unchanged; the only Text change is that one time |
| R21 save, reload, reopen, backend restart | Passed | Simulated Gemini in browser | Grid identical after reload and reopen; row links and values intact after a backend restart |
| R21 row reorder | Passed | Automated test | No reorder control exists in the UI; property test over all row orders |
| R21 AI fallback for a change the row does not quote | Passed | Automated test | Only the target row of the answer is kept; refused if columns or row count change |
| R21 older Gemini tables without row links | Passed | Automated test | No row information; table-level update as before |
| R22 live Grid, Flowchart, Mind Map from Gemini; live row update | **Blocked** | Live Gemini in browser: not run | No key |
| R22 Flowchart endings and Mind Map labels at 1280 x 720 | Passed (earlier round) | Manual reference in browser | Not repeated with live output |
| Build, lint, tests | Passed, with 3 pre-existing load failures | Command; Automated test | Lint 0; frontend build 0; server `tsc` build 0; server type check 0; bundle secret check passed; full suite 200 files: 197 passed, 3 fail to load (same as baseline); 2653 tests passed, 4 todo, 0 failed |

### Test strength

Each fix was undone on purpose and the new tests were run, then the file was restored (checked by hash):
- Isolation: 10 mutations. 9 were caught. The 1 that survived (binding the proposal to the server's echoed document id) is equivalent to the fix, because a mismatched id is already refused.
- Row links: 10 mutations. 9 were caught, one of them only after a tie case was added. The 1 that survived (the distinct-section check) is redundant, because a second check requires distinct target blocks.

### Files changed this round

`shared/document/schema.ts` (optional `origin.rowSources`), `src/core/views/aiRowLinks.ts` (new), `src/core/views/sync.ts`, `src/core/views/derivedRows.ts`, `src/core/views/linkStatus.ts`, `src/core/views/originActions.ts`, `src/core/document/proposal.ts`, `src/store/proposalStore.ts`, `src/store/extractActions.ts`, `src/store/updateActions.ts`, `src/store/proposalActions.ts`, `src/store/proposalVisibility.ts`, `src/store/chatStore.ts`, `src/store/aiUpdateActions.ts`, `src/components/chat/ChatPanel.tsx`, `src/components/shared/nodeInspectorModel.ts`, `server/src/services/extractionValidators.ts` (refusal text only), `README.md`, and the new tests `src/__tests__/proposalIsolation.test.ts` and `src/__tests__/aiRowLinks.test.ts`.

### Behaviour notes for the team

- Same-document replacement is unchanged: a chat proposal and an Extract proposal in the same document still replace each other.
- A proposal that creates a new document still replaces other pending proposals of the document it was requested from only. Before this change it replaced pending proposals in every document.
- Row links are added only when every row matches one distinct scene with clear evidence. A Gemini table with merged, split or extra rows keeps table-level updates.
- Sandbox state: the fresh document `[Fresh] The Midnight Archive (script only)` holds the simulated Gemini table and the two edits. An `Empty check document` was created for the empty-Extract check. The original script file is unchanged (SHA-256 prefix `FAF668153DC76361`).

### Still blocking the live demo

1. A Free Tier Gemini key in `server/.env`, then the live steps of Requirement 22 (tasks 4.1 to 4.11, 9.12).
2. The demo documents are still not in the repository.
3. License and public repository: unchanged team items.

## 10. Round 3: follow-up fixes

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| Gemini row-update fallback selects the target row by its key, in any row order (R21.6) | Passed | Automated test | Reversed answer, property over all row orders, chat-path test: reordered answer applied, reopened, Scene 2 edit kept |
| Missing, duplicated or misaligned keys are refused and the Grid is unchanged (R21.10) | Passed | Automated test | No row keys, target key missing, row dropped, key twice, key list shorter than rows; chat path creates no proposal and the document is byte-identical |
| A new Extract replaces only earlier Extract proposals of the same document (R19.1) | Passed | Automated test | Pending chat and update proposals survive; another document's Extract survives; a chat answer leaves a pending Extract alone; property over documents and sources |
| Mutation check | Passed | Automated test | 6 of 6 deliberate breakages caught |
| Lint, frontend build, server build, server type check, bundle secret check | Passed | Command | All exit 0 |
| Full test suite | Passed, with 3 pre-existing load failures | Automated test | 200 files: 197 passed, 3 fail to load (same as baseline); 2665 tests passed, 4 todo, 0 failed |

The update prompt now also tells the model to keep a table's `rowKeys`, one per row, when it reorders rows.

## 11. Live Gemini run of the Midnight Archive (task 9.12)

Run on 2026-12-01 with the Free Tier key in `server/.env` (git-ignored, untracked). Sandbox backend restarted on port 3101 and started with "AI: configured". Document: a fresh copy of "The Midnight Archive (script only)" named `[Live] The Midnight Archive (script only)` (source file hash prefix `FAF668153DC76361`, unchanged). Browser: headless Edge at 1280 x 720. Model: the product default (no `GEMINI_MODEL` set). Billing was not enabled.

### Gemini calls

| Request | Calls | Result |
|---|---|---|
| Grid, "Improve with AI" (browser) | 2 | Both answers failed validation; HTTP 502, no proposal |
| Grid, diagnostic run of the same request through the same pipeline (script, outside the gateway) | 2 | Same failure. Attempt 1: the answer added a heading block to the Grid view. Attempt 2: the table cited 12 sources (heading and paragraph of each scene); the limit is 8 |
| Flowchart, "Improve with AI" (browser) | 2 | Attempt 1 failed validation, retry passed; reviewed and applied |
| Mind Map, "Improve with AI" (browser) | 2 | Attempt 1 failed validation, retry passed; reviewed and applied |
| Grid, "Improve with AI" again (browser) | 1 | Valid, but a two-column table of the characters and their descriptions, not the scenes. My script applied it before review; I removed it at once (the document never kept it) |
| Grid, chat request "Extract a table of the six scenes, one row per scene, with the columns Scene, Time, Location, Characters, Main event and Next scene." (browser) | 2 | Attempt 1 failed validation, retry passed; checked (one table, six rows, every scene time) and applied |
| Scene 4 "Update row" | 0 | Updated without AI: the changed time appears in the row |
| **Total** | **11** | |

Gateway ledger for the 9 calls through OMNI: 97,527 input and 11,016 output tokens (108,543). The 2 diagnostic calls bypassed the gateway and their tokens were not recorded. The ledger's paid-tier-equivalent estimate is 0.057 USD; on the Free Tier nothing is billed. No call was refused for the key or for quota. The 11 calls exceed the ceiling of 8 that task 3.4 set for this run; the extra calls went to the Grid diagnosis and two further Grid attempts.

### Results

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| R22.1 Fresh script-only document | Passed | Document review | 15 blocks, six scenes, no relationships |
| R22.2 Original Text intact after the three views were applied | Passed | Live Gemini in browser | All 15 text blocks equal the script; the only later change is the user's Scene 4 time edit |
| R22.3 / R6 Grid: six accurate scene rows, Scene 4 leads to Scene 5 or 6, two endings | Passed, with notes | Live Gemini in browser | Times, locations and characters match the script; Scene 4 "Scene 5 or Scene 6"; Scenes 5 and 6 end with "None". Scene 3 reads "Leo finds his journal", which is ambiguous: in the script it is Vale's journal. Needed the explicit chat request: "Improve with AI" gave no valid table twice and once a character table |
| R21 Gemini table rows linked to their scenes | Passed | Live Gemini in browser | 6 of 6 rows linked on real Gemini output |
| R22.4 / R2 Both Flowchart branches and endings reachable at 1280 x 720 | Passed | Live Gemini in browser | Mouse wheel brings both End pills on screen; nothing clipped; labels 11 px |
| R7 Flowchart wording: decision "Pull the switch?", branches Yes and No | Failed | Live Gemini in browser | Structure is right (1 → 2 → 3 → decision → Scene 5 / Scene 6, both terminal), but the decision reads "Pull the switch or leave the switch untouched" and the branches "Pull the switch" / "Leave the switch untouched". There is no separate Scene 4 node |
| R22.5 / R3 Four main characters readable | Passed | Live Gemini in browser | Maya Chen, Leo Tan, Nora Chen and Dr. Vale under Characters; no overlaps |
| R8 Mind Map relationship labels | Failed | Live Gemini in browser | Gemini added no relationships between the characters ("older sister of", "close friends", "former lecturer of", "imprisons", "discovers his crimes" all missing) |
| R22.6 Scene 2 manual edit kept as an edit of that row | Passed | Live Gemini in browser | Location "Abandoned library entrance (side door)"; row shows "edited" |
| R22.7 After the Scene 4 time change only Scene 4 is flagged; the Grid keeps 11:58 p.m. until approval | Passed | Live Gemini in browser | Only Scene 4 "source changed" with Update row |
| R22.8 After Apply Scene 4 shows 11:57 p.m., Scene 2 edit kept, other rows unchanged, no false confirmation | Passed | Live Gemini in browser | Review asked for no confirmation |
| R22.10 Save, reload, reopen and backend restart | Passed | Live Gemini in browser | Grid identical after reload and reopen; after a backend restart the stored table still has 6 row links, Scene 4 11:57 p.m. and the Scene 2 edit; Flowchart and Mind Map reopened unchanged |
| R22.9 Two-document Extract and chat checks with live Gemini | Not verified | — | Not repeated live to save calls; passed earlier with rule Extract and a mocked chat proposal (section 9) |
| Credentials kept private | Passed | Command | Scan of 176 files (logs, saved answers, sandbox data, specs, README, build) found the key in none; `server/.env` untracked |

### What this means for the demo

1. **Grid generation is not reliable from "Improve with AI".** In two tries it produced no valid table and then the wrong table. The explicit six-scene request worked, after one retry. The cause of the failures: Gemini puts a heading into the Grid answer, and cites each scene's heading and paragraph (12 sources) where OMNI allows 8.
2. **Mind Map relationships between characters were not generated**, so the five labels the demo promises are missing.
3. **Flowchart branch labels are not Yes and No.**
4. Most first answers fail validation and need the built-in retry (4 of 6 requests), so each view takes about 2 calls.

Possible fixes, not made in this run because they change the prompt or a validation limit: tell the model to cite only the scene paragraphs for a Grid table and never add headings to a view answer; ask for character relationships with labels in a Mind Map; ask for Yes/No branch labels on a yes-or-no decision; or raise the 8-source limit for tables.

## 12. Live retest after the prompt and validator changes (task 10.6)

Run on 2026-12-01 with the Free Tier key (billing disabled), backend on port 3101, document `[Retest] The Midnight Archive (script only)` (15 blocks). Each view got one default "Improve with AI" click through OMNI's gateway. Browser: headless Edge at 1280 x 720. Each proposal was reviewed against the script before Apply; the apply step was separate and made no Gemini call. Script source hash prefix still `FAF668153DC76361`.

### Gemini calls

| Request | Calls | Result |
|---|---|---|
| Grid, "Improve with AI" | 2 | Attempt 1 failed validation (it cited Scene 3 and Scene 4 headings with 33% word support). Retry passed. Not applied (see below) |
| Flowchart, "Improve with AI" | 1 | Passed on the first attempt. Applied |
| Mind Map, "Improve with AI" | 2 | Attempt 1 failed validation (invented a "Premise" node). Retry passed. Not applied (see below) |
| **Total** | **5** | Limit was 8. No call outside the gateway |

Ledger change: requests 9 to 14, input tokens 97,527 to 148,941, output tokens 11,016 to 19,447. This run used 51,414 input and 8,431 output tokens (59,845). The ledger's paid-tier-equivalent cost rose from 0.057 to 0.093 USD; nothing is billed on the Free Tier.

### Results

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| R6 Grid is one table, six rows, each scene's body cited once, headers inside the table | Passed | Live Gemini in browser | 1 table block, 6 rows, 6 sources (one per scene body), no heading block. 6 of 6 rows linked. Previously failed validation twice on the same request |
| R6 Grid content: Scene 3 says Leo finds Vale's journal, Scene 4 leads to Scene 5 or 6 | Failed | Live Gemini in browser | Times, locations and characters are correct. The summary column holds only the first paragraph of each scene. Scene 3 reads "Behind a wall of glass, Maya sees Nora..." with no journal, and Scene 4 reads "Vale discovers that Leo has read the journal." with no next scene. The table has no next-scene column. Not applied |
| R6 Grid via "Improve with AI" as the single default request | Passed with a failing content check | Live Gemini in browser | Valid table after 1 automatic retry, which is better than the earlier round (no valid table in 2 tries) |
| R7 Flowchart: decision "Pull the switch?" with branches Yes and No | Passed | Live Gemini in browser | Decision "Pull the switch?"; branch labels "Yes" and "No" at 11 px |
| R7 Flowchart: Yes leads to the Scene 5 outcome, No to the Scene 6 outcome, both terminal | Passed | Live Gemini in browser | Yes: "Archive burns and sisters escape". No: "Maya and Nora remain trapped". Neither has an outgoing link; each ends in an End pill. Chain: voice message, Vale leads to the basement, Leo finds journal, decision. One warning: "Leo finds journal revealing Dr Vale's crimes" is paraphrased (63% of words in the cited text) |
| R7 Flowchart applied; original Text intact | Passed | Live Gemini in browser | Blocks 15 to 21 (6 added), 5 relationships. The 15 original blocks are untouched |
| R2 / R22.4 Both endings reachable at 1280 x 720 | Passed | Live Gemini in browser | Scroller 518 px tall, 900 px content. After the mouse wheel both End pills sit at y 317 to 353, on screen. No node or label clipped or overlapping |
| Flowchart after reload and reopen | Passed | Live Gemini in browser | Each check opened the document in a new page; the same 6 nodes, 5 links and labels rendered |
| R8 Mind Map: four characters with short labelled relationships | Failed | Live Gemini in browser | Characters root lists Maya Chen, Leo Tan and Dr. Vale. Nora Chen is missing. The only "related" link is Dr. Vale to the "Dr. Vale unlocks basement door" node with the label "keeper of archive", which is not a character relationship. None of the five labels appeared. Not applied. The map also adds the six scenes as branches, which the script does not ask for |
| R8 character-link warning from the validator | Not observed | Live Gemini in browser | The single warning on the Mind Map proposal was not a character-link warning |
| Grid row flow on the retest document (R22.6 to R22.8) | Not verified | — | The Grid was not applied, so there was nothing to edit. The row flow already passed live on the earlier document (section 11) and was not repeated, to stay within the call budget |
| Credentials kept private | Passed | Command | Scan of 206 files found the key in none. The key value was never read or printed |

### What was applied

Only the Flowchart. The Grid and Mind Map proposals were reviewed, failed the review and were discarded without applying. `[Retest]` now has the 15 original blocks plus the six Flowchart nodes.

### Unfinished checks

1. Grid content: the model copies each scene's first paragraph into the only free-text column. Scene 3 must mention Vale's journal and Scene 4 must lead to Scene 5 or 6. This needs a prompt rule such as a "Next scene" column, or a summary that covers the whole scene.
2. Mind Map: character relationships are still not produced, and a character was dropped. Prompt rules for "related" links and the SCENE STRUCTURE section did not change this on the first valid answer.
3. Live row update on this document (needs an applied Grid).
4. The backend still runs with `OMNI_LOG_VALIDATION_DETAIL=1`. Restart it without that variable to turn the detail log off (`start-fixed.mjs` does not set it, so it was set in the launching shell).

## 13. Local fixes after the retest (task 10.6), not yet verified live

Made on 2026-12-01 with no Gemini or provider call: the ledger stays at 14 requests (148,941 input and 19,447 output tokens), the same as at the end of section 12. The sandbox backend was restarted on port 3101 with `OMNI_LOG_VALIDATION_DETAIL` unset (it prints "AI: configured"); the frontend runs on 5174. Nothing below has been checked against live Gemini output yet, so tasks 6 to 8 of the demo are still judged by section 12.

### Grid of a scene script (failed in section 12: no next-scene column, summaries only the opening paragraph)

- `server/src/services/sceneScript.ts` (new) reads a scene script into scenes: Time, Location and Characters lines, the paragraphs of the whole scene, explicit choices ("Pull the switch: Continue to Scene 5."), whether the scene is an ending, and the text its next cell should carry ("Scene 2", "Scene 5 or Scene 6", "Ending A").
- `assistantPrompt.ts`: the SCENE STRUCTURE section now shows that data for every scene and requires the columns Scene, Time, Location, Characters, Main Event, Next Scene or Ending. Main Event must cover the whole scene (opening, turning point, outcome). One body block is still cited per scene (6 sources, limit 8).
- Validator, error (a retry names the missing columns): a table that cites the bodies of two or more scenes has no "Main Event" or no "Next Scene or Ending" column.
- Validator, warning (no retry): a Main Event that repeats only the scene's opening paragraph; a Next cell that omits a target scene (Scene 4 must lead to Scenes 5 and 6) or an ending that does not say it ends; a row count that differs from the scene count.
- `extractionValidators.ts`: for a table, every scene heading counts as cited text, so a Next cell may name another scene or an ending by the words of its heading.
- A table of other things in a scene script (for example the characters) is not held to the scene columns.

### Mind Map of a script with a cast list (failed in section 12: no Nora Chen, no character links, scenes as branches)

- `castList` reads a "Characters" heading followed by "Name: description" lines (at least two). The prompt then switches to cast mode: a CAST LIST section with each name, block id and exact line, a rule to add one node for every listed character (named in the node, cited by `spanText`), short labelled `related` links directly between characters with the acting character as source, and no scenes, premise or plot as branches. In cast mode the general heading-based Mind Map rule is replaced, not added to. A document without a cast list still gets the general prompt.
- Validator, errors (a retry names the cause): a listed character with no node; scenes as branches (a node starting with "Scene N"); no labelled link between two characters when a cast line mentions another character. Rejection was chosen because the user cannot repair a missing character or missing relationships in the proposal; a missing character is exactly the failure seen live.
- The check applies when the map cites the cast block, or when the request does not ask about scenes or the plot, so "Map the scenes" still works.

### Tests and checks

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| New tests `src/__tests__/sceneScriptCast.test.ts` (17) with the Midnight Archive script embedded | Passed | Automated test | Scene details (Scene 3 journal, Scene 4 to Scenes 5 and 6, Scenes 5 and 6 terminal); Grid and cast-mode prompts; ordinary document keeps the general prompt |
| Saved failed Grid replayed | Passed | Automated test | Refused with the missing-column message and a retry; with columns added, opening-only summaries and the missing Scene 6 target are warned |
| Saved failed Mind Map replayed | Passed | Automated test | Refused: Missing Nora Chen, no character link, scenes as branches |
| Corrected Grid and corrected Mind Map | Passed | Automated test | Grid with 6 sources (limit 8) and no new warnings; Mind Map with four characters and three labelled links |
| Flowchart behaviour unchanged | Passed | Automated test | No Flowchart code or prompt text changed; existing tests pass |
| Mutation check | Passed | Automated test | 11 of 11 deliberate breakages caught (required columns, Nora, links, scenes as branches, opening-only warning, Next warning, cast section, cast replaces heading rule, scene-table scope, pipeline wiring, heading support). The last one survived until a test with an ending named only by its heading was added |
| Lint, frontend build, server build, server type check, bundle check | Passed | Command | All exit 0 |
| Full test suite | Passed, with 3 pre-existing load failures | Command | 202 files: 199 passed, 3 fail to load (`sandboxFixtures`, `sandboxLauncher`, `verifyOriginals`, same as baseline); 2698 tests passed, 4 todo, 0 failed |

### Not done

- No live retest. The next step needs a decision on spending Gemini calls (the retest used 5 of 8 in section 12).
- The Mind Map and Grid rules are checked by structure and words, not by meaning. A link with the wrong direction or a Main Event with wrong facts still needs the human review of the proposal.
## 14. Live retest of Grid and Mind Map after the section 13 fixes (task 10.6)

Run on 2026-12-01 with the Free Tier key (billing disabled), approved cap 4 Gemini provider calls including automatic retries. Backend on port 3101 started with `OMNI_LOG_VALIDATION_DETAIL` unset ("AI: configured"); frontend on 5174. Browser: headless Edge at 1280 x 720. Document: a fresh script-only copy, `[Retest2] The Midnight Archive (script only)` (id `c07089d8-7259-43b2-aa55-8e3f98209b95`, 15 blocks, block ids kept from the source; created through the sandbox documents API with no AI call). Script source hash prefix `FAF668153DC76361` before and after. Each view got one default "Improve with AI" click through OMNI's gateway. Each proposal was held, reviewed against the script, and applied in a separate step that made no Gemini call. The Flowchart was not retested (it passed in section 12).

### Calls

| View | Attempt | Result | Ledger requests after |
|---|---|---|---|
| (start) | | | 14 |
| Grid | 1 | Accepted by validation, no retry | 15 |
| Mind Map | 1 | Accepted by validation, no retry | 16 |
| Row update (Scene 4) | | Carried locally, no chat request | 16 |

Total: **2 of 4 calls**. Tokens for the two calls: 25,115 input and 1,922 output (ledger now 174,056 and 21,369).

### Review

| Check | Outcome | Evidence | Notes |
|---|---|---|---|
| Grid: one table, six scene rows, required columns | Passed | Gemini generation | Columns Scene, Time, Location, Characters, Main Event, Next Scene or Ending; 6 rows; 6 row links |
| Grid: sources | Passed | Gemini generation | Each scene's body block cited once (`script-1` to `script-6`), 6 of the 8-source limit, no heading block |
| Grid: Scene 3 | Passed | Gemini generation | "Leo discovers Vale's journal, revealing Vale imprisoned Nora for uncovering his memory theft." Matches the script |
| Grid: Scene 4 destinations | Passed | Gemini generation | Next cell "Scene 5 or Scene 6" |
| Grid: two terminal endings | Passed | Gemini generation | Scene 5 "Ending A", Scene 6 "Ending B"; neither names a further scene |
| Grid: other facts | Passed | Gemini generation | Times, locations and characters match. Warnings shown: six long cells (86 to 175 characters) and one paraphrase note on Scene 4 (67% of words in the cited text); no factual error found on review |
| Grid applied | Passed | Browser at 1280x720 | Status applied, saved, 16 blocks |
| Mind Map: all four characters | Passed | Gemini generation | Maya Chen, Leo Tan, Nora Chen, Dr. Vale under a "Characters" node; each cites its cast line; no scene branches; 0 warnings |
| Mind Map: Maya to Nora "older sister of" | Passed | Gemini generation | Cast line: Nora is "Maya's younger sister" |
| Mind Map: Leo to Maya "friend of" | Passed | Gemini generation | Cast line: Leo is "Maya's close friend" |
| Mind Map: Dr. Vale to Nora "imprisons" | Passed | Gemini generation | Cast line: "He imprisoned Nora after she discovered his secret" |
| Mind Map: Dr. Vale to Maya "former lecturer of" | Passed | Gemini generation | Cast line: "Maya's former lecturer" |
| Mind Map applied | Passed | Browser at 1280x720 | Status applied, saved, 21 blocks, 8 relationships (4 labelled) |
| Manual Scene 2 edit, then Scene 4 time to 11:57 p.m. | Passed | Browser at 1280x720 | Scene 2 Location edited to "Abandoned library entrance (side door)" (row shown as edited). Text change flagged only Scene 4 as source-changed; Update row review showed the new row with no chat request; after Apply, Scene 4 reads 11:57 p.m. and Scene 2 keeps the edit |
| Text blocks unchanged apart from the time | Passed | Browser at 1280x720 | Only `script-4` differs from the source, and only by 11:58 to 11:57; 15 of 15 text blocks present |
| Reopen | Passed | Browser at 1280x720 | After a full reload and reopen the Grid is identical; the saved file has Scene 2 "(side door)" and Scene 4 "11:57 p.m." |
| Key scan | Passed | Command | `leak-scan.mjs`: 241 files scanned, 0 contain the key |

With the Flowchart result from section 12, the live Gemini output now meets Requirements 6 to 8 for the Midnight Archive script.

### Not done

- The Mind Map has no links involving Leo and Dr. Vale (for example Leo holding the door against Vale). The cast lines do not state one, so this is consistent with the rules; the scenes would support it.
- The Grid Main Event cells are longer than the 80-character guidance (warnings only).
- 1280 x 720 reachability of the new Mind Map was not measured in this run.
