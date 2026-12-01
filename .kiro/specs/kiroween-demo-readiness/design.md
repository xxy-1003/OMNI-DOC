# Design Document

## Overview

This design makes OMNI-DOC demonstrable at Kiroween: one writer workflow (script to Grid, Flowchart and Mind Map, then a source edit that updates one view without losing a manual edit elsewhere), proven live against Gemini where possible, with a verification-first process for three specific browser issues, and a judge-handoff package (README, license/visibility flags, hosted-preview check, build/lint/test status, one concrete Kiro catch).

The spec reuses, and does not redefine, the behaviour already specified by `.kiro/specs/multi-view-ai-sync-formatting` (Source/Derived block, Proposal, Freshness snapshot, Stale Proposal, Empty view, NR1–NR15) and `.kiro/specs/omni-ai-assistant`. Those two spec folders are read-only inputs here (Requirement 15.1) — this design cites their requirement IDs (e.g. "NR5.8") instead of re-stating the rule, and implementation tasks built from this design touch only the files those specs already touch for the behaviour in question.

Baseline inspected for this design: branch `kiro-ai-development`, commit `9a19751`. Browser findings were gathered in headless Edge at 1280×720 against an unmodified copy of that commit. Findings below name exact files, functions and line ranges as they exist on that commit.

### Scope boundary

This spec does not change `.kiro/specs/multi-view-ai-sync-formatting/*` or `.kiro/specs/omni-ai-assistant/*` (Requirement 15.1). It does not commit, push, deploy or change repository visibility (Requirement 17). It does not choose a license or edit hosted infrastructure (Requirement 13.4, 14.4).

## Research summary: what the real code does today

### Browser evidence method

All three retests below were run in headless Microsoft Edge at exactly 1280×720 through the DevTools protocol, against the unmodified baseline (a copy of commit `9a19751` whose 439 tracked source files were verified identical by git blob hash), on an isolated Sandbox_Server (port 3201, sandbox data root holding verbatim copies of "The Midnight Archive (script only)" and "The Midnight Archive (manual browser reference)"). An earlier draft of this design, based on reading the code only, concluded that the Flowchart issue did not reproduce. That conclusion was wrong and is replaced by the evidence below.

### 1. Flowchart endings are not reachable at 1280×720 (Requirement 2) — REPRODUCED

**Files:** `src/components/flowchart/FlowchartView.tsx`, `src/omni.css` (`.graph-canvas`, `.app-main`), `src/core/layout/layers.ts`.

**Evidence (manual browser reference document):**
- The `<svg class="graph-canvas">` has `width="1200"` and `height="900"` attributes but renders 518 px tall (screen y 117 to 635).
- Its ancestors: the svg itself is `flex: 1 1 0%` with `overflow: auto` (clientHeight 518 = scrollHeight 518, so it does not scroll); `.flowchart-view`; `main.app-main` (`overflow: auto`, clientHeight 657 = scrollHeight 657, so no vertical scroll); `.app-body` and `.app-shell` (`overflow: hidden`).
- Both End terminal pills sit at screen y 699 to 735 and Scenes 5 and 6 at SVG y 534, below the 518 px the svg renders. After a programmatic scroll and after six real mouse-wheel events the endings stay off-screen.
- Branch labels "Yes" and "No" render at 10 px.

**Root cause:** the rule `.graph-canvas { flex: 1; overflow: auto; }` is applied to the `<svg>` element itself. An SVG element is not a scroll container, so flex layout shrinks it to the available height and clips everything below, and nothing can scroll to the clipped content. The same rule is shared by the Mind Map.

**Fix design:** in both `FlowchartView.tsx` and `MindMapView.tsx`, wrap the `<svg>` in a new `<div className="graph-scroll">` with `flex: 1 1 0; min-height: 0; overflow: auto`, and change `.graph-canvas` to keep its natural size (`flex: none`, no `overflow`). Drag code uses `clientX`/`clientY` deltas only, so scrolling does not affect drag math. Node positions, saved or automatic, are not changed. The Flowchart branch-label font size is raised to at least 11 px as part of the same CSS change.

The earlier idea of adding `endTerminalMargin` to `layoutLayers()` is dropped: the browser showed that the svg's own box (1200×900) already contains every node and terminal, so the geometry is correct and only the container is wrong.

### 2. Mind Map names and labels are not readable (Requirement 3) — REPRODUCED

**Files:** `src/components/mindmap/MindMapView.tsx` (`edgePath()`, relationship-label rendering), `src/components/mindmap/mindmapModel.ts`, `src/core/layout/tree.ts`, `src/omni.css`.

**Evidence (Midnight Archive documents):**
- The four characters are stacked in one column (x 244, y 24/102/180/258, each 150×60) under "Characters".
- Cross-links between siblings are drawn by `edgePath()` as a quadratic curve between node **centres** (the branch for `tgt.x < src.x + NODE_W`), so the lines and arrowheads pass through the middle siblings' names.
- The label "close friends" overlapped the Nora Chen box and "imprisons" overlapped the Leo Tan box. Labels render at 10 px.
- A first fix, `edgeLabelPlacement.ts` (nudging labels off nodes), was tested in the browser on the working tree and **failed**. It moved "close friends" to SVG y −5 (clipped off the top) and "imprisons" below Dr. Vale, detached from its link, while the links still crossed the names. The label was never the main problem: the link geometry is. That module is removed and replaced by the routing design in Components.

The node labels themselves (`MM_LABEL_CHARS = 20`, full text in `<title>` and in selection) are not the cause and are unchanged.

### 3. A Pending_Proposal leaks across a document switch (Requirement 4) — REPRODUCED, fix verified

**Files:** `src/components/chat/LegacyProposalDock.tsx`, `src/components/shared/ExtractProposalPanel.tsx`, `src/components/chat/ProposalCard.tsx`, `src/store/proposalStore.ts`.

**Evidence on the baseline:** a rule-based Mind Map Extract in Document A (script only) produced a pending proposal card with Apply and Discard. After switching to Document B (manual reference), the same card was visible in B's Mind Map with Apply disabled (the wrong-document guard works) but **Discard enabled**, so B's user could discard A's proposal. B's Text, Grid and Flowchart showed no card. Switching back to A showed the card with Apply and Discard enabled.

**Fix (working tree, verified):** a `documentId` filter in `LegacyProposalDock.tsx` and `ExtractProposalPanel.tsx`; the `ProposalCard` apply guard is untouched. Browser retest of the fix: the card is hidden in all four of B's views and returns in A with Apply and Discard enabled. This fix is marked **verified**. The proposal store, `proposalActions`, and `proposalFreshness.ts` are unchanged; `documentStore.openDocument()` never touches `proposalStore`, so the proposal returns intact on switch back.

### Manually saved node positions survive drag and reopen

Already implemented and covered by existing tests, not a reported issue, but required as a regression check (design requirement 1, "must survive"): `setNodePositionStore` (`documentStore.ts`, called from both `FlowchartView.tsx` and `MindMapView.tsx` on pointer-up after a real drag) persists into `document.views.flowchart.nodePositions` / `document.views.mindMap.nodePositions`, which round-trip through save/load like any other document field (`mindMapLayout.test.ts` line ~161 "saves only the dragged node and uses it over the layout"; `flowchartLayout.test.ts` has an equivalent). This design treats it as an automated-test-covered regression gate (Requirement 16.2), re-run as part of the regression suite, plus one manual browser confirmation (drag an ending node, save, reload the page, confirm position retained) as a cheap extra check given it is named explicitly in the task.

### 4. Extract proposals are not isolated per document (Requirement 19) — REPRODUCED

**Files:** `src/store/proposalStore.ts`, `src/store/extractActions.ts`, `src/store/updateActions.ts`, `src/store/proposalVisibility.ts`.

**Browser repro (headless Edge, 1280×720, working tree on `kiro-ai-development`, base `9a19751`):**
- Document A has a pending rule Mind Map Extract proposal. Running Extract in document B (Mind Map) with a result makes A's proposal disappear.
- Extract with no result in B's Grid (a different view) leaves A's proposal alone.
- Extract with no result in an empty document C's Mind Map (the same view) makes A's proposal disappear.

**Code trace:**
- `proposalStore.add()` discards every pending or stale proposal in the store, whatever its `documentId`.
- `discardPending(note, filter)` takes any filter, so callers decide the scope.
- `runExtraction` handles an empty result by calling `discardPending` filtered only by source extractor and `targetView`. It has no document filter.
- Rule extraction is synchronous. The only in-flight case is the AI path ("Improve with AI"), which sends a chat request.
- `regenerateExtraction` and `regenerateUpdate` (`updateActions.ts`) re-run against whatever document is open.

