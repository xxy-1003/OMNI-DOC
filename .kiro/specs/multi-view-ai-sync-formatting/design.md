# Technical design v2: Omni multi-view architecture, extraction, sync and safety

Status: DRAFT v3, awaiting review. This revision aligns the design with the revised `requirements.md` (NR1 to NR15, including NR3.7 to NR3.9, NR4.4 to NR4.12, NR5.5 to NR5.13, NR6.10 to NR6.16, NR11 and NR14.5 to NR14.12). Parts of the design are already built. Section 0.1 lists what exists and what is still to be built. Every section carries a marker: **[EXISTS]**, **[PARTIAL]** or **[TO BUILD]**.
Requirements: `requirements.md` in this folder (NR1 to NR15). Section 16 (hosted operation) was added after the first approval.
Replaces: design v2. v3 removes automatic refresh, adds Proposal freshness for every Proposal kind, cross-owner relationship rejection, empty-state and load/save preservation, the shared Limits module and the revised formatting design. See section 20 for the full list of differences.

## 0. Decisions incorporated

| # | Decision | Where |
|---|---|---|
| 1 | Stored, provenance-linked view blocks | §3 |
| 2 | Preview every AI-produced change, Apply and Discard, keep existing undo | §6 |
| 3 | New requirement replaces "100% coverage" | requirements NR1, NR6 |
| 4 | Text keeps a read-only table preview. Grid has full spreadsheet features | §3.1, §10 |
| 5 | Source-mode markers while editing. Formatting renders outside editing. Future WYSIWYG without a storage change | §11 |
| 6 | Legacy endpoints stay for compatibility but cannot overwrite a document | §5.4 |
| 7 | New Document control, built right after safety and sandbox setup | §12, phase order in `tasks.md` |
| 8 | `e20774ad` and `0fc38654` are never touched. Fixtures and copies only | §4 |
| 9 | Edit independence. Push-back is explicit and confirmed. No derived block changes as a side effect of a source edit (v3: automatic refresh removed) | §8 |
| 10 | Mind Map delete re-attaches children to the deleted node's parent | §10.3 |
| 11 | Spreadsheet v1 scope approved. Formulas, sorting, filtering deferred | §10.1 |
| 12 | New spec supersedes conflicting old requirements. Old spec kept | `requirements.md` end |
| 13 | Snapshot before every successful overwrite. Latest 50. Snapshot before restore and delete. Fail closed. Exact restore | §5.1 |
| 14 | Strict sandbox isolation | §4 |
| 15 | Reliable source matching. No guessing. Never silently overwrite edited derived content | §3.3, §8 |
| 24 | Explicit synchronisation only. "Source changed" status, per-block update and "Update all unedited" through a Proposal (AI) or a before and after confirmation (rule), undo records for updates | §8 |
| 25 | Freshness snapshot and stale rules for every Proposal kind. A stale Proposal is never applied, also not after the second confirmation. The check runs in the UI and again inside the store. No pathway, legacy routes included, bypasses it | §6.4 |
| 26 | Origin refs are the only source link. Cross-owner relationships are rejected by the shared validation | §3.5 |
| 27 | Empty views show an empty state and never change the document. Load never rewrites the stored file | §3.6, §10.5 |
| 28 | One shared Limits module for extraction conciseness | §6.5 |
| 29 | Formatting: markers visible while editing in Text, rendered formatting elsewhere, one shared parse, render and serialize module | §11 |

### 0.1 What exists and what is still to build

Inspected in the repository for this revision. "Exists" means the file is present and does what is described. It does not mean the requirement is fully met.

| Area | State | Evidence and gap |
|---|---|---|
| Ownership helpers | **[EXISTS]** | `shared/document/ownership.ts` has `ownerOf`, `blocksForView`, `visibleBlocksForView`, `hiddenBlockCount`, `relationshipOwner`, `relationshipsForView`, `hiddenLinkCount`, `canConnect`, `CONNECT_TYPES`. `src/core/document/ownership.ts` is a thin re-export. |
| `origin` schema | **[EXISTS]** | `shared/document/schema.ts` has `OriginSchema` (methods, refs 1 to 8, `generatedHash`, `shape`, `rowRefs`, `detached`) and the rule that source types cannot carry `origin`. Additive, `schemaVersion` stays 1. |
| Document-level provenance checks | **[EXISTS]** | `src/core/document/provenance.ts`: `findOriginIssues` finds self references and chains. Not yet shared with the server. |
| Link status | **[PARTIAL]** | `src/core/views/linkStatus.ts` computes `authored`, `detached`, `ai-new`, `in-sync`, `source-changed`, `edited`, `edited-and-source-changed`, `missing` and row statuses. It has no `unresolved` status and no matching, because matching is not built. |
| V1 ownership validator | **[PARTIAL]** | `shared/assistant/ownershipRules.ts` `validateOwnership` rejects added blocks and relationships that do not belong to the target view. It runs in `assistantPipeline.ts` and `routes/aiHandlers.ts`. It is not a general cross-owner check for relationships added by any other path (§3.5). |
| Proposal types and store | **[PARTIAL]** | `src/store/proposalStore.ts` holds Proposals with `source` of `assistant`, `legacy-edit` or `legacy-generate`, statuses `pending`, `applied`, `discarded`, `failed`, and `baseDocument` plus `baseFingerprint`. There is no `stale` status, no freshness snapshot and no `extractor` or `update` source. |
| Staleness today | **[PARTIAL, differs from NR5.13]** | `src/core/document/proposal.ts` `assessFreshness` and `documentStore.applyAssistantChangeSet` compare a whole-document `documentFingerprint` (title, blocks, relationships). Any edit anywhere marks the Proposal stale, which contradicts NR5.13. `ProposalCard` evaluates it only while rendering. Nothing subscribes to document changes. |
| Risk classification | **[EXISTS]** | `classifyChangeSet` in `proposal.ts` gives the four risk classes and `needsConfirmation`. It does not look at edited or authored view content (NR5.3), see §6.1. |
| Apply path | **[EXISTS]** | `documentStore.applyAssistantChangeSet` checks fingerprint, source protection, scope and the Change_Set `expected` snapshots, applies atomically, saves and records an undo entry. `undoChangeSet` exists. Undo log cap is 20. `proposalActions.applyProposal` calls it. |
| Proposal UI | **[EXISTS]** | `ProposalCard.tsx` shows counts, before and after, warnings, a stale message and a second-confirmation checkbox. `LegacyProposalDock.tsx` shows non-assistant Proposals. No visual outline, step or mini-grid preview yet. |
| Server storage and history | **[EXISTS]** | `server/src/storage/documentStorage.ts` has verified snapshots, prune, restore, remove, fail-closed `SNAPSHOT_FAILED`. `config.ts` has the sandbox guard. `routes/documents.ts` has history and restore. `HistoryMenu`, `SandboxBadge`, `NewDocumentControl`, `NewDocumentForm` and `WelcomePanel` exist in `src/components/shell/`. |
| Server services | **[PARTIAL]** | `assistantPipeline.ts` already carries `origin` through added blocks and runs source protection and ownership validation. `assistantPrompt.ts` already states additive-only conversion and `targetView`. There are no V4 provenance or V5 support validators, no Limits module, and no `extract` or update intent. `documentDiff.ts` includes `origin` in snapshots. |
| Rule extractors | **[TO BUILD]** | `src/core/views/` has only `linkStatus.ts`, `mindmapEdit.ts`, `selection.ts`, `usage.ts`, `visibleOrder.ts`. There is no `extract/`, `matching.ts`, `sync.ts` or `limits.ts`. |
| Inline formatting | **[PARTIAL]** | `src/components/text/inlineFormat.tsx` has `renderInline` (React nodes, no HTML) and `toggleMarker`. It has no AST, no SVG render, no plain-text or serialize function. Only `TextBlock` and `GridView` call it. Mind Map, Flowchart, the Text table preview and chat messages show raw markers. It lives under `components/text/`, not in a shared core module. |
| Empty-view state | **[TO BUILD]** | Views show `WelcomePanel` when no saved document is open (NR13.3). There is no empty-view state for a view that owns no blocks (NR2.7). |
| Spreadsheet Grid, floating chat | **[TO BUILD]** | `GridView.tsx` is still the block-list Grid. No `position: fixed` chat styles were found. |
| Hosted mode (NR15) | **[TO BUILD]** | No gateway, owner scoping or hosted config found. |

## 1. Invariants (enforced in code and in tests)

| # | Invariant |
|---|---|
| I1 | A source block changes only through the Text editor, an applied Proposal targeting Text, or a confirmed push. |
| I2 | AI conversion, extraction and generation into another view are additive-only. |
| I3 | No AI-produced or extractor-produced change to an existing document is applied without a Proposal (or, for rule-method updates, a shown before and after confirmation) and an explicit user action. There is no exception: no automatic refresh exists (§8). |
| I4 | Every derived block carries provenance. Deleting a derived block never touches its source. |
| I5 | Extracted content is supported by its cited sources. AI-written content is labelled. |
| I6 | A stored document is never overwritten unless a verified, byte-exact snapshot of it exists first. |
| I7 | A derived block's edited content is never silently overwritten. |
| I8 | A source that cannot be matched confidently is marked, never guessed. |
| I9 | Tests and development never touch the original stored documents. |
| I10 | A stale Proposal is never applied: not partially, not with the second confirmation, and not when the UI is bypassed. The store re-checks freshness at apply time (§6.4). No Proposal pathway, including the legacy routes, bypasses the check. |
| I11 | A source edit changes only the source block. No derived block changes unless the user runs an explicit update (§8). |
| I12 | A derived block is linked to its source only through `origin.refs`. No Relationship joins blocks of different owners (§3.5). |
| I13 | Loading a document never rewrites its stored file, and saving after an edit preserves every unrelated block, relationship, position and unknown field (§3.6). |

## 2. Architecture overview

- One flat `blocks[]` and `relationships[]`, as today. Ownership is by block type (§3.1). View components render only the blocks they own.
- Derived blocks live in the document with an `origin`. Positions stay in `views.*.nodePositions`, keyed by the view block's own id.
- One storage module on the server owns all file access, snapshots, restore and delete (§5).
- Source-changed statuses are computed from the document and recomputed after every edit and every undo. They are display state. No store action rewrites derived content as a side effect (§8). **[TO BUILD]** (`linkStatus.ts` is the partial base.)
- A `proposalStore` holds pending Proposals from chat and from view toolbars (§6). **[PARTIAL]**
- One shared, pure freshness module is used by the UI and by the store. A store subscription marks pending Proposals stale as soon as the document changes (§6.4). **[TO BUILD]**
- One shared Limits module holds the extraction conciseness constants for the server validator and the rule extractors (§6.5). **[TO BUILD]**
- Pure modules under `src/core/views/` hold extraction, matching, update planning (`planUpdate`, which never writes), layout and selection mapping. They have no React or network code, so they can be tested directly.

## 3. Data model

### 3.1 Ownership (`shared/document/ownership.ts`, re-exported by `src/core/document/ownership.ts`) **[EXISTS]**

| View | Owns | Also displays |
|---|---|---|
| Text | `heading`, `paragraph`, `list` | `table` as a read-only preview |
| Grid | `table` | none |
| Mind Map | `concept` | none |
| Flowchart | `process`, `decision` | none |

- Helpers: `ownerOf(type)`, `blocksForView(doc, view)`, `isSourceBlock(block)`.
- Naming trap: `TEXT_BLOCK_TYPES` in `blockConversion.ts` means "string content", and includes `concept`, `process` and `decision`. It keeps that meaning. A new `TEXT_OWNED_TYPES` constant is used for ownership. The Text type selector drops Concept, Process and Decision.
- Relationships: a relationship belongs to the view that owns both endpoints. New relationships must connect two blocks of one owner. Existing relationships with endpoints in different owners, and legacy Text-to-Text relationships, are preserved and hidden. Each view shows a "n hidden links" note.
- Allowed relationship types: Mind Map `parent-child` and `related`. Flowchart `next` and `branch`. The connect tool offers only these. Existing relationships of other types stay and display dimmed.

### 3.2 Provenance schema (additive, optional) **[EXISTS]**

The schema below is in `shared/document/schema.ts`. Still to build: carrying `origin` through `shared/assistant/changeSet.ts` `BlockFields` if that is not already done (verify when implementing; the pipeline and `documentDiff.ts` already pass it), and `rowKeys` upkeep in `tableUtils`.

```ts
SourceRef =
  | { kind: "title"; text: string; aligned: string }
  | { kind: "block"; blockId: string; text: string; aligned: string }                 // text/aligned = content fingerprint
  | { kind: "item";  blockId: string; text: string; aligned: string; occurrence?: number }  // exact list-item text
  | { kind: "span";  blockId: string; text: string; aligned: string; occurrence?: number }  // exact substring, e.g. a **bold** term

Origin = {
  method: "rule" | "ai" | "ai-new";
  refs: SourceRef[];             // rule and ai: 1 to 8. ai-new: empty
  generatedHash?: string;        // required for rule; set for ai when generated (optional only for older data). Generated-content baseline: hash of the derived content as generated or last successfully regenerated
  delimiter?: string;            // Term/Description split used for 1:1 mapping
  shape?: { columns: number };   // derived tables: the column count the mapping assumes
  rowRefs?: Record<string, { text: string; aligned: string; occurrence?: number; generatedHash: string }>;
  detached?: boolean;
}
ContentBlock.origin?: Origin
Table content extras (preserved by tableUtils): rowKeys?: string[]; title?: string
```