### 5. Chat proposals are not isolated per document (Requirement 20) — traced in code

**Files:** `src/store/chatStore.ts`, `src/components/chat/ChatPanel.tsx`, `src/store/proposalActions.ts`, `src/store/proposalVisibility.ts`.

- `startRequest` discards all pending assistant proposals in all documents.
- `receiveResponse` sets `documentId` from the server echo (`response.documentId`) and `baseDocument` from the request. The two can differ, and nothing checks it.
- `applyProposal` and `discardProposal` in `chatStore` have no document guard. `applyProposalAction` refuses another document only for kind `"changes"`.
- `ChatPanel.tsx` renders a `ProposalCard` for every message that has a `proposalId`. `ProposalCardView` already disables Apply for another document, but Discard stays enabled.
- Regenerate is `retry(requestMessageId)`. It re-sends the request against the open document.
- The earlier local change (`proposalVisibility.ts`, used by `LegacyProposalDock` and `ExtractProposalPanel`) filters by document. It also hides proposals of kind `"new-document"` in other documents. That changed behaviour that existed before, and it is undone for that kind (see Components, section 8).

### 6. Gemini-built Grid tables have no row links (Requirement 21) — traced in code

**Files:** `src/core/views/derivedRows.ts`, `src/core/views/sync.ts` (`planTable`), `src/core/views/linkStatus.ts`, `src/core/views/originActions.ts`, `src/core/document/proposal.ts` (`collectViewContentTouches`), `src/store/updateActions.ts` (`blockInfo`), `server/src/services/extractionValidators.ts` (`withOrigin`).

- Row status and "Update row" exist only for rule tables. `derivedRows.ts` requires `origin.method === "rule"` and `origin.rowRefs`, and `planTable` follows the same split.
- AI tables (`origin.method === "ai"`) come from `withOrigin` on the server. They have no row keys and no row links. `generatedHash` is the hash of the content. Updates are table-level through `chatStore.requestUpdate`.
- `blockInfo` in `updateActions.ts` sets `needsConfirmation` for any table whose whole content is edited. `collectViewContentTouches` marks an `updateBlock` on an `"edited"` table as touching edited content. Result: a manual edit in Scene 2 forces a confirmation for a Scene 4 update.
- **Latent bug.** The server stores AI block refs as `{kind:"block", text: <full block text>, aligned: <full block text>}`. `refState` in `linkStatus.ts` compares `contentHash(source.content) === ref.aligned`. Rule refs store a hash, so the comparison works for them. An AI block ref can never match, so the block reads "source changed" right after generation. `originActions.ts` has the same comparison.

### 7. Live Gemini is not available on this machine (Requirement 22)

No Gemini key is configured (variable names were checked, values were not read). The live steps of Requirement 22 are therefore **Blocked** (Requirement 22.11, 5.9). Note: the Outcome definition in the requirements records a credential or quota cause as Blocked and never as Not verified. Where earlier sections of this design say "Not verified" for a missing credential, the requirements glossary wins and the report uses Blocked.

## Architecture

```mermaid
flowchart TB
    subgraph Verify["1. Retest-before-fix (Req 1-4)"]
        R1["Reproduction_Retest\nat 1280x720"] -->|reproduces| F1["Minimal code fix"]
        R1 -->|does not reproduce| N1["Record 'not reproduced'\nno code change"]
        F1 --> R2["Repeat same retest"]
        F1 --> T1["Add/update automated test\n(fails before, passes after)"]
    end

    subgraph Demo["2. Midnight Archive demo run (Req 5-10)"]
        S0["Copy source JSON into\nfresh sandbox document"] --> SB["Sandbox_Server\n(scripts/sandbox.mjs server)"]
        SB --> GC["Gemini calls via AI gateway\n(budget + stop rules)"]
        GC --> PG["Grid Proposal"] & PF["Flowchart Proposal"] & PM["Mind Map Proposal"]
        PG --> AP1["Review, then Apply"]
        PF --> AP1
        PM --> AP1
        AP1 --> SY["Sync scenario:\nScene 4 time edit +\nmanual edit elsewhere"]
    end

    subgraph Report["3. Demo_Report (Req 18)"]
        OUT["Outcome: Passed/Failed/Not verified"]
        EV["Evidence: Live Gemini / Manual ref / Automated test"]
        TBL["Table: Check, Outcome, Evidence, Notes"]
    end

    subgraph Handoff["4. Judge handoff (Req 11-15)"]
        CS["Clean-setup backend start test"]
        RM["README replacement"]
        LIC["License + visibility flags"]
        HP["Hosted preview check"]
        KC["One concrete Kiro catch"]
    end

    Verify --> Report
    Demo --> Report
    Handoff --> Report
```

### Why this shape

- Verification-first (Requirement 1) gates every browser-issue fix, so the architecture puts the retest as a hard predecessor of any code change — the task list built from this design enforces that ordering, it is not just a convention.
- The demo run is isolated from both the real data directory and the two specs' protected ids by reusing the existing sandbox guard (`scripts/sandbox.mjs`, `assertSafeRoot`), not by inventing new isolation.
- Reporting is a separate concern from both verification and the demo run: Outcome/Evidence/Notes are recorded uniformly regardless of which activity produced them (Requirement 18), so the report structure is one small shared scheme, described once (§ Outcome/Evidence scheme) and reused by every check.

## Components and Interfaces

### 1. Retest records (Requirement 1)

No new runtime component. A **retest record** is a structured note (table row) produced by hand-driving the browser at a 1280×720 window and writing down: steps, observed result, reproduced yes/no. It is not code; it is an artifact captured directly into the Demo_Report (and, for traceability, mirrored into a short "Reproduction retests" section of the report, see § Testing Strategy). Each of the three issues (Flowchart endings, Mind Map labels, proposal document-switch) gets exactly one retest record before any file under `src/` is touched for that issue.

### 2. Scroll container for graph canvases (Requirement 2)

```tsx
// FlowchartView.tsx and MindMapView.tsx
<div className="graph-scroll">
  <svg className="graph-canvas" width={canvasW} height={canvasH} ...>...</svg>
</div>
```
```css
.graph-scroll { flex: 1 1 0; min-height: 0; overflow: auto; }
.graph-canvas { flex: none; /* no overflow: an svg is not a scroll container */ }
```
No change to `layoutLayers()`. The svg keeps its natural size, so the scroll container's scrollable extent covers it and both endings can be reached by scrolling.

### 3. Mind Map sibling-link routing (Requirement 3)

`src/components/mindmap/edgeLabelPlacement.ts` (the failed first fix) is removed. A new pure module, with no DOM, store or React dependency, replaces it:

```ts
// src/components/mindmap/edgeRouting.ts
export interface RouteNode { id: string; x: number; y: number; width: number; height: number }
export interface RouteEdge { id: string; source: string; target: string; label?: string }
export interface RoutedEdge {
  id: string;
  kind: "bracket" | "curve";          // curve = existing edgePath() and midpoint label
  path?: string;                       // SVG path for brackets
  laneX?: number;
  label?: { x: number; y: number; width: number; height: number; text: string }; // text-anchor start
}
export function routeEdges(
  nodes: ReadonlyArray<RouteNode>,
  edges: ReadonlyArray<RouteEdge>,
  options?: { fontSize?: number }      // default 12
): { edges: RoutedEdge[]; width: number };  // width = extra SVG width needed for lanes and labels
```

**Which edges are bracketed.** An edge whose two endpoint nodes overlap horizontally (same column, `|src.x − tgt.x| < NODE_W`) is drawn as a rounded bracket: leave the source's right edge at its centre y, run right to a vertical lane x, run vertically to the target's centre y, and enter the target's right edge, so the arrowhead points into the target. Other edges keep the existing curves and midpoint labels.

**Lane x.** For each bracketed edge, lane x = the maximum of:
- the right edge of every node whose box intersects the edge's vertical band, plus 24;
- for every already-routed edge whose vertical span overlaps, that edge's lane x plus its label width plus 18.

Edges are processed shortest span first, then by id. This makes the result deterministic and nests inner brackets inside outer ones.

**Label.** The label sits just right of its own vertical segment (`text-anchor: start`, `x = lane + 6`), at the span midpoint. The y is searched in small steps within the span, kept 2 px inside it, to avoid every other edge's horizontal legs and every other label. Label width is estimated as `characters × 0.62 × fontSize + 8`. Labels render at 12 px (above the 11 px floor of Requirement 3.3).

**Canvas.** `MindMapView.tsx` grows the SVG width by `width` so lanes and labels are inside the svg. Node positions, saved or automatic, are never changed, so manually placed nodes are preserved on reopen.

**Known limitation.** A bracket's horizontal leg can cross a node placed in a further column at the endpoint's row. This does not occur in the Midnight Archive document. It is documented in the module header and the Demo_Report.

### 4. Document-scoped proposal visibility (Requirement 4) — verified

No new store or type. Two existing `useMemo` filters gained one clause each, and this change is browser-verified:

```ts
// LegacyProposalDock.tsx
.filter((p) => p && p.documentId === openDocumentId && ...existing predicates)
// ExtractProposalPanel.tsx
.filter((p) => p && p.documentId === documentId && ...existing predicates)
```
`ProposalCardView`'s `otherDocument` Apply disablement is untouched and remains the defence-in-depth guard for any surface that reaches a `ProposalCard` by another path (such as chat).

### 5. Extract isolation per document (Requirement 19)

Each change is small and keeps same-document behaviour as it is today.

- `proposalStore.add(p)` replaces only pending and stale proposals whose `documentId` equals `p.documentId` AND whose replacement group equals that of `p` (`replacementGroup`: extractor, assistant, update, legacy = legacy-edit + legacy-generate). A new Extract therefore replaces only earlier Extract proposals of that document (of any view, as before), and pending chat, update and legacy proposals survive it (19.1). A new chat proposal likewise leaves a pending Extract proposal alone (20.4). Proposals of other documents keep their status and position.
- `runExtraction`, on an empty result, calls `discardPending` with a filter on source extractor, `targetView` **and** `documentId` of the document that started the extraction (19.3).
- `regenerateExtraction` and `regenerateUpdate` return early without changing any proposal when the open document is not the proposal's document (19.5).
- AI extraction in flight: the proposal is bound to the document of the request, not to the document open when the answer arrives (19.4). The binding is done in `chatStore.receiveResponse` (section 6).

### 6. Chat isolation per document (Requirement 20)

```ts
// src/store/chatStore.ts (shape of the new and changed actions)
applyProposal(proposalId): boolean        // refuses if document-bound and document not open
discardProposal(proposalId): boolean      // same guard
regenerateProposal(proposalId): boolean   // new; same guard, then calls retry(requestMessageId)
startRequest(...)                         // discards pending assistant proposals of the request's document only
receiveResponse(response, request)        // binds documentId = request.baseDocument.id
```

- **Document-bound** means kind `"changes"`. A proposal that creates a new document is not document-bound (see section 8).
- **Guard.** If the proposal is document-bound and `proposal.documentId !== openDocumentId`, the action returns false and changes no store and no document (20.3). `proposalActions.discardProposal` applies the same rule and returns false.
- **Card visibility.** `ChatPanel.tsx` does not render the `ProposalCard`, or any Apply, Discard or Regenerate control, for a document-bound proposal of another document. It shows a one-line note without controls instead. The proposal status (pending or stale) lives in the store and is not touched, so the same card renders again, with its status, when the user returns to its document (20.1, 20.2).
- **Binding the response.** `receiveResponse` sets `documentId` from `request.baseDocument.id`. If `response.documentId` is present and differs, the response is refused: the chat shows an error message, no proposal is created and no document changes (20.5, 20.6).
- **Chat history.** Messages are never removed when a proposal is hidden, discarded or refused (20.7).

### 7. Row links for AI-built Grid tables (Requirement 21)

New pure module `src/core/views/aiRowLinks.ts` (no DOM, no store). It adds three functions and extends two existing ones.

```mermaid
flowchart LR
    GP["Gemini Grid proposal<br/>(AI table, no row links)"] --> LK["linkAiTableRows"]
    LK -->|all rows matched to distinct blocks| WL["table with rowKeys + origin.rowSources"]
    LK -->|any row unmatched or ambiguous| NL["table unchanged (table-level behaviour)"]
    WL --> ST["aiRowStatuses<br/>(per row key)"]
    ST -->|source changed| UR["Update row"]
    UR --> PA["planAiRow<br/>(local, no AI)"]
    PA -->|changed text found in the row's cells| RP["RuleUpdatePlan for target row"]
    PA -->|not found| AI["requestUpdate([tableId], {rowKey})"]
    AI --> RT["restrictTableUpdateToRow"]
    RT --> RP2["Proposal: target row only"]
```

**`linkAiTableRows(block, doc)`** runs for an AI table with canonical content and no row links.
1. *Sections.* Each heading block plus the non-heading source blocks that follow it, up to the next heading.
2. *Evidence* for a (row, section) pair is the number of distinct row cells found in the section text, plus 1 when a cell is an integer N and the section heading starts with "Scene N". Cells are trimmed, at least 3 characters long, and compared after case and whitespace normalisation.
3. *Acceptance (21.2).* A row's best section needs evidence of at least 2 and strictly more than every other section. The best sections of all rows must be distinct. If any row fails, the function returns the block unchanged and stores no links (21.3).
4. *Link target.* The non-heading block of the section that matches the most cells. If the section has none, the heading block.
5. *Result.* Adds `rowKeys` (via `newRowKey`) where missing, and `origin.rowSources[key] = {blockId, text: sourceText(target), generatedHash: hashValue(row)}`. It also recomputes `origin.generatedHash = contentHash(content)` so the table does not read "edited". Cell text is never changed.
6. *Where it runs.* In `chatStore.receiveResponse`, for non-update responses that add a table, so the reviewed Change_Set already carries the links and they are saved with the block (21.1).

**`aiRowStatuses(block, doc)`** returns one status per row key:
- `missing` when the target block is gone.
- `source-changed` when `sourceText(target) !== link.text`.
- `edited` when `hashValue(row) !== link.generatedHash`.
- The statuses are combined the same way `linkStatus.combine` does it.

Keys travel with rows, so saving, reopening and reordering rows keep the links (21.4). Only the row linked to a changed block is marked (21.5). `derivedTableInfo` is extended for AI tables whose `rowKeys` line up with `rowSources`. If the keys do not line up, or a row has no link entry, it falls back to table-level behaviour. AI tables without `rowSources` behave as today (21.11). Rule tables are unchanged (21.12).

**`planAiRow(block, doc, rowKey)`** in `sync.ts`. `planBlock` routes to it when the block is a table with `method: "ai"`, has `rowSources`, and `ctx.rowKey` is set.
1. `old = link.text`, `now = current source text`. If equal, return no-change.
2. Find the changed region by common prefix and suffix, widened to whitespace boundaries. This gives `oldSpan` and `newSpan`.
3. If `oldSpan` is not empty and occurs in at least one cell of the target row, replace it in those cells (once per cell). Return a `RuleUpdatePlan` (kind `"rule"`, local, no AI call) where the target row is `update` and every other row is `skipped` / `not-selected`.
4. The plan sets `rowSources[key] = {blockId, text: now, generatedHash: hash(new row)}`. The table `generatedHash` stays at its old value when another linked row is still edited, otherwise it becomes `contentHash(new content)`. Table-level block refs on that `blockId` get `text` and `aligned` set to `now`.
5. `needsConfirmation` is set only when the target row itself was edited (21.8, 21.9).
6. Otherwise return the refusal `"needs-ai"`.

**AI fallback (21.6, 21.7, 21.10).** When `planAiRow` returns `needs-ai`, `runUpdateFromText` calls `chatStore.requestUpdate([tableId], {rowKey})`. The pending request keeps `updateRowKey`. After `checkUpdateResponse`, `receiveResponse` calls:

```ts
restrictTableUpdateToRow(baseBlock, answerContent, rowKey):
  { ok: true, content, rowSources, generatedHash } | { ok: false, message }
```
- It requires the same columns, and a `rowKeys` array that lines up with the answer's rows (one string per row).
- It finds the target row in the answer by its row key, never by position, so an answer that reorders, adds or drops other rows still yields the right row. Every other row, the columns, `rowKeys` and extra fields come from the base block, byte-identical.
- It refuses when the answer's keys are missing or do not line up, when no row has the target key, or when more than one row has it.
- The update prompt (`server/src/services/assistantPrompt.ts`) tells the model to keep `rowKeys`, one per row with the same key, also when it reorders rows.
- It updates `rowSources[key]` and the table `generatedHash` as in step 4 above.
- If the AI refuses, or the answer has no row matching the target key, it returns `ok: false`. The chat shows a message that the update was not applied, and no proposal is created.