- `text` and `aligned` are the source text the derived content was generated from. They are refreshed only by an explicit update (§8.3), "Keep mine" (§8.2) or a confirmed push (§8.4), never by a source edit. "Source changed" is computed by matching the ref's stored `text` against the current source (§3.3), not by comparing `text` with `aligned`. (The earlier wording "`text` always tracks the current source" described the removed automatic-refresh model and is obsolete.)
- `generatedHash` is the generated-content baseline for BOTH `rule` and `ai` blocks. It is set when the block is generated (rule extractor, or the AI pipeline when it converts the model's sources into `origin`, from the final plain content) and again after every SUCCESSFUL generated update (rule update, AI update). It is never changed by a failed, stale or discarded Proposal. A block without `generatedHash` (for example created before this change) has an unknown baseline (§3.3).
- Schema rules (zod `superRefine` on the block): `origin` allowed only on view-owned types. `rule` requires `generatedHash` (unchanged); `ai` blocks get it too, optionally in the schema so older data still loads. `ai-new` has no refs. `rule` and `ai` have 1 to 8 refs. `rowRefs` only on `table`.
- Document-level rules (checked when a Proposal is validated and applied, not in zod): refs point to source blocks only, no chains, no self references. A dangling ref (source deleted) is a valid stored state, shown as "source missing".
- Must also be added to `shared/assistant/changeSet.ts` `BlockFields` and snapshots. The schema strips unknown keys, so omitting it there would silently drop provenance.
- `rowKeys` are maintained by `tableUtils.insertRow`, `deleteRow` and paste growth. If `rowKeys.length !== rows.length` (for example after an AI rewrite of the table), every row is treated as unlinked and nothing is guessed.
- No migration. `schemaVersion` stays 1. Old documents have no `origin`, and all their blocks are "authored".

### 3.3 Link status (computed, never stored) **[PARTIAL]**

Computed by `linkStatus()` for every block on each render of a view and recomputed after every document change, including edits and undo (NR4.10). The status `source-changed` is what the UI shows as "source changed". Nothing writes it to the document. `unresolved` and `missing` after a confident-match failure need `matching.ts` (**[TO BUILD]**).

| Status | Condition |
|---|---|
| authored | no `origin` |
| detached | `origin.detached` |
| ai-new | `method: "ai-new"` |
| in-sync | content hash equals `generatedHash` (rule and ai alike) and no ref is source-changed |
| source-changed | matching the ref's stored `text` against the current source (§3.4) finds that text gone or changed (the match is not `exact` with unchanged text), content not edited |
| edited | content hash differs from `generatedHash`, sources unchanged |
| baseline-unknown | no `generatedHash` (for example a block created before this change). Reported as not edited, baseline unknown: it shows no "edited" state, it is NOT eligible for "Update all unedited", and a single-block update asks for the second confirmation (§8.3) |
| edited-and-source-changed | both |
| unresolved | a ref has candidates but no confident match |
| missing | a ref has no match, or its block is gone |

Rows of derived tables have the same statuses from `rowRefs`.

`baseline-unknown` is a flag combined with the other statuses (a block can be `baseline-unknown` and `source-changed`). It is the single rule for a missing `generatedHash`: `linkStatus` reports not-edited-but-unknown, and eligibility (`planUpdate`, §8.3) excludes it. Both modules must use this rule (see pending code changes, §20).

Because ref `text` and `aligned` stay as generated until an explicit update, "Keep mine" or a push, `source-changed` cannot be derived from `text !== aligned`. It is computed by `resolveRefs` against the current source. After "Keep mine" or a push refreshes `text` and `aligned`, the block no longer shows "source changed" (see §8.2 for the consequence).

### 3.4 Source matching (`src/core/views/matching.ts`) **[TO BUILD]**

Matching uses the transaction itself, not list position. `resolveRefs(prev, next)` sees both versions of every changed source block. It only computes where each ref now points and which refs are unresolved. It never writes derived content. It is used for statuses, "Choose source", and to prepare update Proposals (§8).

For an `item` ref (block B changed from `prevItems` to `nextItems`):

1. **Exact.** The ref's `text` occurs in `nextItems`. Use the `occurrence`th identical copy. Resolved, no change.
2. **Anchored gap.** Find the longest common subsequence of byte-identical items between `prevItems` and `nextItems`. These are anchors. Between two anchors, the unmatched old items and unmatched new items form a gap.
   - A 1:1 gap whose similarity is at least 0.6 resolves.
   - A larger gap resolves a pair only if its similarity is at least 0.75, clearly beats the next best candidate by at least 0.15, and is a mutual best match.
3. **Relocation.** If block B was deleted or changed and the exact text now occurs exactly once among source blocks in the same transaction (a split or merge moved it to a neighbour), resolve it to that block. The ref's `blockId` is updated.
4. **Otherwise** the ref is `unresolved` if candidates with similarity at least 0.4 exist, else `missing`.

Rules that apply throughout:
- Similarity is token-based on text with inline markers stripped (Jaccard on lowercased words, combined with a normalized edit-distance ratio, taking the lower of the two).
- Position is used only to choose which of several identical texts is meant (`occurrence`).
- Match kinds, in order of the steps above: `exact` (step 1), `anchored` (step 2), `relocated` (step 3) and `similar` (a unique, clearly better similarity match among unmatched items, as in NR4.7). Only `exact`, `anchored` and `relocated` are confident enough for "Update all unedited" (§8.3). `similar` is accepted by an explicit single-block update and by "Keep mine". `unresolved` and `missing` are never guessed.
- Reordering (approved wording, P10): reordering the source items NEVER makes a ref resolve to a DIFFERENT source item (different text). A ref MAY become `unresolved` or `missing` after a reorder when the evidence is insufficient, and an exact match stays exact. Matching is not made more aggressive to preserve a match (no threshold changes).
- If the result is `unresolved` or `missing`, `text` is **not** updated and the derived content is not changed.
- `span` refs use steps 1 and 3 only (same or adjacent block, exact, unique). They have no similarity step.
- `title` refs always resolve, because there is one title.
- `block` refs resolve by id.
- Edits arrive after the Text editor's idle commit, so most commits change one item slightly. Large rewrites become `unresolved`, and the user is offered "Choose source" (candidates shown) or "Detach".

### 3.5 Cross-owner relationship rejection (NR3.7 to NR3.9) **[PARTIAL]**

Rule: a derived block is linked to its source only through `origin.refs`. A Relationship joins two blocks of the same owner and nothing else.

- **Shared validation** (`shared/document/relationshipRules.ts`, **[TO BUILD]**, pure): `findCrossOwnerRelationships(doc, ops)` returns every added or updated Relationship whose endpoints are owned by different views, resolving endpoint types from the document plus blocks added in the same Change_Set. It reuses `relationshipOwner` from `ownership.ts`.
- **Server** (**[PARTIAL]**): `validateOwnership` (V1) already rejects an added Relationship whose endpoints are not both owned by the target view, in the chat pipeline and in `routes/aiHandlers.ts`. The new function is called there first so the message names the cross-owner cause, and also for the legacy-edit diff path (§5.4), so that no Change_Set path can add a cross-owner Relationship. The error code is `cross-owner-relationship` and the Proposal is not created.
- **Rule extractors** (**[TO BUILD]**): they emit only same-owner Relationships (Mind Map hierarchy, Flowchart steps). The extractor test runs the same function over their output (NR3.9).
- **Client**: `applyAssistantChangeSet` runs it as a defensive check and refuses with the existing `invalid-relationship` error kind.
- **Existing documents**: stored cross-owner Relationships are preserved and hidden, as in §3.1. The rule applies to added or updated Relationships only.

### 3.6 Empty views and load/save preservation (NR1.6 to NR1.8, NR2.7, NR2.8) **[TO BUILD]**

- **Empty view** is a pure display state. `isEmptyView(doc, view)` is `blocksForView(doc, view).length === 0` and is computed, never stored. No code path creates, retypes, converts or removes a block because a view is empty. Opening an empty view runs no write.
- **Empty-state content** (`EmptyViewState`, shared by Grid, Mind Map and Flowchart): the count from `hiddenBlockCount(doc, view)` and the name of the view that shows the rest ("The Grid shows tables. This document has 14 blocks that other views show. They are in Text."), plus three actions: rule-based extraction (produces a Proposal), "Improve with AI" (produces a Proposal), and "Add manually" (creates one block of the type the view owns, NR2.8). Text is never empty in this sense: it shows its own blocks, and `WelcomePanel` still covers the no-document case (NR13.3). **[EXISTS]** for `WelcomePanel`.
- **Load** never writes. `loadDocument` reads and validates only. Hydration for display must not mutate or re-save the stored object.
- **Decision (O11): unknown fields are preserved, never silently discarded** (NR1.8, NR14.5). The current `OmniDocumentSchema` strips unknown keys, so a load that parses the document and a save that sends the parsed copy would drop them. The test comes first (T4.11): a fixture with unknown fields at the top-level document, block, relationship and `views` entry levels is loaded, edited and saved, and every unknown field must be present afterwards. If the test fails, the save path is fixed so that existing data is preserved. Where the preservation is implemented: in the schema layer (`shared/document/schema.ts`), by `passthrough` (or an explicit keep list) on the document, block, relationship and `views` entry schemas, and, if the client re-parses on load, by a merge-on-save in the store save path that writes the originally loaded object with only the edited parts replaced. The implementation task names the exact place after the test shows which step drops the fields. The check uses fixtures only, never the original documents. The risk is listed in §15.
- **Save** after an edit preserves every unrelated block, relationship, `views.*.nodePositions` entry and unknown field. The store's save sends the full current document, including unknown fields (see the decision above). A test saves a text-only fixture with Grid, Mind Map and Flowchart empty and compares the stored bytes of all unrelated parts (NR14.5). Fixtures only.

## 4. Strict sandbox isolation **[EXISTS]**

Built: `OMNI_DATA_DIR`, `PORT`, the sandbox guard in `server/src/config.ts`, `SandboxBadge`, `/api/health` with sandbox info, and `.sandbox/` with e2e scripts. The launcher, fixtures and `verify` command should be checked against §4.2 when tasks are executed; nothing here changes in v3.

Goal: no implementation, test or script command reads or writes the original stored documents.

### 4.1 Configuration
- `OMNI_DATA_DIR` is the data **root**. The server uses `<root>/documents` and `<root>/history`. The default stays `<cwd>/data`, so production behaviour is unchanged.
- `PORT` (default 3001) and `VITE_API_URL` (default `http://localhost:3001`) become configurable. `API_URL` in `api.ts` currently hardcodes the port.
- Sandbox root: `<repo>/.sandbox/data` (gitignored). Sandbox server port: **3101**. Sandbox frontend uses `VITE_API_URL=http://localhost:3101`. The real server on 3001 is never started by implementation work.

### 4.2 Launcher and scripts
- A single Node launcher, `scripts/sandbox.mjs`, with subcommands `seed`, `server`, `web` and `verify`. It sets the environment itself (no new dependency). Root `package.json` gets `sandbox:*` scripts.
- `seed` writes documents from hand-written fixtures in `fixtures/sandbox/` with new UUIDs and a "[Sandbox]" title prefix. It does **not** read the original documents. The fixtures are written from content already seen in the inspection, so no command opens the originals.
- `verify` checks that the sandbox server answers on 3101 with `sandbox: true`, that its document list contains neither protected id, and that the frontend env points to 3101.

### 4.3 Guards
- `OMNI_SANDBOX=1` makes the storage module refuse to start unless `OMNI_DATA_DIR` is set explicitly. It also refuses when the real path of the data root equals or lies inside `<repo>/server/data`.
- The same guard runs under tests. `vitest` gets a setup file that sets `OMNI_SANDBOX=1` and gives each run its own temporary root.
- `/api/health` returns `sandbox: boolean` and a data-root label. The header shows a visible "SANDBOX" badge and the server port, so a person can see which server the frontend is using.
- Protected ids are a constant used by `verify` and the seed script. A document with a protected id anywhere in sandbox storage is a failure.

### 4.4 Original documents
- Implementation does not open, hash, copy, migrate, repair or delete them.
- Recommended for you, outside this work: make an offline copy of the whole `server/data/documents` folder now and record file hashes. `npm run verify:originals` (read-only hashing, run by you only) can be added if you want it. It is not part of any automated command.
- Their shapes are covered by hand-written fixtures: the intact original (a source-only document) and the damaged shape (a few concept blocks and one heading).

## 5. Server storage and history **[EXISTS]**

Built in `server/src/storage/documentStorage.ts` and `routes/documents.ts` (snapshot, verify, prune, restore, remove, `SNAPSHOT_FAILED`). Unchanged in v3. Legacy endpoint changes in §5.4 are **[PARTIAL]**: `routes/aiHandlers.ts` already validates ownership and source protection; the diff to a Change_Set and the 422 for view-owned changes should be confirmed during implementation.

### 5.1 Storage module (`server/src/storage/documentStorage.ts`)
All document file access moves here: `list`, `read`, `create`, `overwrite`, `remove`, `history`, `restore`. `index.ts` and `routes/ai.ts` stop building paths themselves. Operations on one document id run under an in-process lock, so snapshot-then-write is one unit.

**`overwrite(id, doc)`:**
1. Read the existing file as raw bytes.
2. Create the snapshot: a new file in `<root>/history/<id>/`, opened with exclusive create (`wx`), written with the exact bytes, fsynced and closed.
3. Re-read the snapshot and compare with the original bytes and SHA-256. Any mismatch means failure.
4. Only then write the new document with `writeJsonAtomic`.
5. After success, prune that document's snapshots to the newest 50. A prune failure is logged and does not fail the save.

**Fail closed.** If steps 1 to 3 fail, the overwrite is not attempted. The request returns HTTP 500 with `code: "SNAPSHOT_FAILED"` and the stored file is unchanged.

**Naming and collisions.** `<13-digit epoch ms>-<4-digit counter>-<8 hex random>.json`. Names sort chronologically. `wx` never replaces an existing snapshot. On `EEXIST` a new random suffix is tried, up to 5 times, then the operation fails closed.

**Every overwrite is snapshotted.** There is no time throttle and no content-shrink condition. Document files are small, and data preservation is prioritized over storage.

**`remove(id)`:** snapshot first (same verified path), then unlink. If the snapshot fails, nothing is deleted.

**`restore(id, versionId)`:** `versionId` is validated against the snapshot name pattern. If a live file exists, it is snapshotted first (fail closed). The snapshot bytes are then written to the live file through a temporary file and atomic rename, so the restored file is byte-identical to the snapshot. A document deleted earlier can be restored the same way.

**`create(id, doc)`:** fails if a file exists for that id. It is used by `POST /api/documents` and by legacy `/generate`.

**Endpoints:**
- `GET /api/documents/:id/history` returns `[{ versionId, savedAt, title, blockCount }]`, newest first.
- `POST /api/documents/:id/history/:versionId/restore`.
- Existing routes keep their paths and response shapes. `PUT` can now also return `SNAPSHOT_FAILED`.

### 5.2 Retention depth (see contradiction C14)
Every save snapshots, and autosave saves often, so 50 snapshots may cover only the last few minutes of editing. This follows your instruction (latest 50). Pinning "milestone" snapshots outside the 50 limit is not approved and out of scope (O8). It is not built, and no task implements it. The 50-snapshot retention is unchanged.

### 5.3 What snapshots do not cover
Snapshots protect the file. In-memory undo still covers AI changes in the open session. The generic `PUT` cannot distinguish a legitimate delete from a harmful one, so the protection against AI harm lives in the Proposal flow (§6).

### 5.4 Legacy endpoints
- **`POST /api/ai/edit`**
  - Phase 1 (safety): it never writes. It runs the model and returns `{ success, persisted: false, document: <proposed>, message }` with a `Deprecation` header. The store's `editAIDocument` no longer replaces the open document, and reports that legacy edit needs the Proposal flow.
  - Phase 5: the server diffs original against the result (blocks and relationships by id, plus title) into a Change_Set with `expected` snapshots, validates it with rules V1 to V3 and V7 as target view Text, and returns `{ changeSet, warnings }` as well. Changes touching view-owned blocks are rejected with HTTP 422 and a message to use chat. The model's `views` positions are ignored. The client shows the result as a Proposal.
  - Freshness (O2, NR5.14): the legacy-edit Proposal carries a freshness snapshot built on the client from the document revision the request was generated against (the diffed target blocks, plus the title for `setTitle`), and it is re-checked at Apply by the same store check as every other Proposal (§6.4). The route cannot bypass stale protection.
- **`POST /api/ai/generate`:** is proposal-only. It writes nothing and returns HTTP 200 with `{ success: true, persisted: false, document, changeSet, warnings }`, where the Change_Set fills an empty document with the generated one. The client creates the document only if the user approves. A result that fails the origin, Change_Set or cross-view relationship checks returns HTTP 422 with `persisted: false`. For a new document there is no existing document to go stale (NR5.15). The new-document Proposal applies only if the target id still does not exist, and `create` enforces this at apply time.
- Nothing in the product depends on either route at runtime (investigated). Long-term status is decided after the chat flow ships.

## 6. Proposals (preview before apply) **[PARTIAL]**

### 6.1 Types

Existing (`src/store/proposalStore.ts`): `source: "assistant" | "legacy-edit" | "legacy-generate"`, `status: "pending" | "applied" | "discarded" | "failed"`, `baseDocument`, `baseFingerprint`, `changeSet`, `warnings`, `intent`, `targetView`, `selectedBlockIds`, `scopeExpansion`, `requestMessageId`. `classifyChangeSet` computes `risk`.

To build (additions, shown with the existing fields):

```ts
Proposal = {
  // existing fields stay
  source: "assistant" | "extractor" | "update" | "legacy-edit" | "legacy-generate";  // "extractor" and "update" are new
  intent?: "generate" | "edit" | "convert" | "extract" | "update";                   // "extract" and "update" are new
  selectionRole?: "target" | "source";
  freshness: FreshnessSnapshot;               // new, captured at generation (§6.4)
  status: "pending" | "applied" | "discarded" | "stale" | "failed";   // "stale" is new
  staleReasons?: StaleReason[];               // new, set while status is "stale"
}
risk = "additive" | "modifies-view" | "modifies-source" | "destructive"
```

`baseFingerprint` and `assessFreshness` no longer decide staleness (§6.4), because a whole-document fingerprint marks a Proposal stale after any edit, including unrelated ones (NR5.13). The existing `documentId` check stays for "other document". `baseDocument` is kept for the before and after preview.

`classifyChangeSet` must also return `modifies-source` (second confirmation) when the Change_Set changes a derived block whose status is `edited` or an authored view block (NR5.3). **[TO BUILD]**, because today it only looks at source touches and deletions.

`classifyProposal(changeSet, doc)` computes risk on the client from the Change_Set and the current document, independent of the server:

| Risk | Condition |
|---|---|
| destructive | any `deleteBlock` or `deleteRelationship` that removes content |
| modifies-source | any update, move or title change on a source block or a table, or any block that is edited or authored in a view |
| modifies-view | updates to untouched derived blocks |
| additive | only additions |

`destructive` and `modifies-source` need a second confirmation that names the count and kind of what changes.

### 6.2 Flow
1. A chat response or a view's Extract or Update button builds a Proposal. Nothing is applied.
2. `ProposalCard` shows counts, a visual preview (Mind Map outline, Flowchart steps with branches, table mini-grid), before and after text for changes, struck-through removals, and warnings. AI-written content with no source is labelled.
3. **Apply** calls the existing `applyAssistantChangeSet`, which gives the Change_Set `expected` stale check, the scope re-check, one atomic change, saving and the undo record. Inside the same call, before anything is applied, the shared freshness re-check (§6.4) runs against the current document. A changed item makes the store refuse the apply with `stale-proposal` and leave the document and undo log unchanged. The second confirmation never skips this check. This replaces the `baseUpdatedAt` idea (see C4) and the whole-document fingerprint.
4. **Discard** marks it discarded. Sending a new message supersedes a pending Proposal.
5. A stale Proposal shows its reasons, has Apply disabled, and offers Regenerate. Regenerate builds a new Proposal with a new freshness snapshot from the current document, and supersedes the stale one.
6. Chat messages reference Proposals by id. View-originated Proposals show in a panel at the top of that view.
7. History sent to the model marks assistant messages whose Proposal is pending, discarded or stale with "(not applied)".

Partial acceptance per item is deferred.

### 6.3 Server validation (`assistantPipeline.validateOutput`) **[PARTIAL]**

Built: V1 ownership, source protection (V2 and V3 in effect), `allowedTargetViews`, scope check, origin passthrough. To build: V4, V5, the Limits checks (§6.5), the `extract` and `update` intents and `sources` resolution.

The model response gains optional `targetView` and `intent` (new values `extract` and `update`). Added blocks may carry `sources: [{ blockId, itemText?, spanText? }]`. The server resolves these into `origin` with fingerprints and `method: "ai"`. A block without `sources` in an `extract` or `convert` intent fails V4.

**Allowed target views are derived by the server**, not trusted from the model. The set is the request's active view, plus any view the user's message names (patterns for "mind map", "flowchart", "grid", "table", "spreadsheet", and explicit "in Text" or "text view"). The model's `targetView` must be in that set, otherwise the output is rejected with a message telling the user which view to switch to or name.

| Rule | Check |
|---|---|
| V1 Ownership | Added block types belong to `targetView`. Update, delete and move targets are owned by `targetView`. Added relationships connect two blocks of that owner. `updateBlock` cannot change type across owners. `setTitle` only when target is Text. |
| V2 Additive | For `generate` into a non-Text view, `convert` and `extract`: any `updateBlock`, `deleteBlock`, `moveBlock`, `deleteRelationship` or `setTitle` is rejected. |
| V3 Source diff | Simulate the apply. Every source block (and the title) present before must be present and identical after, unless the target is Text and the block is explicitly targeted. |
| V4 Provenance | For `extract` and `convert`, each added view block cites at least one existing source block, and `itemText` or `spanText` must occur exactly in it. |
| V5 Support | Content words of a label must occur in the cited sources. At least 70% passes. 50 to 69% passes with a "paraphrased, check it" warning. Below 50% is rejected. Yes, No, Other and similar branch labels, and relationship labels, are exempt. |
| V6 Shape | Structure caps from `EXTRACTION_LIMITS.size`: Mind Map depth 4, 10 children, 60 nodes. Tables 100 rows, 12 columns. Text length limits and the copy rule come from the Limits module (§6.5), not from V6. |
| V7 Cross-owner links | No added or updated Relationship joins blocks of different owners (§3.5). |

- `generate` from scratch skips V4 and V5. Those blocks get `method: "ai-new"` and a warning "New content written by the AI, not from your text".
- Failures feed the existing one-retry loop with the rule messages.
- V5 is lexical and cannot catch every semantic invention. The preview is the main defense.
- An empty `operations` list is valid, for example "No process found".
- Selection role (source-scope selection is DEFERRED, NR6.9, O10): extraction uses the whole document. A selection acts as **target scope** for the active view only (existing rules). It never restricts which sources an extraction may cite, and a request with a selection and a different target view is not treated as source scope. The client's defensive check in `applyAssistantChangeSet` keeps the target-scope behaviour.
- Update requests (O1, NR6.16): an `update` Proposal is produced only from an explicit user selection or explicit user action. A plain chat message without a selection does not produce update operations on derived blocks. The server rejects an `update` intent whose `updateBlockIds` are empty, and the client sends `updateBlockIds` only from a selection or an action (§6.6).
- Prompts: the conversion rules that demand 100% of the facts are replaced by extraction rules (short labels, hierarchy, cite sources, empty result when there is no process, no invention). View labels are plain text. Leading block-level Markdown (`# `, `- `, `1. `) is stripped from list items and headings in the pipeline.

### 6.4 Proposal freshness (NR5.5, NR5.8 to NR5.13) **[TO BUILD]**

Replaces `documentFingerprint` staleness. Applies to every Proposal kind: `additive`, `modifies-view`, `modifies-source`, `destructive`, rule-extractor, AI, sync and update, legacy-edit.

**Freshness snapshot** (`shared/document/freshness.ts`, pure, no React). It records only what the Proposal depends on:

```ts
FreshnessItem =
  | { kind: "title"; hash: string }                                           // cited by a title ref, or renamed by setTitle
  | { kind: "block"; blockId: string; role: "source" | "target" | "derived"; hash: string }
        // source: a cited source block. target: a block the Change_Set updates, deletes or moves.
        // derived: for an update Proposal, the derived block being updated (hash of its full content)
  | { kind: "item" | "span"; blockId: string; text: string; occurrence?: number }  // cited list item or text span
  | { kind: "ref"; blockId: string; refIndex: number; text: string; aligned: string } // an origin ref of a derived block the Proposal cites or updates
  | { kind: "relationship"; relationshipId: string; hash: string }            // a Relationship the Proposal updates or deletes
FreshnessSnapshot = { documentId: string; items: FreshnessItem[] }            // no timestamps, deterministic
```

- `captureFreshness(doc, changeSet, citedRefs): FreshnessSnapshot` builds the snapshot at generation. It is called by the store when it creates the Proposal (`proposalStore.add`), for chat, extractor, update and legacy-edit Proposals alike. `citedRefs` comes from the added blocks' `origin.refs` and from the server's resolved `sources`.
- For an update Proposal it also records, for each updated derived block, a `derived` block item (full content hash, so a manual edit is detected) and the `ref` items of its origin.
- Items not listed are not part of the snapshot. Edits to them are irrelevant (NR5.13). Insertion indexes of added blocks are not part of it either: an added block is placed at its index clamped to the current length.

**Pure re-check** (same file): `checkFreshness(snapshot, doc): { state: "fresh" } | { state: "stale"; reasons: StaleReason[] }`.

```ts
StaleReason = { kind: "other-document" | "title-changed" | "source-changed" | "source-deleted" | "ref-unresolved"
              | "target-changed" | "target-deleted" | "derived-changed" | "relationship-changed";
                id?: string; message: string }   // message names what changed, in plain words
```

- `block` items compare the hash of the current block with the recorded hash (missing means `*-deleted`).
- `item` and `span` items must still occur in the named block, the `occurrence`th time. A source moved to another block by a split or merge, or text edited out of the item, means `ref-unresolved`. Reordering other items changes nothing.
- `ref` items compare the derived block's current ref `text` and `aligned`.
- `title` compares the hash of the current title.
- The function is deterministic and has no side effects, so the UI and the store call exactly the same code. A Proposal for another document is `other-document`.

**No pathway bypasses the check (O2, NR5.14).** Every route that produces a Proposal for an existing document goes through the same freshness check: chat, rule extractors, sync and update (including explicit rule updates), and the legacy `/api/ai/edit` route. A legacy edit Proposal carries a freshness snapshot built from the document revision it was generated against, captured by `proposalStore.add` like every other Proposal, and re-checked at Apply. Every apply entry point in the document store (`applyAssistantChangeSet` and any other store action that applies a Proposal or Change_Set coming from an AI or extractor pathway) calls `checkFreshness`. A confirmed push from a derived node (`pushToSource`, §8.4) is also an apply entry point: it applies its Change_Set through `applyAssistantChangeSet` and goes through the same freshness and apply path, so it is listed in the enumeration (T3.23) and is NOT excluded as a "non-apply path". A test enumerates these entry points (P22). `/api/ai/generate` creating a new document is the one exception by nature: there is no existing document to go stale. Its Proposal applies only if the target id still does not exist (NR5.15).

**Three enforcement points, one function:**
1. **Immediate (NR5.12).** `src/store/proposalFreshness.ts` subscribes once to `useDocumentStore` (the same pattern as the existing subscription in `selectionStore.ts`). On each document change it re-checks every pending Proposal of that document, but only when a changed block id, the title, or a changed Relationship appears in some snapshot, so unrelated edits cost nothing. A Proposal found stale gets `status: "stale"` and `staleReasons`. A stale Proposal found fresh again (for example after an undo that restores the content) returns to `pending`. Edits still held in the pending-edit registry reach the document at the existing idle commit or flush, which is when the Proposal turns stale.
2. **UI.** `ProposalCard` and the update confirmation read `status` and `staleReasons` from the store. They no longer call `assessFreshness`. Apply is disabled while stale, the reasons are shown, and Regenerate is offered. The second-confirmation checkbox is disabled while stale.
3. **Apply time, in the store (NR5.11).** `documentStore.applyAssistantChangeSet` takes the Proposal's `freshness` snapshot in its options (replacing `baseFingerprint`). After pending edits are flushed, and before the existing Change_Set `expected` check, it calls `checkFreshness`. If stale it returns `{ ok: false, error: { kind: "stale-proposal", reasons } }` and leaves the document, the saved file and the undo log unchanged. `confirmedSourceChange` is evaluated after this check, so it cannot bypass it. `proposalActions.applyProposal` keeps its mapping to `reason: "stale"`.
   - Making the snapshot a required option for Proposals (and having only non-Proposal callers omit it) means the guarantee does not depend on the UI. Direct store calls with a stale snapshot are refused.
   - The existing Change_Set `expected` check stays as the second layer for `update`, `delete` and `move` operations.

**What the freshness rules do for each kind**

| Kind | Snapshot contents |
|---|---|
| `additive` extractor or AI | cited sources (`item`, `span`, `block`, `title`) and their origin refs |
| `modifies-view` | the above, plus `target` blocks it updates or moves, and `relationship` items it changes |
| `modifies-source` and `destructive` | the above, plus the source or deleted blocks as `target` |
| update Proposal (NR4.4, NR6.16) | each updated derived block as `derived` and its `ref` items, and the sources it derives from |
| legacy-edit | the `target` blocks from the diffed Change_Set, plus the title when `setTitle` is present, taken from the document revision the edit was generated against |
| legacy-generate (new document) | no snapshot items: no existing document can go stale. Applies only if the target id still does not exist (NR5.15) |

**What does not make a Proposal stale:** an edit to a block that is not in the snapshot, node drags and `nodePositions` changes, the save timestamp, and additions elsewhere in the document (NR5.13).

### 6.5 Shared Limits module (NR6.10 to NR6.16) **[TO BUILD]**

One file, `shared/assistant/limits.ts`, holds every extraction conciseness constant. Server validators and client rule extractors import it. No other file defines these numbers (NR6.10).

```ts
EXTRACTION_LIMITS = {
  label:  { targetWords: 12, hardWords: 25, hardChars: 160 },        // Mind Map and Flowchart labels
  cell:   { targetChars: 80, hardChars: 200, hardSentences: 3 },
  header: { hardChars: 60 },
  copy:   { minSourceWords: 25, nearCopyRatio: 0.9 },                // whole source paragraph or item longer than 25 words
  size:   { mindMapDepth: 4, mindMapChildren: 10, mindMapNodes: 60, tableRows: 100, tableColumns: 12 },
}
```

- **Measurement (NR6.14).** All checks run on plain text from `toPlain()` (marker-free, §11), so `**bold**` markers do not count. They are not applied to Text-view blocks or to authored blocks (no `origin`), and they are not applied when a user edits a label by hand.
- **Functions** (pure): `checkLabel(text)`, `checkCell(text)`, `checkHeader(text)`, `checkCopy(text, sourceTexts)`. Each returns `ok`, `warn` (between target and hard limit, with a message for the Proposal) or `reject` (with a reason fed to the model retry loop).
  - Label: more than 25 words or 160 characters rejects. More than 12 words warns.
  - Cell: more than 200 characters or 3 sentences rejects. More than 80 characters warns. Sentences are counted on `.`, `!`, `?` followed by whitespace or end, ignoring decimals and common abbreviations.
  - Header: more than 60 characters rejects.
  - Copy: a derived label or cell is rejected when its normalized text (lowercase, markers and punctuation stripped, whitespace collapsed) equals the normalized text of a source paragraph or list item of more than 25 words, is a prefix of it, or contains at least 90% of it. See open question O6 about the prefix case.
- **Server:** `validateOutput` calls these after V4 and V5 for `extract`, `convert` and `update` intents, for blocks that carry `origin`. Warnings go into the Proposal's `warnings`. This replaces the old V6 label caps (60 and 80 characters) and the 200-character cell cap with the Limits constants. The structure caps (`size`) stay in V6.
- **Client extractors:** `deriveLabel` and the table builder import the same constants so extractor output passes the server rules. Output that would exceed a hard limit is shortened for the label with the full text kept in `origin` (§7). A test runs every extractor output through the same `check*` functions.
- **Key terms (NR6.15):** a `warnKeyTerms(citedSources, extractedText, reply)` function lists heading text and bold spans of cited sources that appear in neither the extracted content nor the reply. It only adds a warning and never rejects.

### 6.6 Update intent (NR6.16) **[TO BUILD]**

`update` is a separate intent from `convert` and `extract`. V2 (additive-only) stays as written for those two.

- **Decision (O1, recorded):** an `update` Proposal is produced only from an explicit user selection or explicit user action (per-block "Update from text", "Update all unedited"). A plain chat message without a selection, such as "update the mind map", SHALL NOT produce update operations on derived blocks. The server rejects an `update` intent with empty `updateBlockIds`, and when a chat message has no selection and no explicit action the client does not send the `update` intent, so a model response that contains operations on derived blocks is rejected by V2 (convert and extract) or by the update-intent check.
- The request carries `updateBlockIds`, the derived blocks the user selected for update. The server rejects any `update` response that has an operation other than `updateBlock` on a listed id (no add, delete, move, relationship or title operations).
- An update may change only the derived block's `content` and its `origin` bookkeeping (`generatedHash`, ref `text` and `aligned`, `method` when the update was made by the AI). It never changes a source block. `generatedHash` is recomputed from the final content only when the update is applied successfully, never for a failed, stale or discarded Proposal (§3.2).
- Source support (V5), provenance (V4) and the Limits module apply to the new content.
- The Proposal records the freshness snapshot in §6.4 with `derived` and `ref` items.
- Rule-method updates are produced on the client by `planUpdate(block, doc)` (§8.2). They are Proposals of `source: "update"` and are shown in a compact before and after confirmation. They use the same snapshot, the same store check and the same apply path.

## 7. Extractors (`src/core/views/extract/`) **[TO BUILD]**

Pure functions returning a Change_Set plus stats for the preview. They run only on a click and always produce a Proposal. Re-running with derived blocks already present produces additions only. Labels use plain text (inline markers stripped) and a deterministic `deriveLabel`, so an explicit update (§8) can reproduce them. All output must pass the Limits checks (§6.5) and the cross-owner check (§3.5). A label that is cut or shortened is not pushable (§8.4). Extractors emit no Relationship between a derived block and its source: the link is `origin.refs` only.

**Mind Map.** Root: a `concept` with a `title` ref, labelled with the document title. Headings become branches by level, each under the nearest earlier heading of lower level. List items become leaves: the part before `: `, ` – ` or ` - ` when it is at most 6 words, otherwise a leading phrase of up to 6 words. Bold terms of at most 5 words in paragraphs become leaves. Plain paragraphs with no key terms yield nothing, and the stats say so. A heading with no children is dropped, unless that would leave no nodes. Caps: depth 4, 10 children, 60 nodes, with counts of what was skipped.

**Flowchart.** A section scores: ordered list +3, process-cue heading (steps, how to, what to do, procedure, workflow, stages, checklist) +2, sequence words in at least half the items +2, three or more sequence cues in a paragraph +2. Score 3 or more is a process. Steps come from list items as `process` blocks joined by `next`. A decision is created only when one item states both outcomes ("If X, … otherwise …"). The "No" path is never invented. Sections that qualify only through paragraph cues are reported as "possible process, use AI". If nothing qualifies, the view says so and offers manual add or AI. Items longer than 70 characters are shortened for the label only (full text in `origin`). Start and end shapes are computed from graph position.

**Grid.** A list becomes a table when it has at least 2 items and at least 60% split into term and description. Columns are Term and Description, `content.title` is the heading, and `rowKeys` plus `rowRefs` link each row to its list item. Items without a delimiter keep the term and leave the description empty. Up to 100 rows.

## 8. Synchronization (`src/core/views/sync.ts`, `matching.ts`) **[TO BUILD]**

Synchronization is explicit. A source edit never changes a derived block (NR4.4, NR4.12). There is no `reconcile` that rewrites content and no automatic refresh. Earlier versions of this design described one. It is removed.

### 8.1 Where it runs
Nothing runs inside document store actions. Source-changed status is a pure function of the document (`linkStatus`, §3.3, extended with `resolveRefs`, §3.4). Every view reads it during render, so it is recomputed after every edit, Change_Set apply and undo (NR4.10) without any extra step. Cost is proportional to the derived blocks on screen.

Because no store action edits derived blocks, the Phase-3 plan to migrate every store action behind a `commit(prev, next)` function is dropped.

### 8.2 Rules

| Event | Behaviour |
|---|---|
| Source block, item or title edited | Only the source changes. Each derived block citing it shows "source changed" (status computed). Ref `text`, `aligned`, content and `generatedHash` are all untouched. |
| Source block deleted | Derived blocks stay, with status "source missing". |
| Source cannot be matched confidently | Status `unresolved` (candidates) or `missing` (none). Content kept. Offers "Choose source" and "Detach". |
| New source content added | No new nodes. The user may run Extract again, which gives an additions-only Proposal. |
| Derived block edited in its view | Only that block changes. Status becomes "edited". Text is untouched. |
| Derived block deleted | Only that block and its relationships go. Mind Map children are re-attached to the deleted node's parent. |
| Undo of any change | Statuses are recomputed from the restored document. |
| User action "Update from text" (one block) | Builds an update Proposal (§8.3). |
| User action "Update all unedited" | Builds one update Proposal for the eligible blocks the user can see (§8.3). |
| User action "Keep mine" | Refreshes the source reference (approved) through a normal document edit. For each ref that now resolves with a confident match (`exact`, `anchored`, `relocated` or `similar`), it sets the ref's `blockId`, `occurrence`, `text` and `aligned` to the current matched source (a title ref to the current title, a block ref to the current content hash). For a ref that is `unresolved` or `missing` it is NOT guessed: only `aligned = text` is applied and the status stays `unresolved` or `missing`. Derived tables: rows whose `rowRefs` now match confidently are refreshed the same way, other rows are left as they are. Content, type and `generatedHash` never change. |
| User action "Detach" | Sets `detached`. |
| User action "Choose source" | For `unresolved` or `missing`: the user picks a candidate, and the ref is updated. |
| User action "Update text to match" (push) | See §8.4. |

"Keep mine", "Detach" and "Choose source" change only `origin` bookkeeping of the one block, go through the normal edit path, and are recorded like any edit.

**Intentional consequence of "Keep mine".** It clears the outdated-content ("source changed") warning for that block, because the user accepts the current state. The derived content may then no longer reflect the current source, and a later explicit update recomputes from the current source. A block that was `baseline-unknown` stays so: "Keep mine" does not set `generatedHash`.

### 8.3 Explicit updates (NR4.4, NR4.5, NR4.6, NR4.10, NR6.16)

`planUpdate(blockIds, doc)` is a pure function in `sync.ts` that returns, per block, either `{ ok: true, changes, before, after, refs }` or `{ ok: false, reason }`. It never writes.

- **Eligibility for "Update all unedited":** the block is visible in the current view, its content hash equals `generatedHash`, no pending draft exists for it (checked through the pending-edit registry under `node:<doc>:<block>`), `method` is not `ai-new`, it is not `detached`, and every ref resolved by an `exact`, `anchored` or `relocated` match (§3.4 steps 1 to 3). This applies to rule-method and AI-method blocks alike. A `similar` (similarity-step) match is NOT eligible for bulk updates: the block is skipped with reason `low-confidence`. An edited block (content hash differs from `generatedHash`) is skipped with reason `edited`, and a block with no `generatedHash` (baseline unknown, §3.3) is not eligible either. A single-block update has no such restriction except that an edited or baseline-unknown block needs the second confirmation (NR5.3), a block with unresolved refs cannot be updated until a source is chosen, and an explicit single-block update may act on a `similar` match because the user sees the before and after confirmation.
- **Rule-method blocks.** `planUpdate` recomputes the derived content with the same extractor code (`deriveLabel`, table row builder) from the current sources. The result is wrapped in a Proposal of `source: "update"`, shown as a compact before and after confirmation (title, old and new text per block, and the second-confirmation checkbox when an edited block would be overwritten).
- **AI-method blocks.** The user starts an update from the block, from a selection, or from "Update all unedited" (explicit action only, O1). A chat message without a selection never starts an update. The client sends the `update` intent with `updateBlockIds` (§6.6). The result is a normal chat Proposal. AI-derived updates never write directly. After a successful apply, `generatedHash` is set from the final content (§3.2); a failed, stale or discarded Proposal leaves it unchanged. Manual edits of AI blocks are detected by comparing the content hash with `generatedHash`, as for rule blocks.
- **Apply.** Both routes use `applyAssistantChangeSet`, so the freshness check (§6.4), scope check, Change_Set `expected` check, save and undo record all apply. The update therefore has an undo record (NR4.10). The update changes `content`, `generatedHash`, and the refs' `text` and `aligned`. Nothing else.
- **Stale.** The snapshot holds the derived block's content hash and its refs. If the source or the derived block changed after generation, the Proposal is stale and cannot be applied, including through the second confirmation (NR4.4).
- **Derived tables.** Updated row by row with `rowRefs`. Rows whose cells still match their `generatedHash` are eligible. Edited rows show "source changed" and need a per-row explicit update. This applies only while the table keeps the shape in `origin.shape` (two columns) and `rowKeys` match `rows`. Otherwise the table shows "mapping broken" and no update is offered.
- **Removed from the previous design:** automatic refresh of untouched blocks, the claim that reconcile output is excluded from the AI undo log, and the rule that reconcile reruns after undo to refresh nodes back. Undo now restores exactly what the Change_Set changed, and statuses follow from the document.

### 8.4 Push to Text (explicit)
`pushPlan(block)` returns `{ ok, location, before, after }` or `{ ok: false, reason }`. A push is available only when the mapping is reversible and the source resolves exactly:
- a heading label (whole heading text)
- the term part of a `Term: description` item, written back using `origin.delimiter`
- a full ordered-step text, when the label was not shortened
- the Mind Map root, through the document title

It is unavailable when the label was shortened, when the source contains inline markers that the plain label would drop, or when the ref is unresolved. The UI shows the source location with before and after text and requires Confirm.

**Apply path (decision).** A confirmed push (`pushToSource(blockId, options)`) goes through the normal document-change path (`applyAssistantChangeSet`, §6.4): it builds a Change_Set that updates the source block (or the title) and the derived block's origin bookkeeping, and applies it with `applyAssistantChangeSet`. It is the one allowed "confirmed push from a derived node" (NR1.1 rule c, NR4.3). It is classified `modifies-source`, so it needs the explicit before and after confirmation and `ConfirmedSourceChange` semantics. The freshness and stale checks (§6.4) apply as for any change: the plan the user saw must still be fresh at apply time. It creates one Undo_Log entry. Undo restores the source text and the derived block's origin bookkeeping, and statuses are recomputed afterwards (NR4.10). It also updates the pushed ref's `text` and `aligned` (and the row `generatedHash` for table rows), as before. No `commit(prev, next)` function exists (§8.1).
- **`options.shown` is mandatory.** `options.shown` is the plan the user reviewed (source location, before, after, edit). A missing `shown` is rejected with reason `missing-shown`, and a `shown` that differs from the fresh re-plan is rejected with reason `stale`. Both rejections happen before anything changes. The fresh re-plan check is retained. The confirmation dialog must therefore pass the plan it displayed (T6.6).
- **Save failure.** If the save fails after the confirmation, the failure is reported and the document and the undo log stay consistent (the same behaviour as any Change_Set apply, NR5.4): the user can retry the push or undo it.
- **Not confirmed.** A push without confirmation changes nothing.

### 8.5 Selection across views
`translateSelection(ids, fromView, toView, doc)` maps through `origin`. Selecting a source block highlights its derived nodes, and the reverse. Chat `selectedContext` uses the active view's selection.

## 9. Contradiction register

These were found by cross-checking the schema, proposal pipeline, synchronization rules and ownership rules. Each is resolved in this design.

| # | Contradiction | Resolution | Where |
|---|---|---|---|
| C1 | `origin.refs` required at least one ref, but AI-written blocks have no source, and you asked that every generated block identify its source. | `method: "ai-new"` with no refs is allowed and is always labelled. Rule and AI extraction blocks require refs. | §3.2 |
| C2 | A table has one source list, but you asked for the source list item. Table-level `origin` cannot say which item a row came from. | `rowKeys` and `origin.rowRefs`. Mismatch means unlinked, not guessed. | §3.2 |
| C3 | v1 paired changed items by position when counts matched, contradicting "do not rely on position". | Matching uses exact text, anchored diff plus similarity, relocation. Position only distinguishes identical texts. | §3.4 |
| C4 | v1 used `baseUpdatedAt` for staleness. The server rewrites `updatedAt`, and additive Proposals have no `expected`. | Dropped. Staleness is the freshness snapshot (v3, §6.4) for every Proposal kind, plus `expected` for update, delete and move operations as a second layer. | §6.2, §6.4 |
| C5 | Selection scope requires added blocks to connect to selected blocks, so "extract the selected text into a Mind Map" was impossible. | Resolved by whole-document extraction. A selection is target scope for the active view only. Source-scope selection is DEFERRED (NR6.9, O10). | §6.3 |
| C6 | v1 trusted the model's `targetView`, so a model could claim Text and gain edit rights. | The server derives the allowed set from the request and rejects anything outside it. | §6.3 |
| C7 | V2 (additive) conflicts with updating derived blocks. | An update is a separate `update` intent (AI blocks, §6.6) or a client-generated `update` Proposal (rule blocks, §8.3). `convert` and `extract` stay additive. Overwriting edited blocks is a per-block explicit action with the second confirmation. | §6.1, §6.6, §8.3 |
| C8 | **Superseded in v3.** Auto-refresh applied without preview, against "preview all changes". v2 treated it as a bounded exception (I3) approved in an earlier decision. | Superseded: NR4.4 and NR4.12 now forbid any side-effect change to a derived block, so there is no exception. A source edit only shows "source changed". Updates are explicit (per block or "Update all unedited"), AI blocks go through a Proposal, rule blocks through a before and after confirmation. I3 has no exception. | §1, §8 |
| C9 | **Superseded in v3.** Refresh happened outside undo records, which could cause false conflicts on undo. | Superseded: nothing runs outside a Change_Set. Explicit updates use `applyAssistantChangeSet`, so they are in the undo log (NR4.10), and statuses are recomputed from the document after undo. | §8.3 |
| C10 | The title is not a block but is a source. `setTitle` could rename it from a non-Text view. | Title counts as source. `setTitle` needs target Text and is classified `modifies-source`. | §6.1, §6.3 |
| C11 | The connect tool offers all four relationship types in both graph views, while conformance forbids `next` and `branch` in Mind Map and `parent-child` in Flowchart. Legacy documents also contain cross-owner relationships. | UI offers only the allowed types. Existing relationships are preserved, hidden or dimmed. | §3.1 |
| C12 | The client's defensive scope check assumes a fixed view and a target-scope selection. | It keeps the target-scope behaviour. Source-scope selection is deferred (O10). | §6.3 |
| C13 | Legacy `/edit` returns a whole document and has no view or intent, so V1 to V3 cannot apply directly. | Diff to a Change_Set, validate as target Text, reject view-owned changes with 422. | §5.4 |
| C14 | "Latest 50, every overwrite" gives shallow history under autosave, which may not reach back to a harmful AI apply. | Implemented as you specified. Milestone pinning is not approved and out of scope (O8). | §5.2 |
| C15 | `/generate` writes to disk without a Proposal, against I3. | I3 covers existing documents. `/generate` only creates a new file and fails if one exists. | §5.4 |
| C16 | Allowing `origin` on any block would let a source block have a source. | `origin` only on view-owned types, refs only to source blocks. | §3.2 |
| C17 | "Untouched" cannot be known while a Mind Map or Flowchart edit is in progress, because those edits bypass the pending-edit registry. | Node edits register as pending edits, and "Update all unedited" excludes blocks with a pending draft (v3: no automatic step exists). | §8.3 |
| C18 | The Text editor splits and merges blocks (Enter, Backspace), moving text to another block, which breaks refs by block id. | Relocation (§3.4 step 3): exact, unique, in the same transaction. Otherwise unresolved. | §3.4 |
| C19 | Chat history would present unapplied Proposals as if they had happened. | Messages are marked "(not applied)". | §6.2 |
| C20 | Text's type selector lets a paragraph become a Concept, which then vanishes from Text. | Selector limited to Text-owned kinds. | §3.1 |
| C21 | Old R8.6 ("same blocks in every view") and R3.20 conflict with ownership and extraction. | Marked superseded in the new requirements. | `requirements.md` |
| C22 | Push-back for shortened labels would lose text. | Push only for reversible mappings. | §8.4 |
| C23 | An explicit update of a derived table breaks if the user adds columns. | `origin.shape` check. Otherwise "mapping broken". | §8.3 |
| C24 | Seeding a sandbox by copying the originals would read them. | Hand-written fixtures. No command opens the originals. | §4.2 |

No unresolved contradictions remain in this design. C14 is a decision I'm asking you to take later, not a conflict.

## 10. Views

### 10.1 Grid (spreadsheet v1)
- Sheet tabs, one per table block (name from `content.title`, else "Sheet n"). Add, rename, delete with confirmation.
- Column-letter row, row numbers, frozen header row.
- Range selection (shift+click, shift+arrow), copy, cut and paste as tab-separated text (rows and columns grow as needed, with `rowKeys` kept), Delete clears, Ctrl+D fills down, Tab, Enter and arrow navigation, insert and delete rows and columns including a context menu, column resize, CSV export.
- Reuse: `tableUtils`, `gridCommit`, `CellEditor`, `tableNavigation`, the pending-edit flow. `TableEditor` is extended. New: `SheetTabs`, `Spreadsheet`, `clipboard.ts`, `rangeModel.ts`.
- The block-list Grid and its Type, ID and Links columns are removed. `gridModel.ts` is retired once unused, and its tests are ported or removed.
- Derived sheets show their source, a link status and "Update from text", "Open source", "Detach".
- Deferred: formulas, sorting, filtering, merged cells, charts.

### 10.2 Text
Renders `blocksForView`. While a block is edited, the editor is a plain textarea and its markers stay visible (§11). Insert and move indexes map through the visible subset. Chips show where a block is used ("Mind Map (3)"). Deleting a source with derived blocks warns that they will become "source missing" and are kept.

### 10.3 Mind Map
- Concept blocks only, tree layout left to right from `parent-child`, cycle-safe, several roots stacked, unconnected nodes in a side column.
- Positions saved only when dragged. Auto-layout clears them.
- Labels wrap to 2 or 3 lines with full text on hover.
- "Add child" creates an authored node. Deleting a node re-attaches its children to the deleted node's parent. Collapse and expand are UI state.
- A node inspector shows source, status and the actions in §8.2.

### 10.4 Flowchart
- Process and decision blocks only. Layered layout from `next` and `branch`, loops drawn as back edges, decision diamonds, labelled branch edges (edge labels become editable), computed start and end shapes.
- Empty state: "No process found" with extract and manual add.
- Labels render formatting when not edited. The label edit input shows the stored string with its markers (NR11.8).

### 10.5 Empty views
Grid, Mind Map and Flowchart show `EmptyViewState` when they own no block (§3.6). It is display only: it writes nothing, and it never converts or removes a block of another owner (NR1.6, NR2.7, NR2.8, NR10.5).

## 11. Inline formatting (`src/core/format/inline.ts`)
- `parseInline(text)` returns an AST (text, strong, em, code). It handles nesting, `***`, `__x__`, `_x_` at word boundaries, backslash escapes, and treats unmatched markers as literal text.
- `renderReact(ast)`, `renderSvg(ast)` (`<tspan>`), `toPlain(text)` and `serializeInline(ast)`. `serializeInline` writes the same marker format, and `parse(serialize(parse(x)))` equals `parse(x)`. A future WYSIWYG editor works on the AST and serializes to the same strings, so storage does not change.
- Used by Text display, Grid and table cells, the Text table preview, Mind Map and Flowchart labels, and chat messages. Output is React or SVG nodes, never injected HTML.
- While a block is edited in the Text view, markers stay visible as source (NR11.2). The Text editor remains a plain textarea. Contenteditable, hidden-marker editing and any WYSIWYG editor are explicitly deferred and out of scope (NR11.5). The AST module is the only preparation for them.
- Ctrl+B, Ctrl+I and Ctrl+E keep toggling markers around the selection, as they do today (NR11.6).
- When a block is not being edited, every view renders the markers as formatting (NR11.1). The inputs that edit a node label or a table cell in the other views show the raw stored string with its markers (NR11.8). A view switch never changes the stored string (NR11.7).
- The AI is told that view labels are plain text.

## 12. Floating chat and document creation
- **Chat.** `ChatDock` becomes `position: fixed`, bottom-right, outside the editor layout. Collapsed: a launcher with a pending badge and a dot when a Proposal waits. Expanded: about 400 by 560, capped to the viewport. A bottom sheet on narrow screens. `.app-content` and its flex layout leave `chat.css`. Esc collapses and returns focus to the launcher. Aria names "Expand chat" and "Collapse chat" stay. Send is disabled with an explanation when no saved document is open.
- **New Document.** A "New" control next to the title opens a small form (title, default "Untitled document") that calls the existing `createDocument` and opens the result. A "+ New document" button also tops the Documents sidebar. When no saved document is open, each view shows a welcome panel with Create and the recent documents. Rename (click title) and save status already exist.
- **History menu.** A header menu lists snapshots and offers restore after a confirmation.

## 13. Code plan

| Area | New | Modified |
|---|---|---|
| Sandbox | `scripts/sandbox.mjs`, `fixtures/sandbox/*.json`, vitest setup file | root `package.json`, `.gitignore`, `src/services/api.ts` |
| Server storage | `server/src/storage/documentStorage.ts`, `history.ts` | `server/src/index.ts`, `routes/ai.ts` |
| Model | `ownership.ts`, `origin` schema | `shared/document/schema.ts`, `shared/assistant/changeSet.ts`, `operations.ts`, `tableUtils.ts` |
| Views core | `src/core/views/{extract,matching,sync,selectionMap}.ts`, `layout/{tree,layers}.ts` | `linkStatus.ts` |
| Freshness and rules | `shared/document/freshness.ts`, `shared/document/relationshipRules.ts`, `src/store/proposalFreshness.ts` | `src/core/document/proposal.ts` (drop fingerprint staleness) |
| Format | `src/core/format/inline.ts` | `inlineFormat.tsx`, `blockUtils.ts` |
| Store | `proposalStore.ts` | `documentStore.ts` (freshness check in `applyAssistantChangeSet`, legacy actions; no `commit` migration, §8.1), `chatStore.ts` |
| AI and server | validators V1 to V7, `shared/assistant/limits.ts`, `update` intent, target-view derivation | `assistantPrompt.ts`, `assistantPipeline.ts`, `shared/assistant/{conformance,scope}.ts` |
| UI | `ProposalCard`, `SheetTabs`, `Spreadsheet`, `clipboard.ts`, `rangeModel.ts`, `NodeInspector`, `HistoryMenu`, `NewDocumentControl`, `WelcomePanel`, `SandboxBadge` | `TextView`, `TextBlock`, `MindMapView`, `FlowchartView`, `GridView`, `TableEditor`, `ChatDock`, `ChatPanel`, `InputBar`, `AppShell`, `chat.css`, `omni.css`, `App.tsx` |

**Reused unchanged:** `writeJsonAtomic`, the save queue, `applyChangeSet` and undo, `pendingEdits`, the selection model, `ConflictPrompt`, the pipeline's id assignment, hydration and retry loop.

## 14. Testing

- **Fixtures only.** Hand-written fixtures and temporary directories. A shared guard fails any test whose data root is inside `server/data`.
- **Storage:**
  - every overwrite creates a snapshot that equals the replaced file byte for byte
  - an injected snapshot failure leaves the document unchanged and returns `SNAPSHOT_FAILED`
  - a pre-existing file with a colliding snapshot name is never replaced
  - the 51st snapshot prunes the oldest, and a prune failure does not fail the save
  - snapshots happen before restore and delete, and the operation fails closed
  - restore reproduces the snapshot bytes and the parsed document exactly
  - concurrent writes to one document serialize and each produces a snapshot
  - the guard refuses the protected directory
- **Matching:** exact, small edit, reorder (never a different target; unresolved or missing is allowed; exact stays exact), delete-and-add-unrelated (must be unresolved), duplicates, split, merge, rewrite, anchored gaps with several items.
- **Sync:** every row of §8.2. A source edit changes only the source block and sets "source changed". "Update all unedited" skips edited (reason `edited`, rule and AI blocks), baseline-unknown, AI-new, detached, unresolved, pending-draft and `similar`-matched (reason `low-confidence`) blocks. AI blocks update only through a Proposal, rule blocks only through the before and after confirmation. An explicit update is one undo entry, and after undo the statuses are recomputed. Push preconditions, push through `applyAssistantChangeSet` with one undo entry (undo restores source and derived origin), mandatory `shown` (`missing-shown`, `stale`), save failure after confirm, unconfirmed push changes nothing. "Keep mine" refreshes confident refs (and confident table rows), leaves unresolved or missing refs unguessed, and never changes content or `generatedHash`. Source missing, "choose source".
- **Properties:** the correctness properties of §17. Random sequences of extract, apply, edit, delete, explicit update and undo never change source blocks except through Text actions. Derived blocks are byte-identical across any source edits without an explicit update.
- **Validators:** V1 to V7 each have accepting and rejecting cases, including V7 (cross-owner links, §3.5). Allowed-target derivation. Selection acts as target scope only (no source-scope test). The legacy edit diff.
- **Decision tests (required):** a plain chat message without a selection produces no update operations on derived blocks (P21, O1). An enumeration test shows that every apply entry point in the store goes through `checkFreshness`, that the legacy-edit Proposal carries a snapshot of its generating revision, and that a new-document `/generate` Proposal applies only if the target id does not exist (P22, O2). A fixture with unknown fields at the document, block, relationship and `views` entry levels survives load and save (P13, O11).
- **Views:** ownership filtering in each view. Extractors on the cybersecurity and AI-in-education fixtures, the "What to Do If Your Account Is Hacked" flow, no flowchart for informational text, tables from term and description lists. Layout cycles, multiple roots, loops. Spreadsheet clipboard and range logic. Inline format golden cases and the round trip.
- **Existing tests to change:** `viewSync`, `conversionDistinctness`, `modeConformance.property`, `textEditorModel`, `selection*View`, `chatUi`, `chatStore` flows that assumed auto-apply, `gridModel`, `documentLifecycle` and `saveStatus` for the legacy actions.
- **Manual pass in the sandbox:** browser layout, spreadsheet keyboard use, real-model output quality, and checking that the badge shows the sandbox server.

## 15. Risks

- V5 is lexical. The preview is the real defense.
- The spreadsheet is the largest UI change.
- The freshness check runs in the store's apply path and in a store subscription. A wrong snapshot would make Proposals stale too often or not often enough, so the snapshot builder is covered by the properties in §17.
- An explicit update of a derived block can overwrite edited content. It always needs the second confirmation, and undo restores it.
- The schema strips unknown keys today. If load or save drops unknown fields, existing data would be lost on the next save. T4.11 tests this first with fixtures and fixes the save path if the test fails (§3.6).
- Matching may mark many items `unresolved` after heavy rewrites. That is intended, and the user can choose a source.
- Windows can briefly lock files during snapshot and rename. Snapshot creation uses the same retry approach as `writeJsonAtomic`, and fails closed if retries run out.
- I cannot run a browser or the real model here, so layout and AI quality depend on your manual pass.
- Assumption: the spec lives in the empty `multi-view-ai-sync-formatting` folder that appeared today. It is easy to move.

## 16. Hosted operation

Decisions incorporated (continuing the table in section 0):

| # | Decision | Where |
|---|---|---|
| 16 | Real email-and-password accounts in hosted mode (no anonymous sessions), one central key, private per-account workspaces. Local and sandbox keep the implicit owner | 16.3, 16.4 |
| 17 | Verify the actual Gemini tier and data-use terms before public release. No assumption of privacy. A plain notice that AI sends content to Google | 16.7 |
| 18 | Budget set in backend configuration. Estimate first. Public access off until you approve the limit | 16.8 |
| 19 | Unverified accounts are deleted after 7 days. Verified accounts are not auto-deleted by default (operator flag) | 16.10 |
| 20 | Export and import in the first hosted version. Password reset by email replaces recovery links | 16.9, 16.3.5 |
| 21 | One server instance first | 16.2, NR15.17 |
| 22 | No automatic model switching. A model is changed only after live qualification | 16.6 |
| 23 | Flowchart scoring amended, whole-document extraction, spreadsheet Grid replaces the block-list Grid with every stored block preserved | 16.13 |

Priority: ordinary use must be simple. A user signs in once and then writes, extracts and uses AI. Security, privacy and cost protection run in the background and show up only when something is wrong. Nothing in this section is implemented. Deployment itself is out of scope.

### 16.1 What the server already provides, and what is missing

| Already in place | Missing for public use |
|---|---|
| Key read only on the server, never in the frontend | Accounts and sessions (16.3), so usage and documents have an owner |
| One `AIProvider` interface for every model call | A gateway around it (limits, ledger, queue, breaker) |
| Request validation, 60 s deadline, output validators | Gating of `/api/ai/generate` and `/api/ai/edit` (they call Gemini directly in `services/ai.ts`) |
| Every AI change is a Proposal | Owner-scoped storage (today `GET /api/documents` lists everything) |
| Storage behind `getStorage()` | Origin allow-list (today `cors()` allows every origin) |
| Config module with sandbox guard | Hosted mode config, relative API base URL, token usage reporting |

### 16.2 Modes

`OMNI_MODE=local` (default) behaves as today: one implicit owner, current data root rules, sandbox guard, generous gateway limits through the same code path. `OMNI_MODE=hosted` adds email-and-password accounts, owner-scoped storage and the strict start-up checks below. There are no anonymous sessions in hosted mode: every request to a document or AI route needs a signed-in, verified account. Variable names are provisional.

| Setting | Meaning | Rule |
|---|---|---|
| `OMNI_MODE` | `local` or `hosted` | default `local` |
| `OMNI_HOSTED_DATA_DIR` | hosted root: auth database, workspaces, ledger | must not be, or lie inside, `server/data`; checked before any file is touched |
| `PUBLIC_BASE_URL` | origin used in every emailed link | required in hosted mode, `https://` only |
| `OMNI_EMAIL_PROVIDER` | `smtp` or `api`, plus its credentials | required in hosted mode; credentials only in the environment or a secret store; `file` outbox is refused in hosted mode |
| `OMNI_EMAIL_FROM` | sender address on the operator's domain | required in hosted mode |
| `OMNI_UNVERIFIED_TTL_DAYS` | unverified account lifetime | 7 |
| `OMNI_DELETE_INACTIVE_DAYS` | optional auto-delete of inactive verified accounts | unset (off) |
| `OMNI_ALLOWED_ORIGINS` | explicit list | no wildcard; same-origin by default |
| `OMNI_AUTH_SECRET` | signs session cookies and tokens | required in hosted mode, at least 32 random bytes, never logged |
| `GEMINI_API_KEY` | the one shared key | server environment or secret store only |
| `GEMINI_MODEL` | the one model | chosen by the operator, see 16.6 |
| `AI_ENABLED` | kill switch | default on in local, off until configured in hosted |
| `AI_DAILY_BUDGET_USD` | daily spend ceiling | no silent default in hosted mode (see 16.8) |
| `OMNI_PUBLIC_RELEASE` | public access flag (the only release flag; `PUBLIC_RELEASE_APPROVED` was removed) | exactly `1` opens the release. Off by default: hosted start-up still succeeds, in the closed state (registration closed, AI kill switch on). A budget is always required in hosted mode |
| `OMNI_TRUST_PROXY` | trusted reverse-proxy hops | hosted only. Unset, `0` or `false`: none (default). A whole number 1 to 10, or `loopback`. The proxy must overwrite `X-Forwarded-For` |

### 16.3 Accounts and authentication

Hosted mode uses real email-and-password accounts (NR15). Anonymous sessions are removed. Local and sandbox mode have no accounts and no auth UI.

#### 16.3.1 Identity interface (A)

```ts
interface OwnerIdentity { ownerId: string; accountId: string; verified: boolean }
interface OwnerResolver { resolveOwner(req): Promise<OwnerIdentity | null> }
```

- **Local and sandbox resolver:** returns the implicit owner (`verified: true`) for every request. `ownerId` maps to the existing data root (16.4).
- **Hosted resolver:** reads the authenticated session through the auth library (16.3.2) and returns `ownerId = accountId` (random opaque id), or `null`.
- `requireAuth` answers 401 when `resolveOwner` is `null`. `requireVerified` answers 403 `email-not-verified` when `verified` is false. Document, history, export, import, AI and account routes use `requireVerified`; `/api/auth/*` is the only unauthenticated surface.
- `documentStorage` (per-owner root), the AI gateway (per-account ledger keys, fair-use limits) and the routes depend only on `OwnerIdentity` and these two middlewares. They never import the auth library, read cookies or look at emails. Swapping the library (fallback in 16.3.2) changes only the hosted resolver.

#### 16.3.2 Library choice (B)

No custom cryptography, hashing, token or session code is written. Recommended: **Better Auth** (maintained, TypeScript, Express integration through its Node request handler, email-and-password with email verification and password reset, database-backed sessions, built-in rate limiting, scrypt by default with a custom hasher option such as argon2id through `@node-rs/argon2`).

Research findings: Lucia was deprecated in March 2025, and the Auth.js project has folded into Better Auth, so neither is a safe base. Passport provides login strategies only and leaves sessions, verification and reset to us.

| Alternative | Why not chosen |
|---|---|
| Passport + express-session + argon2 | We would write verification, reset, throttling and session revocation ourselves. Kept as the fallback. |
| Auth.js | Folded into Better Auth. Aimed at OAuth and Next-style frameworks, weaker fit for Express email and password. |
| Lucia | Deprecated (March 2025). |

Adoption is subject to a short spike (T13.16). It must verify: Express 5 compatibility; cookie flags (httpOnly, Secure, SameSite=Lax, signed); session id rotation on login; verification and reset tokens stored hashed, expiring and single-use; uniform responses and timing for unknown emails; rate-limit configuration; custom password hasher and policy hooks (minimum 10, maximum 128, blocklist); revocation of all sessions on password reset; SQLite adapter support. If any item fails, fall back to Passport + express-session + a maintained argon2 binding behind the same `OwnerResolver`, and record the reason.

#### 16.3.3 Account store (C)

- One SQLite file (`better-sqlite3` through the library adapter) at `<hostedRoot>/auth/auth.sqlite`, never inside `server/data`. WAL mode. One server instance (NR15.17).
- Tables: users, sessions, verification and reset tokens (hashed), account security events, rate-limit counters.
- Account ids are random opaque ids, not emails. Email is stored normalized (trimmed, lowercase) with a unique index.
- Documents stay file-based under `<hostedRoot>/workspaces/<accountId>/documents/`, with history and snapshots under the same per-account root (`.../history`). The Phase 1 snapshot rules apply per account.
- The AI ledger stays file-based and is keyed by account id.
- Migrations are versioned SQL files. Start-up checks the schema version and refuses to run on a mismatch.
- No password, token or session id is ever logged, and logs carry no email (use the account id).
- The hosting checklist lists backups of the SQLite file (using the SQLite backup API, not a raw copy of a live WAL database) and of the whole hosted root.

#### 16.3.4 Email delivery (D)

```ts
interface EmailSender { send(msg: { to: string; subject: string; text: string; html?: string; tag: string }): Promise<void> }
```

- `FileOutboxSender`: sandbox and tests only. Writes each message to `.sandbox` or a configured directory and never sends. Refused when `OMNI_MODE=hosted`.
- `SmtpOrApiSender`: configured from the environment. The operator chooses the provider (for example Postmark, Resend, Amazon SES or any SMTP relay). The sender domain needs SPF, DKIM and DMARC (hosting checklist).
- No credentials in the repository. Templates are plain text first, HTML optional. Links use HTTPS and `PUBLIC_BASE_URL` only, never the request's Host header.
- A send failure never reveals whether the account exists (16.3.6) and is retried through a resend action. Bounce and complaint handling is deferred.

#### 16.3.5 Sessions and CSRF (E)

- Cookie `omni_session`: httpOnly, Secure, SameSite=Lax, signed with `OMNI_AUTH_SECRET`, path `/`, no Domain attribute. The value is an opaque id, never a path or an account id.
- The session id is regenerated on sign-in, password reset and password change. Idle lifetime 30 days (sliding), absolute lifetime 90 days (to be confirmed by the owner).
- Sign out revokes the current session. "Sign out everywhere" and password reset or change revoke all sessions of the account.
- Every state-changing request checks `Origin` (or `Referer`) against `OMNI_ALLOWED_ORIGINS`; a mismatch is rejected. SameSite=Lax is the second layer.
- No token is kept in `localStorage` or `sessionStorage`. `GET /api/auth/me` returns only `{ authenticated, emailVerified, email }` (email for display) and never the session id.
- Verification and reset links carry a one-time token. They expire (verification 24 h, reset 1 h, to confirm), are single-use, and the token is stored hashed. The landing page exchanges the token by POST, so a GET does not change state.

#### 16.3.6 Enumeration, brute-force and fixation controls (F)

- Sign-up, sign-in, resend and forgot-password give the same response and similar timing whether or not the email exists. Sign-up for an existing email sends a "you already have an account" email instead. Sign-in with an unknown email verifies against a dummy hash. Error text is generic ("Email or password is incorrect").
- Sign-in is throttled per account and per IP with progressive delay and a temporary lockout. Sign-up, resend-verification and forgot-password have their own per-address and per-account limits. Limits are stored in the SQLite counters so they survive a restart.
- Password policy: 10 to 128 characters, no composition rules, a blocklist of common passwords. The session id is regenerated at sign-in, so a fixed pre-login id is useless.

#### 16.3.7 Frontend (G)

- `AuthProvider` loads `/api/auth/me` once and exposes the state. Pages: sign-up, sign-in, verify-email landing, forgot password, reset password.
- Sign-up shows the AI privacy notice (16.7) before the account is created.
- Account menu: email, sign out, sign out everywhere, export, delete account (typed confirmation and password).
- In hosted mode a signed-out visitor sees only the sign-in and sign-up screen. A signed-in but unverified user sees a "check your email" screen with resend.
- Local and sandbox mode render no auth UI and make no `/api/auth` calls.


### 16.4 Owner-scoped storage

Every documents route takes the OwnerIdentity from
equireVerified (16.3.1) and passes its ownerId to the storage module. In hosted mode the root is <hostedRoot>/workspaces/<accountId>/ with documents/ and history/ below it. The account id is a random opaque id and never comes from a request path or body. The storage module addresses only that owner's folder. Listing, reading, saving, deleting, history, restore and export all stay inside it. A document id that belongs to another owner behaves like a missing one (404). The Phase 1 safety rules (verified byte-exact snapshot before every overwrite, restore and delete, fail closed) apply per owner and are unchanged. In local and sandbox mode the implicit owner maps to the existing data root, so `server/data/documents` and the sandbox behave exactly as now.

Fairness caps per workspace (document count, size per document, total size) are generous and are only reported to the user, in friendly words, when reached.

### 16.5 AI gateway

One server module wraps `AIProvider`. Every AI call goes through it, whatever its origin.

1. **Admission.** Take the account from `OwnerIdentity` (`requireVerified`) and the IP. Apply the existing request validation and size caps. In hosted mode the prompt cap is lower than today's 200,000 characters (to be set from the measured cost estimate).
2. **Fair use per account.** Ledger and limits are keyed by `accountId`, so a new browser or device gains nothing. A token-based allowance with a short-burst limit and a daily limit, and one AI request at a time per account. Small requests are cheap, so ordinary use never reaches it.
3. **Backstop per IP.** A looser limit across all owners behind one address, plus the sign-up and sign-in limits of 16.3.6.
4. **Global.** A request-rate cap below Gemini's tier limits, a daily budget, a bounded queue with a timeout, so a short spike only makes AI answer a little slower.
5. **Pressure steps.** Normal, then Conserving (shorter output and prompt caps, reuse of an identical answer for an unchanged document), then Paused (hard budget reached or kill switch).
6. **Circuit breaker.** Repeated upstream 429 or 5xx errors stop calls for a back-off period (honouring `Retry-After`). The upstream error and our own limits are told apart internally and look the same to the user.
7. **Accounting.** A pre-call estimate from the prompt size, corrected after the call from the model's reported token usage. The provider is extended to return that usage. The validation retry is a second billed call and counts. The ledger is a durable file (atomic writes) per day, so a restart cannot reset the budget.
   - Decision, deferred to Phase 13 (release gate, not implemented in cycle A): the ledger currently only logs write failures and keeps counting in memory. Repeated ledger-write failures MUST pause the gateway (fail closed, same friendly 'unavailable later' outcome, no counts shown) until persistence works again, before any hosted use (NR15.20, T13.15).
8. **Status.** `GET /api/ai/status` returns only `available` and, when not, `try: "soon" | "later"`. It never returns counts, limits, remaining quota or the model.

In local mode the same gateway runs with very generous limits, so local use is unaffected and the code path is tested every day.

### 16.6 One model, no automatic switching

The operator configures one model. The client is never told which. There is no automatic fallback to another model. Under cost pressure the gateway tightens limits, queues, reuses answers or pauses. A different model may be used only after a **qualification run**: the live suite (16.11) over the fixtures and realistic documents must show that the validators accept its output at an acceptable rate and that results are meaningful, and the result is recorded. Only a qualified model can be set. The currently configured default (`gemini-3.5-flash-lite`) is verified by the same run before any public use.

### 16.7 Privacy notice and tier verification (release gate)

- Do not assume documents are private. The actual tier decides how Google may use submitted content. Before public release, the current terms for the tier in use are read and recorded in a short report, and the owner confirms the tier and billing state in Google AI Studio.
- The notice is one plain sentence, for example: "When you use AI, the text of your document is sent to Google's Gemini service to produce the result." It is shown before the first AI use and is reachable from the chat panel afterwards. Its wording is updated to match the verified terms. It never says documents are private from the provider.

### 16.8 Cost estimate and budget approval (release gate)

- Measure real token use for each request type (chat edit, each extraction view, retry) with the selected model on the fixtures and realistic documents. Produce a written estimate: cost per request type, cost per typical user-day, and what a given daily budget buys in number of users.
- Set a conservative default for development and tests only. In hosted mode there is no silent default: the server refuses public mode without an explicit `AI_DAILY_BUDGET_USD` and the release flag.
- Public access stays off until the owner approves the spending limit. The server's budget is an estimate, so Google-side controls (API key restriction, quota cap, billing alerts) are listed in the hosting checklist as the real backstop.

### 16.9 Export, import and the account notice

- **Export:** one document, or all documents in one file. The file holds the documents as stored (schema-valid JSON), with a small header (format version, export date).
- **Import:** validates against the document schema, gives a new id on any collision, never replaces an existing document without confirmation and a verified snapshot, and applies size caps.
- **Notice** (account menu and the account-deletion dialog, one short line): "Your documents belong to your account and are removed when you delete it. You can export them at any time." Deleting an account removes its row, sessions and tokens, its workspace folder with history, and its ledger entries by account (the deletion cascade). A pre-deletion export is offered. Documents follow the account to any device after sign-in.

### 16.10 Retention

Unverified accounts older than 7 days (`OMNI_UNVERIFIED_TTL_DAYS`) are deleted with their sessions, tokens and workspace folder. Verified accounts are not deleted automatically unless the operator sets `OMNI_DELETE_INACTIVE_DAYS`, in which case last activity (written at most once a day) decides. The job runs only against the hosted root, supports a dry run, logs counts and no content or emails, and never runs in local or sandbox mode.

### 16.11 Testing

- **Mock provider (default suite):** gateway limits, queue, breaker, pressure steps, persistence across restart, start-up refusals, simulated multi-user load, export/import round trip, retention (unverified expiry, dry run).
- **Auth tests (mock `EmailSender` capturing messages, temporary SQLite file):** two-account isolation (documents, history, export, AI ledger, 404 for another account's ids); `requireAuth` and `requireVerified` on every route; enumeration uniformity (same status, body and similar timing for known and unknown emails on sign-up, sign-in, resend and forgot-password); sign-in throttling, progressive delay and lockout; session fixation (id changes at sign-in); cookie flags; verification and reset tokens (expiry, single use, stored hashed); session revocation on reset, change, sign out and sign out everywhere; account deletion cascade; origin check on state-changing requests; local mode has no auth routes or UI.
- **Leak checks:** the key, the model name and quota numbers never appear in responses, the frontend bundle, UI text, logs or reports. No password, token, session id or email appears in logs or error bodies, and `/api/auth/me` returns the display email only to its owner.
- **Live Gemini (opt-in command, not part of `vitest run`):** a preflight (key and model respond), then extraction through the gateway for the cybersecurity and AI-in-education fixtures and three authored realistic documents, then browser end-to-end through the sandbox server. It fails clearly if the key or configuration is missing and never falls back to mocks. Reports state "live", the number of calls and the tokens used, and redact secrets. Assertions are rules (additive only, provenance valid and accurate, originals byte-identical, empty flowchart for informational text, labels shorter than their source, real hierarchy), plus a written quality review.
- **Two-browser sandbox end-to-end:** two browser profiles sign up with the `FileOutboxSender`, verify through the outbox links, and confirm that neither sees the other's documents and that sign-out, reset and delete behave as designed.

### 16.12 What users see when AI is unavailable

| Situation | Message |
|---|---|
| Busy, breaker open, short limit | "AI is taking a short break. Try again in a few minutes. Everything else still works." |
| Daily cap reached or kill switch | "AI is resting for now and will be back later. You can keep writing, and Extract still works." |
| Document too long for AI | "This document is a bit long for AI to read in one go. Extract still works on any size." |
| Storage cap reached | "This workspace is full. Export or delete a few documents to make room." |

No message shows numbers, limits or a model name. A message never blocks editing.

### 16.13 Amendments to earlier sections (approved)

- **Flowchart scoring (section 7).** In addition to the scoring listed there, a section scores +1 when it has a process-cue heading and a list of three or more short, instruction-style items with no "Term: description" structure. The cue heading is required. A tips or best-practices list under an ordinary heading stays informational and yields no flowchart.
- **Selection role (section 6.3), DEFERRED (NR6.9).** Source-scope selection is deferred. Whole-document extraction remains the approved approach. A selection acts as target scope for the active view only. The target-scope rules for the active view are unchanged.
- **Grid (section 10.1).** The block-list Grid is replaced by the spreadsheet Grid. Before it is removed, a preservation audit lists each capability of the old Grid and either ports it (for example collapsing tables, converting non-standard tables after confirmation, inserting, moving and deleting tables) or records why it is intentionally dropped (the Type, ID and Links columns). A data test opens every stored table, including non-standard ones, and shows that no stored block or table changes.
- **Model fallback.** An automatic fallback to a cheaper model, suggested earlier in the hosted-operation discussion, is withdrawn (16.6).

### 16.14 Risks

- **Free tier data use.** If the key is on a tier where Google may use submitted content, strangers' documents could be used that way. The tier check (16.7) is a release gate for this reason.
- **Account takeover and lockout.** Password reset by email makes the mailbox the root of trust. Mitigated by single-use short-lived tokens, session revocation on reset and throttling. A user who loses both password and mailbox cannot recover the account.
- **Email deliverability.** Verification and reset fail silently if SPF, DKIM or DMARC are wrong. A resend action and a deliverability check in the hosting checklist reduce this. A secondary provider and bounce and complaint handling are deferred.
- **Auth library risk.** Better Auth is relatively young. The T13.16 spike and the `OwnerResolver` boundary allow a fallback to Passport + express-session + argon2.
- **SQLite and one instance.** The auth database is a single file on one instance, so backups (SQLite backup API) are part of the hosting checklist.
- **The budget is an estimate.** Token use is estimated before a call and corrected afterwards. Google-side limits are the real backstop.
- **One instance.** A single server is a single point of failure, and the hosted data root and ledger need regular backups (hosting checklist).
- **Many accounts to multiply allowances.** Fair use is per account, so sign-up is rate limited per address, email verification is required before any AI use, and the per-IP backstop and global budget still apply.
- **Quality varies with the model.** Output quality is checked by the live suite, and a model is changed only after it passes (16.6).
- **Ledger write failures.** Ledger write failures are only logged today; repeated failures must pause the gateway before hosted use (NR15.20, T13.15).

### 16.15 Out of scope

Deployment itself, social login, multi-factor authentication, passkeys, a secondary email provider, merging accounts, bounce and complaint handling, running more than one server instance, an external challenge service, and payments. Local and sandbox mode have no accounts.

## 17. Correctness properties **[TO BUILD]**

*A property is a characteristic or behavior that should hold true across all valid executions of a system. It is a formal statement about what the system should do. Properties are the bridge between the requirements and automated checks.*

Property-based testing applies to the pure modules here (freshness, matching, extraction, planning, limits, inline codec, document operations). It does not apply to layout, the spreadsheet look, the hosted gateway wiring or the live-model runs, which use example, integration or smoke tests (§14). Each property is one property-based test with at least 100 generated cases, with a comment `Feature: multi-view-ai-sync-formatting, Property N`. Suggested library: `fast-check`, already common for TypeScript. Fixtures only (I9).

**P1. Stale Proposals are refused for every kind.** For any Proposal of any kind (`additive`, `modifies-view`, `modifies-source`, `destructive`, rule-extractor, AI, update, legacy-edit) and any edit to a source block, list item, span, title, target block, derived block or Relationship in its freshness snapshot made after generation, `applyAssistantChangeSet` called directly on the store returns `stale-proposal`. The document, the saved file and the undo log are unchanged. The UI path gives the same result, and a second confirmation does not change it.
**Validates: Requirements NR5.5, NR5.8, NR5.10, NR5.11, NR14.10**

**P2. Pending Proposals become stale immediately and recover on undo.** For any pending Proposal and any relevant edit, its status is `stale` once the edit reaches the document and Apply is disabled, with a reason naming what changed. If an undo restores the snapshot content, the status returns to `pending`.
**Validates: Requirements NR5.9, NR5.12, NR14.12**

**P3. Unrelated edits do not make a Proposal stale.** For any Proposal and any edit, node drag, `nodePositions` change or block addition that touches no item of its freshness snapshot, the Proposal stays `pending` and can still be applied.
**Validates: Requirements NR5.13, NR14.11**

**P4. Update Proposals go stale on source or derived change.** For any update Proposal, a later change to a cited source, a change to the derived block being updated, or a source move or delete that leaves a ref unresolved makes the Proposal stale, and it cannot be applied, including through the second confirmation.
**Validates: Requirements NR4.4, NR6.16, NR14.12**

**P5. Source edits never change derived blocks.** For any document with derived blocks and any sequence of source edits (Text edits, block splits, merges, deletes, title edits) that contains no explicit update, every derived block is byte-identical before and after. Only computed statuses differ.
**Validates: Requirements NR4.4, NR4.6, NR4.12, NR14.6**

**P6. Source blocks are preserved.** For any generated sequence of extract, apply, node edit, node delete, explicit update and undo that has no Text-view action, every source block and the title are identical to the start.
**Validates: Requirements NR1.1, NR1.2, NR1.5, NR14.1**

**P7. Explicit update then undo restores.** For any derived block eligible for update, applying its update Proposal and then undoing yields a document equal to the one before the update, and the statuses computed afterwards equal the statuses computed before it.
**Validates: Requirements NR4.10**

**P8. "Update all unedited" selects only eligible blocks.** For any set of derived blocks, the plan includes exactly the blocks (rule-method and AI-method) that have a `generatedHash` equal to their content hash, with no pending draft, not `ai-new`, not detached and with every ref matched as `exact`, `anchored` or `relocated`. It never includes an edited block (skipped with reason `edited`), a block with no `generatedHash` (baseline unknown), or a block with a `similar` match (skipped with reason `low-confidence`).
**Validates: Requirements NR4.4, NR4.5, NR4.15, NR4.16**

**P9. Edited derived content is never silently overwritten.** For any edited derived block, no operation succeeds in changing its content without the explicit per-block action and the second confirmation.
**Validates: Requirements NR4.5, NR5.3**

**P10. Matching never guesses and never uses position alone.** For any previous and next version of a source block, a ref resolves only through exact text, the anchored diff, relocation or a unique clearly better similarity match. Otherwise it is `unresolved` or `missing`, with `text` and derived content unchanged. Reordering the source items never makes a ref resolve to a DIFFERENT source item (different text): between confident results the target text is the same, an exact match stays exact, and a ref MAY become `unresolved` or `missing` after a reorder when the evidence is insufficient. Matching is not made more aggressive to preserve a match (no threshold changes). This is the approved wording.
**Validates: Requirements NR4.7, NR4.8, NR4.17**

**P11. Unresolved and missing statuses.** For any source deletion, or source change that has no confident match, each affected derived block keeps its content and shows `missing` or `unresolved` as appropriate, and no derived block is deleted.
**Validates: Requirements NR4.8, NR4.9**

**P12. Cross-owner Relationships are rejected.** For any Change_Set that adds or updates a Relationship whose endpoints have different owners, `findCrossOwnerRelationships` reports it, the server returns `cross-owner-relationship`, and the client refuses the apply. For any rule-extractor output and any accepted AI output, no Relationship joins a derived block and a source block, and no `related` or other Relationship stands in for an origin ref.
**Validates: Requirements NR3.7, NR3.8, NR3.9, NR14.7**

**P13. Empty views and load/save preserve the document.** For any document, opening, switching to or leaving an empty view writes nothing and changes no block. Loading never writes the stored file. For any text-only document with the other views empty, load then edit then save leaves every unrelated block, relationship, node position and unknown field byte-equal.
**Validates: Requirements NR1.4, NR1.6, NR1.7, NR1.8, NR2.6, NR14.5**

**P14. Limits behaviour.** For any generated label, cell or header, `check*` returns `ok`, `warn` or `reject` according to the constants (12 and 25 words, 160 characters; 80 and 200 characters, 3 sentences; 60 header characters). Inline markers do not count. The limits are not applied to Text or authored blocks. A realistic long step such as "Check whether the customer account is verified before issuing a refund" passes. A pasted source paragraph of more than 25 words, a prefix of it, or a 90 percent near-copy is rejected.
**Validates: Requirements NR6.10, NR6.11, NR6.12, NR6.13, NR6.14, NR14.8**

**P15. Extractors respect the limits and support rules.** For any fixture document, every extractor output passes the shared Limits checks and adds no word that is absent from its cited sources, and an informational document yields no flowchart.
**Validates: Requirements NR6.1, NR6.2, NR6.3, NR6.5, NR6.6**

**P16. AI conversion and extraction are additive-only and ownership-valid.** For any model response in a `convert` or `extract` intent, validation rejects every `updateBlock`, `deleteBlock`, `moveBlock`, `deleteRelationship` and `setTitle`. Any target view outside the server-derived allowed set is rejected.
**Validates: Requirements NR6.7, NR6.8, NR2.5**

**P17. Update intent is bounded.** For any `update` response, validation accepts only `updateBlock` on a listed `updateBlockIds` entry that changes only `content` and origin bookkeeping.
**Validates: Requirements NR6.16**

**P18. Inline codec round trip and identity.** For any inline string, `parse(serialize(parse(x)))` equals `parse(x)`. For any string with no markers, `toPlain(x)` equals `x`. Rendering never produces injected HTML, and a view switch leaves the stored string unchanged.
**Validates: Requirements NR11.1, NR11.3, NR11.4, NR11.7**

**P19. Ownership filtering.** For any document, each view shows exactly the blocks it owns, and a stored cross-owner Relationship is preserved but not shown.
**Validates: Requirements NR2.1, NR2.2, NR2.3, NR2.4**

**P20. Snapshot-before-overwrite.** For any sequence of saves, restores and deletes on a temporary store, each successful overwrite has a byte-exact snapshot of the replaced file, at most 50 remain, and an injected snapshot failure leaves the document untouched.
**Validates: Requirements NR7.1, NR7.2, NR7.3, NR7.4, NR7.5, NR7.6**

**P21. Update Proposals only from explicit selection or action.** For any chat message with no selection and no explicit update action, including any text such as "update the mind map", the resulting Proposal (if any) contains no `updateBlock`, `deleteBlock` or `moveBlock` operation on a derived block, and the client sends no `update` intent. For any request with `updateBlockIds`, the accepted operations are limited to `updateBlock` on those ids.
**Validates: Requirements NR6.16, NR4.4, NR14.13**

**P22. No Proposal pathway bypasses freshness.** For any Proposal pathway in the enumerated list (chat, rule extractor, sync and update, explicit rule update, legacy `/api/ai/edit`) and any later edit to an item of its freshness snapshot, every apply entry point of the document store refuses the apply through `checkFreshness`, and the legacy-edit Proposal carries a snapshot of the revision it was generated against. For the new-document `/api/ai/generate` Proposal, apply succeeds only if the target id does not exist.
**Validates: Requirements NR5.14, NR5.15, NR5.11, NR14.14**

## 18. Open questions for you

| # | Question | Default if you do not answer |
|---|---|---|
| O1 | **DECIDED. NR6.16 update-intent scope.** An `update` Proposal is produced only from an explicit user selection or an explicit user action (per-block "Update from text", "Update all unedited"). A plain chat message without a selection, such as "update the mind map", does not produce update operations on derived blocks (§6.6, §8.3). Required test: T6.13 and P21. | Recorded decision, not open. |
| O2 | **DECIDED. Legacy routes and freshness.** Freshness covers every Proposal pathway, including the legacy routes. A legacy `/api/ai/edit` Proposal carries a freshness snapshot built from the document revision it was generated against and is re-checked at Apply. `/api/ai/generate` for a new document has no existing document to go stale and applies only if the target id still does not exist (§5.4, §6.4). No route bypasses the check. Required tests: T3.23, T5.9, P22. | Recorded decision, not open. |
| O3 | **DECIDED. Document structure.** The existing structure of `requirements.md`, `design.md` and `tasks.md` is kept. No template headings and no JSON dependency graph are added. The first heading "Technical design v2" and the other heading-format cleanup are deferred by user decision. | Recorded decision. Heading-format cleanup deferred. |
| O4 | **DEFERRED by user decision.** The status notes of the three files (design "DRAFT v3", requirements "DRAFT v2", tasks "DRAFT v3") are left for later. | Deferred by user decision, not edited. |
| O5 | **GEMINI settings.** `GEMINI_MODEL` stays at the current default and is not changed by this work (§16.6). | Unchanged. |
| O6 | **Prefix copy rule (NR6.13).** A label that is only a prefix of a long source paragraph is rejected. A short heading label that is a prefix of a long paragraph might be wanted. | Reject, as the requirement says. |
| O7 | **Shortened labels and "Update".** An update recomputes the label with `deriveLabel`. A user who shortened a label by hand has an `edited` block, so the second confirmation applies. | As written. |
| O8 | **Pinned snapshots (C14, §5.2).** Pinning milestone snapshots outside the 50 limit is **not approved and out of scope**. No task implements it. The existing 50-snapshot retention is unchanged. | Not approved, out of scope. |
| O9 | **Alignment of `tasks.md` and `requirements.md`.** Aligned with this design in the revision that applied the user decisions 1 to 9. The two "this revision" notes in `requirements.md` are historical and are left as they are. | Aligned. |
| O10 | **Source-scope selection (NR6.9).** DEFERRED. Whole-document extraction remains the approved approach. A selection acts as target scope for the active view only (§6.3, §16.13, T3.4). | Recorded decision. |
| O11 | **Unknown-field preservation (NR1.8, NR14.5).** Unknown fields at every level SHALL be preserved. Decision and mechanism in §3.6. Verified with fixtures only. | Recorded decision. |
| O12 | **DECIDED. Sync decisions 1 to 6.** (1) A confirmed push goes through `applyAssistantChangeSet` with one undo entry (§8.4). (2) `options.shown` is mandatory for a push (§8.4). (3) "Keep mine" refreshes confidently matched refs and leaves unresolved or missing refs unguessed (§8.2, §3.3). (4) The P10 reorder invariant is the weaker "never a different target" wording (§3.4, §17). (5) `generatedHash` is the baseline for rule and AI blocks, and a missing one means "baseline unknown" (§3.2, §3.3, §8.3). (6) "Update all unedited" accepts only exact, anchored and relocated matches (§8.3). | Recorded decision, not open. |

## 19. Phase order and dependencies (high level)

`tasks.md` follows this order. Correctness comes first, then the features that depend on it. Phases 0 to 4 are built, so their tasks verify what exists against v3 and add only the gaps in §0.1. They do not rebuild it.

| Order | Phase | Built? | What it does in v3 |
|---|---|---|---|
| 1 | 0 Sandbox | Built | Verify against §4.2 and §4.3 only. |
| 2 | 1 Storage safety | Built | Verify. No change. |
| 3 | 2 New Document | Built | Verify. No change. |
| 4 | 3 AI protection and Proposals | Partly built | Add the shared freshness module, the store subscription, the apply-time check, `stale` status, shared `relationshipRules` and V7, and risk classification for edited or authored view content (§3.5, §6.1, §6.4). Gate: P1 to P3, P12 and P16 pass and the apply-path enumeration test (T3.23) passes. P4 is closed in phase 8. |
| 5 | 4 Ownership and provenance | Built | Verify. Add `rowKeys` upkeep, empty-state content and the load and save preservation test (§3.6). |
| 6 | 9.1 inline module, then 12 AI gateway | To build | T9.1 (pure inline-format module including `toPlain`, §11) comes first, in cycle A, because the Limits checks need `toPlain`. Then the shared Limits module (§6.5, T12.9) and the single entry for all model calls. |
| 7 | 5 Extraction | To build | Extractors, V4 to V6, Limits, `extract` intent. Depends on freshness (phase 3) and Limits. |
| 8 | 6 Synchronization | To build | Matching, statuses, `planUpdate`, update Proposals, push. No refresh or reconcile. Depends on phases 3 and 5. P4, P5 to P11 and P21. |
| 9 | 7 to 10 | To build | Spreadsheet Grid, graph layouts, the rest of inline formatting (T9.2 to T9.7, §11), floating chat. T9.1 is already done in cycle A (row 6). The rest of Phase 9 runs in cycle C. |
| 10 | 13 Hosted workspaces | To build | Depends on phase 12 and the release gates in §16.7 and §16.8. |
| 11 | 11 Regression | To build | Full suite, build, manual sandbox pass. |

## 20. Differences from the previous design (v2 to v3)

| Area | v2 | v3 | Status |
|---|---|---|---|
| Synchronization | `reconcile` rewrote untouched rule-generated blocks automatically after source edits | No automatic change. "Source changed" status only. Explicit per-block or "Update all unedited" (§8) | Changed |
| Update path | Refresh Proposal and a bounded auto-refresh exception (C7, C8) | `update` intent for AI blocks, before and after confirmation for rule blocks, both through `applyAssistantChangeSet` (§6.6, §8.3) | Changed |
| Undo | Refresh output excluded from the undo log, rerun after undo (C9) | Updates are in the undo log, statuses recomputed after undo | Changed |
| `commit(prev, next)` migration | Planned for every store action | Dropped, because no store action edits derived blocks | Removed |
| Staleness | Whole-document fingerprint, additive Proposals only plus `expected` | Freshness snapshot, shared pure check, immediate staleness, store apply-time check, every Proposal kind (§6.4) | Changed |
| Proposal status | `pending`, `applied`, `discarded`, `failed` | Adds `stale` with reasons | Added |
| Invariants | I1 to I9 | I10 to I13 added (I3 exception removed) | Added |
| Cross-owner Relationships | Not specified | Rejected by shared validation (§3.5, V7) | Added |
| Empty views and load/save | Not specified | `EmptyViewState`, no write on empty views, preservation test (§3.6, §10.5) | Added |
| Limits | V6 label and cell caps in the validator | One `shared/assistant/limits.ts` module (§6.5) | Changed |
| Update intent | None | `update` intent and `updateBlockIds` (§6.6) | Added |
| Formatting | Marker behaviour described only for focus | Markers visible in the Text textarea, WYSIWYG deferred, Ctrl+B/I/E, raw strings in edit inputs elsewhere (§11) | Changed |
| Section 0.1 | None | What exists and what is to build | Added |
| Correctness properties, open questions, phases, differences | Missing, referenced but absent | Sections 17 to 20 | Added |
| Contradiction register | C1 to C24 | C4, C7 changed. C8 and C9 marked superseded. C17 updated | Changed |
| Sandbox (§4), storage (§5), ownership (§3.1), extractors (§7), views (§10.1 to 10.4), chat (§12), hosted operation (§16) | as in v2 | same, apart from small wording fixes | Unchanged |
| Push (§8.4) | Normal edit path with an undo record, no stated freshness rule | `applyAssistantChangeSet`, `modifies-source`, mandatory `shown`, freshness applies, listed as an apply entry point (§6.4) | Changed |
| Provenance schema (§3.2) | `generatedHash` required for rule only. `text` always tracks the current source, `text !== aligned` means source changed | `generatedHash` is the baseline for rule and AI. `text` and `aligned` are refreshed only by an explicit update, "Keep mine" or a push. Source changed is computed by matching (§3.3). **The comment in `shared/document/schema.ts` ("text always tracks the current source") is obsolete and must be amended when the next code task runs** | Changed |
| "Keep mine" (§8.2) | `aligned = text` | Refreshes confidently matched refs and rows, unresolved or missing refs are not guessed | Changed |
| Reorder property P10 (§17) | Reordering does not change which text a ref resolves to | Reordering never makes a ref resolve to a different item. Unresolved or missing is allowed | Changed |
| "Update all unedited" (§8.3) | "confident steps 1 to 3" | exact, anchored and relocated only. `similar` is skipped with `low-confidence`. Baseline-unknown blocks are not eligible | Changed |

### Pending code changes arising from these decisions

None of these is made by this spec edit. The related tasks stay unchecked or are not to be marked complete until the changes are made and reviewed.

1. **T6.5, push:** `pushToSource` applies through `applyAssistantChangeSet` (one undo entry, `modifies-source`, `ConfirmedSourceChange`, freshness check), `options.shown` mandatory (`missing-shown`, `stale`), plus the undo, save-failure, unconfirmed and source-protection tests. The confirmation dialog (T6.6) passes the plan it displayed.
2. **T6.15, "Keep mine":** `keepMineOrigin` refreshes confident refs (`blockId`, `occurrence`, `text`, `aligned`) and `rowRefs` of confident rows, applies only `aligned = text` to unresolved or missing refs, and never changes content, type or `generatedHash`. **Comment change in `shared/document/schema.ts` (one line):** replace "text always tracks the current source" with: `text` and `aligned` are the source text the derived content was generated from, refreshed only by an explicit update, "Keep mine" or a confirmed push; and update the `generatedHash` comment to "generated-content baseline for rule and ai blocks". This comment edit is listed here as pending and must be made when the next code task runs.
3. **T6.23, P10 test wording** to the approved "never a different target" text (the test already asserts no different target between confident results).
4. **generatedHash for AI blocks:** the pipeline or server that converts the model's `sources` into `origin` for added derived blocks sets `generatedHash` from the final plain content (T5.6, T5.7 follow-up, T6.13 contract). Align `linkStatus` and `sync.ts` on the baseline-unknown rule (T6.10, T6.11): `linkStatus` reports not-edited-but-unknown, `planUpdate` strict mode and bulk eligibility exclude it. List `pushToSource` in the apply-path enumeration (T3.23 classification).
5. **Status:** T6.5, T6.11, T6.15, T6.19 and T6.23 are implemented (or partly implemented) but must NOT be marked complete until items 1 to 4 are done and reviewed. T6.12, T6.13 and T6.21 are not started by this edit.