**Manual-edit protection (21.8, 21.9).** `collectViewContentTouches` becomes row-aware for tables with `rowSources`: an `updateBlock` counts as touching edited content only when the columns change or a changed row (found by key) is edited. `blockInfo` in `updateActions.ts` does not add a whole-table "edited" for plans on AI tables with row links. Rule tables keep the current behaviour. So a manual edit in Scene 2 does not force a second confirmation for a Scene 4 update.

**Block-ref fix.** `refState` in `linkStatus.ts` and the same check in `originActions.ts` treat a block ref as `ok` when `ref.text === ref.aligned` and either `contentHash(source.content) === ref.aligned` or `sourceText(source) === ref.aligned`. Hash-style rule refs keep working.

### 8. Visibility helper and new-document proposals (Requirement 20.8)

`proposalVisibility.ts` keeps the document filter and adds one rule: a proposal of kind `"new-document"` is visible whatever its `documentId`. This restores the behaviour from before the local change. `LegacyProposalDock`, `ExtractProposalPanel` and `ChatPanel` all use this helper, so the rule lives in one place. The guards in section 6 do not apply to this kind.

## Data Models

No new persisted data model. This spec reads and reuses:
- `OmniDocument`, `ContentBlock`, `Relationship`, `views.{flowchart,mindMap}.nodePositions` (`src/core/document/types.ts`), unchanged.
- `Proposal`, `ProposalStatus`, `FreshnessSnapshot` (`src/store/proposalStore.ts`, `src/core/document/freshness.ts`), unchanged — this spec only adds filter predicates over existing fields (`documentId`), never a new field.
- The Midnight_Archive_Script document shape: 15 blocks (1 intro paragraph, "Characters" heading + paragraph, 6× scene heading + paragraph), 0 relationships, as already present at `C:\Users\User\Documents\ChatGPT\Kiroween\omni-review-9a19751\.sandbox\midnight-archive-nov30\documents\4b00689b-e6e1-4e52-942b-50d593489d2d.json` and inspected directly for this design: title `"The Midnight Archive (script only)"`, `schemaVersion` absent (treated as version 1 per NR in multi-view-ai-sync-formatting), scene headings "Scene 1 — The Message" through "Scene 6 — The Collection", Scene 4's paragraph containing `Time: 11:58 p.m.` (confirmed by direct read), Scene 5 "Ending A: Release" and Scene 6 "Ending B: The Collection" as the two endings.

### One new optional field (Requirement 21)

The "unchanged" list above has one exception. `shared/document/schema.ts` gains an optional field on the origin of a table block:

```ts
origin.rowSources?: Record<RowKey, {
  blockId: string;        // the source block the row is linked to
  text: string;           // source text of that block when the row was last aligned
  generatedHash: string;  // hash of the row as generated or last updated
}>
```
- It is used for tables only, and only for `origin.method === "ai"`.
- It is optional, so existing saved documents stay valid and keep table-level behaviour.
- `rowKeys` already exists on tables. `rowSources` is keyed by those keys, so it follows rows when they are reordered.

### Demo-run artifact model (new, report-only, not application data)

```ts
interface RetestRecord {
  issue: "flowchart-endings" | "mindmap-labels" | "proposal-document-switch";
  steps: string;
  observed: string;
  reproduced: boolean;
  viewport: "1280x720";
  before: Evidence[]; // screenshots/notes taken before any fix
  after?: Evidence[]; // only if reproduced and fixed
}

interface CheckResult {
  check: string;             // maps to a requirement / acceptance criterion group
  outcome: "Passed" | "Failed" | "Not verified";
  evidence: EvidenceKind[];  // one or more
  notes: string;
}

type EvidenceKind = "Live Gemini in browser" | "Manual reference in browser" | "Automated test";
interface Evidence { kind: EvidenceKind; detail: string }
```
These are the shapes the Demo_Report's tables follow; they are not serialized anywhere in the app, only in the Markdown report produced at the end.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

PBT applies to the pure Mind Map link-routing module (`edgeRouting.ts`), the layout containment geometry, and the proposal-visibility-by-document-id logic. (Properties 7 and 8 were Properties 3 and 4 in the earlier draft and keep their tests.), because these are pure functions over generated input with a clear universal property. It does not apply to the browser retests themselves, the Midnight Archive live run, the README/license/judge-handoff checks, or the Demo_Report's content — these are example-based, manual, or document-review checks (see Testing Strategy) because their correctness is about one specific scenario or document content, not a property that should hold for all inputs.

### Prework (acceptance criteria testability)

**Requirement 1 (retest-before-fix):**
- 1.1–1.4: process and documentation requirements about when a retest happens relative to a fix. Not a code property; verified by reviewing the Demo_Report's retest records.
- 1.5: a meta-requirement that a test exists per fix. Satisfied per fix by the test named in its task.

**Requirement 2 (Flowchart endings reachable):**
- 2.1: "both ending nodes reachable by scrolling" depends on real layout. Pure geometry (every node and terminal inside the svg's width and height) already holds, and the scrollable extent of the scroll container is browser-verified. Property on the geometry plus a browser check (EXAMPLE).
- 2.2: no clipping of text or border. Same containment property plus the browser check.
- 2.3: full label on selection. Existing `<title>` and selection behaviour; example-based.

**Requirement 3 (Mind Map readability):**
- 3.1: full label or full on hover and selection. Existing wrap and `<title>` behaviour; example-based.
- 3.2: label overlaps no node and no other label. Property over generated single-column sibling stacks with random cross-links and label lengths, using the pure `routeEdges`.
- 3.3: label font at least 11 px. A fixed constant; example-based.
- Link geometry (no routed edge segment passes through a non-endpoint node) is a property of `routeEdges` and covers the reproduced symptom of lines crossing names.

**Requirement 4 (proposal per document):**
- 4.1, 4.2: visibility equals the filter on `documentId`; property, with the switch-back round trip.
- 4.3, 4.4: no cross-document effect; property on the Apply gate and the store-level apply.
- 4.5: covered by NR5.8–NR5.11 of multi-view-ai-sync-formatting; cited, not re-tested.

### Prework for Requirements 19 to 22

**Requirement 19 (Extract isolation):**
- 19.1, 19.6: adding a proposal must not change proposals of other documents; property over generated stores. The A, B, A round trip is the same property.
- 19.2: same-document replacement is unchanged; example-based (existing tests).
- 19.3: empty extraction discards only the same document and view; property over generated stores.
- 19.4: result bound to the starting document; example-based with a document switch during an in-flight request.
- 19.5: regenerate refused for another document; example-based.

**Requirement 20 (chat isolation):**
- 20.1, 20.2: card visibility equals the document match, with status kept; property over generated proposals and open documents.
- 20.3: apply, discard and regenerate refused for another document; property over generated stores.
- 20.4: a new request discards only same-document pending proposals; covered by Property 10.
- 20.5, 20.6: response bound to the request's document, mismatch refused; example-based.
- 20.7: chat history kept; example-based.
- 20.8: new-document proposals usable everywhere; example-based.

**Requirement 21 (AI row links):**
- 21.1 to 21.3: linking is all-or-nothing and never edits cells; property over generated tables and sections (Property 13).
- 21.4: links survive row reordering; property (Property 16). Save and reopen is covered by the existing document round trip.
- 21.5: only the linked row is marked; covered by Properties 14 and 16 and one example.
- 21.6, 21.7: only the target row changes; properties (Properties 14, 15).
- 21.8, 21.9: confirmation depends on the target row only; example-based.
- 21.10: refusal changes nothing; example-based, plus the error case of Property 15.
- 21.11, 21.12: table-level and rule behaviour unchanged; existing tests.

**Requirement 22 (live retest):** a manual, live run. Not testable as a property. Outcomes are Blocked on this machine; local checks are manual and example-based.

### Reflection on redundant properties

- 2.1 and 2.2 are one containment check on the layout, kept as a precondition of Property 1, whose substance is the scroll container.
- 3.2's label/node and label/label non-overlap, plus the label placement rule, are kept as separate routing properties because each can fail independently (Properties 2 to 5). Determinism and position preservation are combined into Property 6.
- 4.1 and 4.2 combine into Property 7; 4.3 and 4.4 combine into Property 8.
- 19.1, 19.6 and 20.4 are one statement: a new proposal never changes proposals of another document. They become Property 10.
- 20.1 and 20.2 become Property 9. Property 7 covers the Extract panels and is not repeated for the chat card.
- 21.6 and 21.7 overlap. Property 14 covers the local plan and Property 15 covers the AI answer, because they run different code.

### Property 1: Scroll container covers the canvas

*For any* flowchart or mind map layout, every node and end-terminal bounding box lies inside the svg's width and height, and the `graph-scroll` container's scrollable extent (scrollWidth and scrollHeight) is at least the svg's size, so every node and terminal can be reached by scrolling. The geometric half is tested as a property over generated layouts; the scroll-extent half is verified in the browser at 1280×720 for the Midnight Archive reference document.

**Validates: Requirements 2.1, 2.2**

### Property 2: Routed labels never overlap a node

*For any* single-column sibling stack (tree-layout spacing), any set of cross-links and any label lengths, no label box produced by `routeEdges` intersects any node box.

**Validates: Requirements 3.2**

### Property 3: Routed labels never overlap each other

*For any* such stack, cross-links and label lengths, no two label boxes produced by `routeEdges` intersect.

**Validates: Requirements 3.2**

### Property 4: Each label stays next to its own link

*For any* such input, each bracketed edge's label lies within the edge's vertical span and within 8 px to the right of that edge's own vertical segment.

**Validates: Requirements 3.1, 3.2**

### Property 5: Routed links never cross other nodes

*For any* such input, no path segment of a routed bracket passes through a node box other than the edge's two endpoint nodes.

**Validates: Requirements 3.1, 3.2**

### Property 6: Routing is deterministic and never moves nodes

*For any* node and edge set, calling `routeEdges` twice with the same input gives identical output, and no input node's position or size is changed by the call.

**Validates: Requirements 3.2**

### Property 7: Proposal visibility is exactly determined by the open document id

*For any* set of proposals with arbitrary `documentId` values and any sequence of open-document choices (including re-opening a previously open document), the set of proposals shown in a document-scoped panel equals exactly the subset whose `documentId` matches the open document id at every point in the sequence. Switching from A to B and back to A restores the visible set A had before, for proposals whose status did not change in the meantime.

**Validates: Requirements 4.1, 4.2**

### Property 8: No proposal has a cross-document effect

*For any* proposal and any open document whose id differs from the proposal's `documentId`, (a) Apply is disabled, and (b) calling the apply path directly never changes any stored document other than the one named by `proposal.documentId`.

**Validates: Requirements 4.3, 4.4**

### Property 9: Chat proposal card visibility follows the document

*For any* set of chat proposals with arbitrary `documentId` values and kinds, and any open document, the chat panel shows a card with controls exactly for proposals that are not document-bound or whose `documentId` equals the open document. Every other proposal shows no card and no controls. Opening another document and returning leaves each proposal's status (pending or stale) as it was.

**Validates: Requirements 20.1, 20.2, 20.8**

### Property 10: A new proposal never changes proposals of another document

*For any* proposal store and any new Extract or chat-request proposal for document D, adding it, or starting the chat request, leaves the status and content of every proposal whose `documentId` is not D unchanged. For proposals of D, the result matches the behaviour before this spec.

**Validates: Requirements 19.1, 19.2, 19.6, 20.4**

### Property 11: An empty extraction discards only its own document and view

*For any* proposal store, any document D and any view V, an extraction in D that returns no result discards only pending or stale extractor proposals with `documentId` equal to D and `targetView` equal to V. Every other proposal is unchanged.

**Validates: Requirements 19.3**

### Property 12: Chat actions on another document's proposal change nothing

*For any* document-bound chat proposal and any open document with a different id, Apply, Discard and Regenerate each return false, and the proposal store, the chat messages and every stored document are equal to their values before the call.

**Validates: Requirements 20.3, 20.7**

### Property 13: Row linking is all or nothing and never edits cells

*For any* AI table and any set of source blocks, `linkAiTableRows` either links every row to a distinct source block, with a stored `rowSources` entry for every row key, or returns the block with no links. In both cases the cell text of every row is the same as before.

**Validates: Requirements 21.1, 21.2, 21.3**

### Property 14: A local row update changes only the target row

*For any* linked AI table, any target row key and any source edit, the plan from `planAiRow` changes only the target row. Every other row, the columns and every row key are byte-identical to the input, and the other cells of the target row are unchanged.

**Validates: Requirements 21.5, 21.6, 21.7**

### Property 15: An AI row answer keeps every other row

*For any* linked AI table, any target row key and any AI answer, `restrictTableUpdateToRow` either returns content where every non-target row, the columns, the row keys and the extra fields are byte-identical to the base block, or refuses with a message and no content. The target row is taken by its row key, so the result is the same for any order of the answer's rows. It refuses when the columns differ, the answer's row keys are missing or do not line up, or the target key is missing or appears more than once.

**Validates: Requirements 21.6, 21.7, 21.10**

### Property 16: Row links follow their keys

*For any* linked AI table and any permutation of its rows and row keys together, the status of each row key, as computed by `aiRowStatuses`, is the same as before the permutation.

**Validates: Requirements 21.4, 21.5**

## Error Handling

| Situation | Handling |
|---|---|
| A reported browser issue does not reproduce at 1280×720 | Record "not reproduced" with the exact steps and observed result in the Demo_Report; no code change is made for it (Requirement 1.3). |
| Gemini credential missing or quota blocks a call during the Midnight Archive run | Stop live calls immediately, continue with manual-reference browser checks for layout-only items, record each affected check as `Not verified` with the reason, and list those checks separately (Requirement 5.9, 18.3). This reuses the stop-condition philosophy of `live-gemini-test-plan.md` S2/S3 in multi-view-ai-sync-formatting without duplicating its mechanism — the demo run is a single small harness script, not the full live-test harness, so it checks for HTTP 401/403/429 from `/api/ai/chat` and checks that `GEMINI_API_KEY` is present in the server environment before attempting any call (`GET /api/ai/status` alone is not a reliable gate), and stops on either. |
| No Gemini key on this machine (`GEMINI_API_KEY` unset everywhere, no `.env`) | Do not attempt any live call. Record every live-generation check of Requirements 5 to 10 as `Not verified`, reason "no credential", Gemini calls 0. `GET /api/ai/status` cannot be used as the gate, since it reports `available:true` without a key; the gate is the environment check plus the 401/403 response on the first call. |
| Gemini call budget or stop rule reached mid-run | Stop, keep whatever Proposals were already generated, record remaining checks as `Not verified` (reason: budget), never retry silently. |
| A Gemini Proposal is wrong (e.g. Grid row inaccurate, wrong branch label) | Reviewed by the developer before Apply (Requirement 5.10); if wrong, Discard it and record the Grid/Flowchart/Mind Map check as `Failed` with Evidence "Live Gemini in browser" and a Note describing the inaccuracy — the proposal is never "fixed up" by hand before being recorded as a pass. |
| A fix changes behaviour the existing regression suite did not anticipate | The new/updated test (Requirement 1.5) is run together with the full suite (`vitest run`) before the fix is considered done; a newly-failing unrelated test blocks marking the fix complete and is investigated, not skipped. |
| `server/data/documents` or a protected id (`e20774ad…`, `0fc38654…`) is ever at risk of being touched by the demo run | The existing `scripts/sandbox.mjs` `assertSafeRoot`/`PROTECTED_IDS` guard (already in the codebase, unmodified) is the enforcement point: the demo run always launches through `sandbox.mjs server --root <fresh dir> --port <non-3001>`, inheriting its refusal to start against a protected root. |
| Credential value would otherwise appear in a report, log, or committed file | Reuse the existing redaction discipline from `live-gemini-test-plan.md` (never open `.env*`, never print the key; the demo run script reads `GEMINI_API_KEY` only via `process.env` inside the server process, never logs it, and the Demo_Report is written by hand from the harness's redacted summary, not from raw output). |
| Chat or Extract action targets a document-bound proposal while another document is open (Requirements 19.5, 20.3) | The action returns false. No proposal, chat message or document changes. The card is hidden, so this is a defence for other callers. |
| Chat response names a different document than the request (Requirement 20.6) | `receiveResponse` refuses it, shows an error message in the chat, and creates no proposal. |
| `linkAiTableRows` cannot match every row to one distinct block (Requirement 21.3) | No links are stored. The table keeps table-level behaviour. No error is shown. |
| `planAiRow` cannot find the changed text in the target row (Requirement 21.6) | It returns `needs-ai`, and the update goes through the AI with the row restriction. |
| AI refuses, or its answer has other columns, no row keys that line up with its rows, no row with the target key, or more than one (Requirement 21.10) | `restrictTableUpdateToRow` returns a refusal. The chat shows that the update was not applied. No proposal is created and nothing changes. |
| Saved AI table has `rowKeys` that do not line up with `rowSources` (Requirement 21.11) | `derivedTableInfo` falls back to table-level behaviour. |
| No Gemini key or quota blocks the live retest (Requirement 22.11) | Each live step is recorded as Blocked with the reason. The local checks of the next section still run. |
| License/public-repo items the developer cannot confirm from the repository | Listed in the Demo_Report as an item for the team to resolve (Requirement 13.3), never guessed or decided unilaterally. |
| No concrete Kiro-catch example can be confirmed from repository records | The Demo_Report states that plainly and does not invent one (Requirement 15.4). |

## Testing Strategy

### Automated tests (no browser)

- **Property 1** (scroll container covers the canvas): a `fast-check` test over generated flowchart and mind map layouts asserting every node and terminal box lies inside the svg's width and height, ≥100 cases. The scroll-extent half (`graph-scroll` scrollWidth/scrollHeight ≥ svg size, both Scene 5 and Scene 6 End pills reachable) is a browser check at 1280×720, not a unit test. Tag: `Feature: kiroween-demo-readiness, Property 1: Scroll container covers the canvas`.
- **Properties 2–6** (Mind Map sibling-link routing): `fast-check` tests for the pure `routeEdges` function in `src/components/mindmap/edgeRouting.ts`, ≥100 cases each, over generated single-column sibling stacks (tree-layout spacing, random cross-links, random label lengths). Property 2: no label/node overlap. Property 3: no label/label overlap. Property 4: label within the edge's vertical span and within 8 px right of its own vertical segment. Property 5: no routed segment passes through a non-endpoint node. Property 6: determinism and unchanged node positions. Tags: `Feature: kiroween-demo-readiness, Property N: <title>`. The tests for the removed `edgeLabelPlacement.ts` are deleted with it.
- **Property 7** (proposal visibility by document id): `fast-check` test over generated proposal lists (arbitrary `documentId`s, statuses) and open/switch sequences, asserting the filtered-set equality and the switch-back round trip. Tag: `Feature: kiroween-demo-readiness, Property 7: Proposal visibility is exactly determined by the open document id`. This is the existing P3 test; keep it.
- **Property 8** (no cross-document effect): a property test over `canApply`'s disablement condition (existing `otherDocument` logic, with generated `documentId` pairs) plus an example-based assertion that `applyAssistantChangeSet` changes only the named document. Tag: `Feature: kiroween-demo-readiness, Property 8: No proposal has a cross-document effect`. This is the existing P4 test; keep it.
- **Regression gate:** `npm run build`, `npm run lint`, the server type check/build, and `vitest run` (Requirement 16.1–16.2) must all be run and recorded before the Demo_Report is finalized. The relevant subset named by Requirement 16.2 (Flowchart layout, Mind Map labels, proposal-per-document, freshness/sync, plus every test added under Requirement 1) is called out by file name in the report, not just by aggregate pass count, so a judge or reviewer can see exactly which tests gate this spec's claims.
- **Node-position persistence regression:** re-run (not newly written, unless the retest for another issue touches the same files) `mindMapLayout.test.ts`'s "saves only the dragged node and uses it over the layout" and the equivalent Flowchart test, confirming drag-then-reload round trip still holds.

### Manual browser checks (1280×720 viewport)

- Retest status from the real-browser run (headless Edge, 1280×720, baseline `9a19751`): Flowchart endings (Req 2) reproduced; Mind Map readability (Req 3) reproduced; proposals across a document switch (Req 4) reproduced, and its fix was re-tested and is verified. The Flowchart scroll-container fix and the Mind Map routing fix must each be repeated in the browser after implementation (both Scene 5 and Scene 6 End pills reachable by scrolling; no link crossing a name; labels at least 11 px and unclipped), with the working-tree failure of `edgeLabelPlacement.ts` recorded as a failed first attempt.
- One retest per issue in Requirement 2–4, performed **before** any fix, with steps/observed/reproduced recorded (Requirement 1.1–1.2), and repeated **after** a fix for any issue that reproduced (Requirement 1.4).
- Node-position-survives-reopen: drag an ending node (or a Mind Map node) to a new spot, trigger a save, reload the page, confirm the position is unchanged — recorded once as part of the retest evidence for whichever issue's fix touched the drag/position code, or as a standalone Evidence item if no fix touches it.
- The Midnight Archive demo run itself (Grid/Flowchart/Mind Map content correctness, Scene 4 sync scenario, persistence across save/reload/restart) is manual-and-live (see below), not unit-testable, because it depends on actual Gemini output and actual rendered content.

### Live Gemini run (Midnight Archive, Requirement 5–10)

**Credential status on this machine:** no Gemini key is configured. `GEMINI_API_KEY` is not set in the process, user or machine environment, and there is no `.env` file in either checkout. The live Gemini steps of Requirements 5 to 10 will therefore be recorded as `Not verified` (Evidence "Live Gemini in browser" not run, reason: no credential), with zero Gemini calls. Manual-reference and automated checks still proceed, and they are never recorded as a pass for Gemini generation (Requirement 18.4). The steps below describe the run to perform once a key exists.

1. **Source:** read `C:\Users\User\Documents\ChatGPT\Kiroween\omni-review-9a19751\.sandbox\midnight-archive-nov30\documents\4b00689b-e6e1-4e52-942b-50d593489d2d.json` directly (already confirmed to exist, contain all 6 scenes, 15 blocks, 0 relationships — Requirement 5.1). If it were missing or incomplete, the design requires asking the user rather than reconstructing it (Requirement 5.2) — not applicable here since the file is present and verified.
2. **Fresh sandbox document:** copy the script's `blocks` (scene headings and dialogue/paragraph content preserved exactly, byte-for-byte) into a **new** document via the Sandbox_Server's normal "create document" + block-add path (or a seed-equivalent script that writes a fresh JSON with a new id into the sandbox's `documents/` directory, following the same pattern as `scripts/sandbox.mjs`'s `seed`/`buildSeedDocuments`, but seeded from this one script file instead of `fixtures/sandbox/*.json`). The original source file at the ChatGPT path is never edited (Requirement 5.11) — it is opened read-only.
3. **Sandbox_Server setup:** `node scripts/sandbox.mjs server --root <fresh-root> --port 3101` (or any port ≠ 3001), with `--root` pointing at a directory under this task's own working area, never `server/data` — enforced automatically by the existing `assertSafeRoot`/`PROTECTED_DIR` check in `scripts/sandbox.mjs`, which this design relies on rather than re-implementing. Frontend via `node scripts/sandbox.mjs web --port 3101` pointing `VITE_API_URL` at the sandbox server, per the existing launcher. `GET /api/health` is checked first (`sandbox: true`, matching port) before any Gemini call, reusing `healthPayload()`'s existing fields (`server/src/config.ts`).
4. **Gemini call budget and stop rules (Requirement 5.6, 5.7, 5.9):** this run makes at most **3 live Gemini calls through the chat/extraction path** in its base plan — one extraction request per view (Grid, Flowchart, Mind Map) against the Midnight Archive sandbox document — plus **1 additional call** for the Scene-4-time update Proposal in the sync scenario (Requirement 10.3), for a planned total of **4 calls**, with one validation retry possible per call (existing `assistantPipeline.ts` single-retry loop, `multi-view-ai-sync-formatting` design §6.3), so a **hard ceiling of 8 calls** for this demo run. This stays far inside the already-approved `live-gemini-test-plan.md` run caps (90 calls, 1,000,000 tokens, 1.50 USD) and reuses its Free Tier configuration and its gateway/limit machinery (`server/src/gateway/gatewayLimits.ts`) rather than defining new ones. Before the first call: confirm a key is configured in the server environment (without reading it) and that `GET /api/ai/status` returns `{available:true}`; stop immediately (no call attempted) if no key is configured, since status alone is true even without a key. After each call: if the gateway/provider returns 401/403 (credential rejected) or 429 (quota), stop live calls at once, continue with manual-reference checks for whatever remains, and record the Gemini call count made so far (Requirement 5.7, 5.9, 18.10).
5. **Credentials kept out of output:** the demo run never opens `server/.env` or any `.env*` file directly; the server process alone reads `GEMINI_API_KEY` via `process.env` (existing `dotenv/config` import in `server/src/index.ts`). The Demo_Report is written from the harness's coarse, already-redacted summary (call count, token count, pass/fail), following the same discipline as `live-gemini-test-plan.md` §7.3 (redaction function covering the key pattern, `Bearer`/`x-goog-api-key`, and the model id) — reused by citation, not reimplemented, since this run's script is small enough to apply the same two or three regex checks inline before writing any line to the report.
6. **Grid/Flowchart/Mind Map correctness (Requirement 6–8):** each applied Proposal is checked against the acceptance criteria text directly (six Grid rows with correct time/location/characters/events/next-scene; Flowchart sequence Scene 1→2→3→4, decision "Pull the switch?" with Yes→Scene 5 / No→Scene 6, both terminal; Mind Map root "Characters" with the four named descendants and the five named relationship labels). Any mismatch is recorded as `Failed` with the specific difference quoted (Requirement 6.4, 8.3), not silently corrected.
7. **Persistence (Requirement 9):** after all three Proposals are applied, the Text view's original blocks are hash-compared (byte-equal) to their pre-generation content; the document is saved, the page reloaded, and the backend restarted (`Ctrl+C` then re-run the sandbox server command against the same `--root`) to confirm the three views still show the same content — citing NR1 of multi-view-ai-sync-formatting if the check fails (Requirement 9.4).
8. **Sync scenario (Requirement 10):** in order —
   a. Manually edit a Grid row **other than** Scene 4 (e.g. append a word to Scene 2's "events" cell) through the Grid UI; confirm it is kept as an authored/edited change to that row only (`linkStatus` reports `edited` for that row, per `src/core/views/linkStatus.ts`).
   b. In the Text view, change Scene 4's time from "11:58 p.m." to "11:57 p.m."; confirm the Scene 4 Grid row's status badge reads "source changed" (`LinkStatusBadge`/`linkStatus`) and that **no** Grid row's displayed value changed yet (NR4.4/NR4.12 of multi-view-ai-sync-formatting: a source edit never changes a derived block by itself).
   c. Trigger "Update from text" on the Scene 4 row (`NodeInspector`'s `runUpdateFromText`, per `src/components/shared/NodeInspector.tsx` / `src/core/views/sync.ts`); confirm the before/after confirmation shows "11:58 p.m." → "11:57 p.m." before anything changes (NR5.3 if the row is otherwise unedited, or the second confirmation if the pipeline also treats it as needing one).
   d. Apply; confirm the Scene 4 row now shows "11:57 p.m." **and** the Scene 2 row's earlier manual edit from step (a) is unchanged (Requirement 10.4–10.5).
   e. Confirm exactly one new undo-log entry was recorded for the update (Requirement 10.6) and that undoing it restores "11:58 p.m." without touching the Scene 2 manual edit.

### Tests for Requirements 19 to 22

**Property tests (`fast-check`, at least 100 cases each).** Each test carries the tag `Feature: kiroween-demo-readiness, Property N: <title>`.
- Property 9: generated proposals and open documents, over `proposalVisibility.ts` (chat panel filter).
- Properties 10, 11: generated proposal stores, over `proposalStore.add`, `discardPending` as called by `runExtraction`, and `chatStore.startRequest`.
- Property 12: generated stores and document pairs, over `chatStore.applyProposal`, `discardProposal`, `regenerateProposal` and `proposalActions.discardProposal`.
- Properties 13, 14, 15, 16: generated tables (distinct cell values, random row order) and generated source sections, over `linkAiTableRows`, `planAiRow`, `restrictTableUpdateToRow` and `aiRowStatuses`.
- Property tests use the existing `fast-check` dependency. No property-based library is written from scratch.

**Example tests (`vitest`).**
- Two pending proposals in different documents: a new Extract in one never changes the other (19.1, 19.6).
- Empty Extract in a second document, same view and different view (19.3).
- Document switch during an in-flight AI extraction: the proposal binds to the starting document (19.4).
- Regenerate of an Extract or update proposal refused while another document is open (19.5).
- Wrong-document chat actions refused, and history kept (20.3, 20.7).
- Response with a different `documentId` refused (20.6).
- A `"new-document"` proposal stays usable from any document (20.8).
- Row flow on a Midnight Archive style table: link, edit Scene 2 manually, change Scene 4 time, Scene 4 only reads "source changed", local update applies without a second confirmation, Scene 2 edit kept (21.5, 21.7, 21.9).
- Same flow where the target row itself was edited: second confirmation required (21.8).
- AI refuses, and AI answer with no matching row key: nothing changes (21.10).
- Table without `rowSources`, and rule table: behaviour unchanged (21.11, 21.12).
- AI block ref reads `ok` right after generation and `source changed` after a source edit (block-ref fix).
- Per Requirement 1.5, the new tests fail on the base code and pass after the change.

**Browser checks for Requirement 22 (1280×720, Sandbox_Server).**
1. *Live Gemini run.* Blocked on this machine (no key). Each live step is recorded as Blocked with the reason, Evidence "Live Gemini in browser" shown as not run, and the Gemini call count is 0 (22.11, 18.3).
2. *R19 and R20 before and after.* Browser repro on the base for Extract (rule Mind Map Extract in A, then in B and in an empty C) and the same steps after the change. For chat, a proposal is injected into the sandbox page state, since there is no live AI. This evidence is recorded as **Mock**.
3. *Grid row flow.* A fresh copy of the script is seeded with a Grid table built with the same origin shape the server produces: `method: "ai"`, block refs with the full block text, and a server-style `generatedHash`. The flow of 22.6 and 22.7 runs in the browser, followed by save, reload and reopen (22.9).
4. *Recording.* Item 3 is recorded as "Manual reference in browser (simulated Gemini output)". It is never recorded as live and never counts as a pass for Gemini generation (18.4, 18.5).
5. The checks of 22.2 to 22.5 that depend on Gemini output stay Blocked. The Flowchart and Mind Map layout checks that do not depend on Gemini run on the manual reference document.

### Outcome / Evidence recording scheme (Requirement 18)

Every check in Requirements 2–10 gets exactly one row per Evidence item actually gathered for it (a check can have more than one Evidence row, e.g. a layout fix checked once by "Automated test" and once by "Manual reference in browser"):

| Outcome | Meaning | Evidence it can legitimately carry |
|---|---|---|
| Passed | The check ran and the behaviour was correct. | Any of the three kinds — but **Gemini generation content correctness** (Requirement 6–8's "Grid/Flowchart/Mind Map shows the right content from Gemini's own output") can only be recorded `Passed` with Evidence "Live Gemini in browser" (Requirement 18.4–18.5); a passing manual-reference or automated-test check on the same view's **layout/mechanics** does not count as a pass for *generation*, and the report keeps those as separate rows. |
| Failed | The check ran and the behaviour was wrong. | Whichever Evidence surfaced the problem (e.g. "Manual reference in browser" for a visibly clipped ending, Requirement 18.2). |
| Not verified | The check could not be run (missing credential, quota, or any other blocker). | The report states the reason and explicitly shows "Live Gemini in browser" as not run for that check (Requirement 18.3, 18.6). |

Report table columns, used for every check (Requirement 18.7): **Check | Outcome | Evidence | Notes**. The report also states what still blocks a judge from repeating the demo, or that nothing blocks it (Requirement 18.8), ends with a sub-three-minute suggested demo sequence, one line per step (Requirement 18.9), and includes the Gemini call/token counts with no credential (Requirement 18.10).

### Judge handoff checks (Requirement 11–15)

- **Clean-setup backend start test (Requirement 11):** in a scratch clone (or `git clone` of the local repo into a temp directory) with no `node_modules` and no `data` directory, run the README's documented install (`npm install` at root and in `server/`) and start commands, then call `GET /api/health` and confirm a 200 response (on Windows without C++ build tools, use `npm ci --ignore-scripts` in `server/`, see below). Record pass/fail; on failure, correct the README or the start script and repeat (Requirement 11.6). Separately confirm that with no `GEMINI_API_KEY` set, the server still starts (the log prints "AI: not configured"; `GET /api/ai/status` still reports `available:true`, see below), and editing/saving/rule-based extraction (the `Extract` button path, no AI) still work (Requirement 11.5) — this is already the documented behaviour of `resolveGatewayConfig()`/`AI_ENABLED` defaults in `server/src/config.ts`, so this is a confirmation, not new code.
- **Clean install failure on Windows (Requirement 11.2, 11.6):** `npm ci` in `server/` fails on Windows with Node 24.21.0 and no Visual Studio C++ build tools. `better-sqlite3@13.2.0` declares no install script but ships `binding.gyp`, so npm runs an implicit `node-gyp rebuild`. The package loads its bundled `prebuilds/win32-x64.node` at runtime, so `npm ci --ignore-scripts` succeeds (151 packages; sqlite 3.54.1 and esbuild verified working). The README must document `npm ci --ignore-scripts` for the server. Whether to add an `.npmrc` or change the dependency is a team decision and is listed in the Demo_Report as such; no dependency or `.npmrc` change is made here.
- **AI status without a key (Requirement 11.5):** `GET /api/ai/status` reports `{available:true}` with no `GEMINI_API_KEY`, because availability reflects only the budget and kill switch (`server/src/routes/aiStatus.ts`, gateway `available()`). The server log prints "AI: not configured". The earlier statement that status reports unavailable without a key is wrong. The browser behaviour with no key (what the user sees when an AI request is made, and that editing, saving and rule-based Extract still work) is checked under Requirement 11.5 and recorded, and the README states that "available" does not mean a key is configured. Any change to the status route is a team decision.
- **README replacement (Requirement 12):** today's `README.md` (75 lines, confirmed) is the unmodified Vite/React starter template (ESLint configuration advice, no project description). It is replaced with OMNI-specific content: what OMNI is and the writer workflow (Introduction), prerequisites/install/start/sandbox mode, the demo steps of Requirements 6–10 in order, the Apply/Discard requirement for AI proposals, no credentials or personal data, and the AI privacy sentence required by NR15.9 of multi-view-ai-sync-formatting (cited, not redefined — "AI processing sends document content to Google").
- **License and public-repo flags (Requirement 13):** confirmed by direct check — no `LICENSE`, `LICENSE.md`, or `LICENSE.txt` file exists in the repository root (verified: `git ls-files | grep -i ^LICENSE` returns nothing). The Demo_Report states this plainly and flags it as a team decision (Requirement 13.1–13.2); any other submission/visibility requirement not confirmable from the repo is listed the same way (Requirement 13.3). No license is chosen and no visibility is changed by this work (Requirement 13.4).
- **Hosted preview check (Requirement 14):** if a hosted URL exists (none is known from the repository as inspected — `server/src/hostedConfig.ts` exists but hosted mode is not deployed anywhere discoverable in-repo), test it from a fresh/incognito browser session with no stored cookies; record whether a judge can open it, create/open a document, and reach all three views. If none exists, the report says so plainly (Requirement 14.3). Nothing is deployed or changed as part of this check (Requirement 14.4).
- **One concrete Kiro catch (Requirement 15):** from the existing spec records inspected for this design, `.kiro/specs/multi-view-ai-sync-formatting/cycle-d-final-report.md` documents a confirmed example: the live Gemini run (`T11.3`, run id `20261127-055922-c39d1`) found the AI-in-education Mind Map extraction producing a flat (depth-1) tree, which was then fixed by a prompt change and re-validated (`cycle-d-final-report.md` "Known limits" item 1 and the `T11.3 mind map fix` row in its results table, and the test file `src/__tests__/mindmapHeadingPrompt.test.ts`, 5 passing cases). This is cited by file and run id as the concrete example (Requirement 15.2–15.3). If, when the task is executed, this record cannot be independently re-confirmed (e.g. the referenced test file or report section no longer matches), the Demo_Report must say so rather than asserting it (Requirement 15.4) — this design names the best candidate found during inspection but does not mark the citation as verified beyond the direct file reads already performed above.

## Requirement-to-verification traceability

| Requirement | Acceptance criteria | Verified by |
|---|---|---|
| 1 | 1.1–1.5 | Document review of the Demo_Report's retest records; automated test added/updated per fix, run via `vitest run` |
| 2 | 2.1–2.3 | Reproduced in the browser (svg renders 518 px tall, endings off-screen, not scrollable). Property 1 (containment, automated); browser retest after the `graph-scroll` fix confirming both End pills are reachable by scrolling; `<title>` hover covered by existing selection tests |
| 3 | 3.1–3.3 | Reproduced in the browser (links cross sibling names, labels overlap nodes, 10 px). Properties 2–6 (automated, `routeEdges`); browser retest after the routing fix; example-based assertion for the ≥11 px font-size constant (Mind Map and Flowchart branch labels) |
| 4 | 4.1–4.5 | Reproduced in the browser (Discard enabled in B); fix browser-verified (card hidden in all four of B's views, returns in A with Apply and Discard enabled). Property 7 and Property 8 (automated, formerly P3 and P4); NR5.8–NR5.11 of multi-view-ai-sync-formatting cited for 4.5, not re-tested |
| 5 | 5.1–5.11 | No Gemini key on this machine, so live-call items are Not verified. Document review (source file existence/content, confirmed directly); Sandbox_Server health check (automated/manual); live-run call-budget bookkeeping (manual, recorded in report); redaction discipline (manual review of report text before it is written) |
| 6 | 6.1–6.4 | Not verified on this machine (no key); with a key: Live Gemini in browser (Grid Proposal applied, rows checked against script text) |
| 7 | 7.1–7.4 | Not verified on this machine (no key); with a key: Live Gemini in browser (Flowchart Proposal applied, sequence/decision/branches/terminals checked) |
| 8 | 8.1–8.3 | Not verified on this machine (no key); with a key: Live Gemini in browser (Mind Map Proposal applied, root/descendants/relationship labels checked); Requirement 3's readability criteria cross-checked on the same rendered Mind Map |
| 9 | 9.1–9.4 | Automated test (byte-hash comparison of original blocks) + manual browser check (save/close/reopen, backend restart) |
| 10 | 10.1–10.7 | Manual browser walkthrough of the exact scenario (step 8 above) + automated regression tests already covering freshness/sync (`freshness.test.ts`, `syncPlan.test.ts`, `updateProposals.test.ts`, cited, not duplicated) |
| 11 | 11.1–11.6 | Clean-setup backend start test (manual, scratch clone); `npm ci` fails on Windows without C++ tools, `npm ci --ignore-scripts` succeeds, README documents it; no-key behaviour checked in the browser (status reports `available:true`, log prints "AI: not configured"); document review of README text |
| 12 | 12.1–12.6 | Document review of the rewritten README |
| 13 | 13.1–13.4 | Document review (direct repository check: no LICENSE file found) |
| 14 | 14.1–14.4 | Manual browser check with a fresh session, or document review stating none exists |
| 15 | 15.1–15.4 | Document review of existing spec reports/test files (`cycle-d-final-report.md`, `mindmapHeadingPrompt.test.ts`); spec folders left unmodified (`git status` confirms no changes under `.kiro/specs/multi-view-ai-sync-formatting` or `.kiro/specs/omni-ai-assistant`) |
| 16 | 16.1–16.5 | Automated test run (`npm run build`, `npm run lint`, server build, `vitest run`, `node scripts/checkBundleSecrets.mjs`), each command's exit status and pass/fail/todo counts recorded verbatim in the report |
| 17 | 17.1–17.3 | Document review (`git status --short` output listed in the report; no commit/push/deploy performed) |
| 18 | 18.1–18.10 | The Demo_Report itself, structured exactly per the Outcome/Evidence scheme above |
| 19 | 19.1–19.6 | Reproduced in the browser (A's proposal disappears after Extract in B, and after an empty same-view Extract in C). Components section 5. Properties 10 and 11 (automated); example tests for 19.2, 19.4 and 19.5; browser retest after the change |
| 20 | 20.1–20.8 | Traced in code (sections 5 and 6, Components). Properties 9, 10 and 12 (automated); example tests for 20.5 to 20.8; browser check with an injected chat proposal, recorded as Mock |
| 21 | 21.1–21.12 | Traced in code (section 7, Components). Properties 13 to 16 (automated); example tests for the row flow, confirmations, refusals and unchanged table-level and rule behaviour; browser check on a simulated Gemini table, recorded as "Manual reference in browser (simulated Gemini output)" |
| 22 | 22.1–22.11 | Live Gemini steps Blocked (no key). Local checks: automated tests above, browser repro before and after for 19 and 20 (Mock for chat), Grid row flow on a simulated AI table, persistence reopen; never recorded as live |

## Open questions

None blocking — the design proceeds directly to tasks per the user's instruction not to wait for review. Two items are explicitly deferred to the Demo_Report rather than decided here, matching the requirements' own wording: whether a license is added (Requirement 13, team decision) and whether a hosted preview exists to test (Requirement 14, stated as a fact, not decided).
