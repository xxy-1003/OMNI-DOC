# Tasks: Omni multi-view architecture, extraction, sync and safety

Status: DRAFT v4. Aligned with `requirements.md` (NR1 to NR15, including the NR4.4, NR5.5 to NR5.13 and NR6.10 to NR6.16 amendments) and `design.md` v3. Nothing in this file has been executed.
Phases 0 to 4 already exist in the repository (design §0.1). Their tasks are now short "verify and add missing tests" tasks, except the gaps that §0.1 marks [PARTIAL] or [TO BUILD], which are real implementation tasks. Phases 5 to 13 are not started. Phases 12 and 13 (AI gateway, cost control, hosted workspaces) were added after the hosted-operation design was approved.
Requirements: `requirements.md` (NR1 to NR15). Design: `design.md` (section numbers in brackets). Properties: `design.md` §17 (P1 to P22).

## Working rules for every task

- Use only sandbox commands (`scripts/sandbox.mjs`) for the server and frontend. Never start the default server on port 3001. Never open, copy, hash, migrate or modify `e20774ad-f887-4638-afa8-dc248ba087ab`, `0fc38654-6740-4f58-a6b1-22aa9bf09812` or any file in `server/data`. No task in this file reads, writes or tests against `server/data`.
- Automated tests use temporary directories and hand-written fixtures (`fixtures/sandbox/`) only.
- Tests for properties, preservation, stale Proposals, undo and selection are **required**. They are marked `(required)` and are never optional. Other tests are written as in the previous version of this file. Property tests use `fast-check` (already a dependency), at least 100 cases each, with the comment `Feature: multi-view-ai-sync-formatting, Property N`.
- A task is done when its tests pass, `npm test` is green and the phase gate still holds.
- Verify-only tasks (marked `[VERIFY]`) cover parts that design §0.1 marks [EXISTS]. They read the existing code, confirm it meets the cited requirement, and add only the missing tests. They do not rebuild the part. If verification finds a gap, stop and report it instead of rewriting.
- Work is delivered in cycles: A (Phase 3 additions, Phase 4 additions, T9.1, Phase 12 core, 5 and 6), B (7 and 8), C (rest of 9, and 10), E (13), D (11). T9.1 (the pure inline-format module including `toPlain`) stays in cycle A because the Limits checks (T12.9) measure plain text and need `toPlain`, and the extractors (T5.1) need both. The rest of Phase 9 (T9.2 to T9.7) stays in cycle C. Each cycle ends with a stop for your review. Inside a cycle, a checkpoint needs a green suite and stops only on a failure or a decision that is yours.
- Real Gemini is used only by the opt-in live commands (T5.11 onward), with fixtures or authored realistic documents, never a stored original. The key is read on the server only and is redacted from every output. A live test that cannot run says so and is never replaced by a mocked result.
- Public access to the hosted site stays off until you approve the spending limit (T12.8), the tier verification (T13.9) and the release review (T13.14).
- Tasks marked (optional) can be skipped without breaking later phases.
- No task may add automatic refresh or reconcile of derived blocks. A source edit changes only the source block (I11). Derived blocks change only through an explicit update (§8).

Legend: `deps` = tasks that must be finished first. `NR` = requirement. `[VERIFY]` = verify and add missing tests. `P<n>` = correctness property in design §17.

## Task changes from the previous version

Added:
- Phase 1: T1.9 (P20).
- Phase 3: T3.23 (store apply path enumeration test, no pathway bypasses freshness), T3.11 (shared freshness module), T3.12 (snapshot capture and `stale` status), T3.13 (immediate staleness subscription), T3.14 (apply-time enforcement in the store, all Proposal kinds), T3.15 (UI disabled state, reasons, Regenerate), T3.16 (cross-owner relationship rejection, server and client), T3.17 (edited and authored view content risk), T3.18 to T3.22 (properties P1, P2, P3, P12, P16).
- Phase 4: T4.10 (empty-view state component), T4.11 (load and save preservation tests, P13), T4.12 (ownership filtering, P19).
- Phase 5: T5.14 (property P15), T5.15 (key-term warning), T5.16 (property P22).
- Phase 6: T6.10 (source-changed status computation and recompute after undo), T6.11 (`planUpdate`), T6.12 (rule-method update flow with before and after confirmation), T6.13 (AI update intent restricted to user-selected blocks), T6.14 ("Update all unedited"), T6.15 ("Keep mine", "Detach", "Choose source"), T6.16 (undo records for explicit updates), T6.17 to T6.24 (properties P17, P4, P5, P7, P8, P9, P10, P11, P21; see the list there).
- Phase 9: T9.6 (property P18), T9.7 (no contenteditable check).
- Phase 11: T11.8 (final checkpoint).
- Phase 12: T12.9 (shared Limits module and checks with warnings), T12.10 (property P14).

Rewritten:
- T3.4 (source-scope selection is deferred, target scope only), T3.7 and T3.8 (stale handling moves to T3.11 to T3.15), T4.2 (share provenance checks with the server), T4.4 (`unresolved` status moves to T6.10), T5.5 (empty state, freshness, `extractor` source), T5.6 (V7, Limits, warnings), T5.9 (freshness for legacy edit), T6.1, T6.4, T6.5, T6.6, T6.7, T6.9 (now P6), T7.1, T9.1 to T9.5, T11.2.

Removed (ids are retired, not reused):
- T6.2 (`reconcile`, automatic refresh of untouched nodes).
- T6.3 (`commit(prev, next)` migration of store actions and "reconcile output stays out of undo records").
- T6.8 ("Refresh from text"). Its additions-only re-run is covered by the re-run test in T5.2 and T5.5.

Verify-only (`[VERIFY]`, existing code): T0.1 to T0.7, T1.1 to T1.8, T2.1 to T2.5, T3.1, T3.2, T3.3, T3.5, T3.6, T3.9, T3.10, T4.1, T4.3, T4.5 to T4.9. T0.8 and T2.6 are unchanged manual steps.

Amended by sync decisions 1 to 6 (no renumbering, no checkbox changed; details in the tasks themselves and in design §20 "Pending code changes"):
- T6.5, T6.6: push through `applyAssistantChangeSet` (one undo entry, `modifies-source`, freshness applies), mandatory `options.shown` (`missing-shown`, `stale`), and the undo, save-failure, unconfirmed-push and source-protection tests. T3.23: `pushToSource` is listed as an apply entry point.
- T6.15: "Keep mine" refreshes confident refs and `rowRefs` (unresolved or missing refs only get `aligned = text`), plus the pending one-line comment change in `shared/document/schema.ts` ("text always tracks the current source" is obsolete).
- T6.23: P10 test and property wording now say reordering never resolves to a different item (unresolved or missing allowed).
- T5.6, T5.7 (follow-up), T6.10, T6.11, T6.13: `generatedHash` set for AI blocks where sources become `origin`, baseline-unknown rule shared by `linkStatus` and `sync.ts`, bulk updates accept only exact, anchored and relocated matches (T6.11, T6.14, T6.21, P8).
- Status: T6.5, T6.11, T6.15, T6.19 and T6.23 are implemented (or partly implemented) but are NOT to be marked complete until these changes are made and reviewed. T6.12, T6.13 and T6.21 are not started.

Unchanged: T0.8, T2.6, T5.1 to T5.4, T5.7, T5.8, T5.10 to T5.13, T7.2 to T7.8, T8.1 to T8.5, T10.1 to T10.4, T11.1, T11.3 to T11.7, T12.1 to T12.8. Phase 13 (T13.1 to T13.23) was revised for real email-and-password accounts, see Phase 13 and the Cycle E block.

---

## Phase 0: Sandbox and fixtures (safety setup) [EXISTS]

Gate: the sandbox server runs on its own port and data root, the frontend shows it, and a guard blocks the real data directory in sandbox and test mode.

- [x] **T0.1** `[VERIFY]` `OMNI_DATA_DIR`, `PORT` and `VITE_API_URL` configuration with unchanged defaults. [§4.1] NR7.8
  - Confirm `server/src/config.ts` and `src/services/api.ts`. Add a test only if default values or overrides are not covered (`sandboxConfig.test.ts`).
- [x] **T0.2** `[VERIFY]` Data-root guard: `OMNI_SANDBOX=1` refuses a missing `OMNI_DATA_DIR` and a root equal to or inside `<repo>/server/data` (real path, symlink, `..`). [§4.3] NR7.10
  - Confirm `sandboxGuard.test.ts` covers each case.
- [x] **T0.3** `[VERIFY]` `/api/health` returns `sandbox` and a data-root label. `SandboxBadge` shows port and "SANDBOX". [§4.3] NR7.9
  - Confirm `sandboxBadge.test.ts` and the health route test.
- [ ] **T0.4** `[VERIFY]` Hand-written fixtures in `fixtures/sandbox/` (AI-in-education, cybersecurity, damaged conversion, table, empty, legacy list-as-string). Check that none was copied from an original document. [§4.2] NR7.10, NR7.11
- [x] **T0.5** `[VERIFY]` `scripts/sandbox.mjs` (`seed`, `server`, `web`, `verify`), `sandbox:*` scripts, `.gitignore` entry. `seed` refuses protected ids and the protected directory. [§4.2] NR7.9, NR7.10
  - deps: T0.1, T0.2, T0.3, T0.4
- [x] **T0.6** `[VERIFY]` Vitest setup file sets `OMNI_SANDBOX=1` and a per-run temporary root, and fails any test whose data root is inside `server/data`. [§4.3, §14] NR7.10, NR14
  - deps: T0.2
- [x] **T0.7** `[VERIFY]` Baseline: full suite green with the setup file, and no existing test touches `server/data`. NR14.4
  - deps: T0.6
- [ ] **T0.8 (you)** Make an offline copy of `server/data/documents` and note file hashes. Optionally ask for a read-only `verify:originals` script that you run yourself. [§4.4]

## Phase 1: Storage safety and history [EXISTS]

Gate: no stored document can be overwritten, restored or deleted without a verified byte-exact snapshot, and the legacy edit route cannot write.

- [x] **T1.1** `[VERIFY]` `documentStorage` owns all file access (`list`, `read`, `create`, `overwrite`, `remove`) with a per-id lock. Existing routes keep paths and response shapes. [§5.1] NR7.7
  - deps: T0.1, T0.2
- [x] **T1.2** `[VERIFY]` Snapshot creation: exclusive create, byte-exact copy, fsync, SHA-256 read-back, collision-safe naming with bounded retries. [§5.1] NR7.1, NR7.2, NR7.3
  - deps: T1.1
- [x] **T1.3** `[VERIFY]` `overwrite` snapshots first and fails closed with `SNAPSHOT_FAILED` (HTTP 500). [§5.1] NR7.1, NR7.2
  - deps: T1.2
- [x] **T1.4** `[VERIFY]` Retention keeps the newest 50. A prune failure does not fail the save. [§5.1] NR7.4
  - deps: T1.3
- [x] **T1.5** `[VERIFY]` `remove` and `restore` snapshot first and fail closed. History and restore endpoints. Restore is byte-exact. [§5.1] NR7.5, NR7.6
  - deps: T1.3
- [x] **T1.6** `[VERIFY]` Concurrency test: parallel `PUT`s serialize, each snapshots. [§5.1] NR7.7
  - deps: T1.3
- [x] **T1.7** `[VERIFY]` Legacy `/api/ai/edit` is dry-run (`persisted: false`, `Deprecation` header). `editAIDocument` does not replace the open document. `/api/ai/generate` is proposal-only: it persists nothing and returns a generated document as a proposal. [§5.4] NR8.1, NR8.3
  - deps: T1.1
- [x] **T1.8** `[VERIFY]` Server tests for the legacy routes exist (`legacyAiRoutes.test.ts`). NR8
  - deps: T1.7
- [x] **T1.9 (required)** Property P20: for any sequence of saves, restores and deletes on a temporary store, every successful overwrite has a byte-exact snapshot of the replaced file, at most 50 remain, and an injected snapshot failure leaves the document untouched. Extend `storageSnapshots.test.ts` with a `fast-check` model. Temporary directories only. [§17 P20] NR7.1 to NR7.6
  - deps: T1.5, T1.6

## Phase 2: New Document [EXISTS]

Gate: with an empty sandbox, a user can create, name, edit and save a document, and see the history.

- [x] **T2.1** `[VERIFY]` `NewDocumentControl` near the title calls `createDocument` and opens the result. [§12] NR13.1, NR13.2
  - deps: T0.3
- [x] **T2.2** `[VERIFY]` "+ New document" at the top of the Documents sidebar, most recent first. NR13.1
  - deps: T2.1
- [x] **T2.3** `[VERIFY]` `WelcomePanel` in every view when no saved document is open. NR13.3
  - deps: T2.1
- [x] **T2.4** `[VERIFY]` `HistoryMenu` lists snapshots and restores after confirmation. [§12] NR7.5
  - deps: T1.5
- [x] **T2.5** `[VERIFY]` Chat Send is disabled with an explanation while no saved document is open. NR12.5
  - deps: T2.1
- [x] **T2.6** Manual check in the sandbox: create, rename, edit, reload, restore. NR13.2

## Phase 3: AI protection, Proposals and freshness (partly built)

Gate: no AI response changes a document without Apply, the server rejects non-additive, out-of-ownership or cross-owner output, a stale Proposal can never be applied, no store apply entry point bypasses the freshness check (T3.23), and P1 to P3, P12 and P16 pass. [design §19]

- [x] **T3.1** `[VERIFY]` `ownership.ts` (`ownerOf`, `blocksForView`, `visibleBlocksForView`, `hiddenBlockCount`, `relationshipOwner`, `canConnect`, `CONNECT_TYPES`) is shared and re-exported by `src/core/document/ownership.ts`. Add a test only if some block type lacks exactly one owner check. [§3.1] NR2
- [x] **T3.2** `[VERIFY]` Server derives the allowed target-view set from the request and accepts the model's `targetView` and `intent` only if allowed. [§6.3] NR6.8
  - Confirm tests cover phrase patterns, a Text request naming a mind map, and a Mind Map request trying to edit Text.
  - deps: T3.1
- [x] **T3.3** `[VERIFY]` V1 (ownership), V2 (additive) and V3 (source diff, title included) run in `assistantPipeline.ts` and `routes/aiHandlers.ts`, with retry messages. Add missing accept and reject tests: `updateBlock` changing a block's type to another owner, and the original data-loss shape (add concepts plus delete originals). [§6.3] NR1, NR6.7
  - deps: T3.1, T3.2
- [x] **T3.4** (rewritten) `[VERIFY]` Selection role: DEFERRED. Keep the existing target-scope `evaluateScope` and the client's defensive check. Source-scope selection is deferred (design §6.3, §16.13, O10): whole-document extraction remains the approved approach, and the selection acts as target scope for the active view only. Do not build the source-role check, and no other task may implement source-scope selection. Add a test that a request with a selection and a different target view is not treated as source scope and that the selection does not restrict which sources an extraction may cite. [§6.3, §16.13] NR6.9 (amended, deferred)
  - deps: T3.2
- [x] **T3.5** `[VERIFY]` Prompt carries the ownership and additive rules, no "100% of facts" rules, plain-text labels, `targetView` and `intent` fields. Leading block-level Markdown is stripped from list items and headings in the pipeline. The `extract` and `update` intents are added in T5.7 and T6.13, not here. [§6.3] NR6
  - deps: T3.3
- [x] **T3.6** `[VERIFY]` `classifyChangeSet` and the Proposal risk classes exist in `src/core/document/proposal.ts`. Edited and authored view content is handled by T3.17. [§6.1] NR5.3
  - deps: T3.1
- [x] **T3.7** (rewritten) `proposalStore` and `ProposalCard` exist (counts, before and after, struck-through removals, warnings, AI-written label, second confirmation). Add the missing visual previews only if you want them in this phase; otherwise leave them to T5.5. Staleness is no longer decided here: it moves to T3.11 to T3.15. [§6.2] NR5.2, NR5.3
  - deps: T3.6
- [x] **T3.8** (rewritten) `[VERIFY]` Chat creates a Proposal, never applies a response. Apply calls `applyAssistantChangeSet`. Discard, supersede on a new message, and "(not applied)" history marks work. Remove the old fingerprint-based stale handling in the same change as T3.14 and T3.15, not before. Update `changeSetStore`, `selectedContextE2E`, `scopeExpansionFlow` and `chatUi` tests only where they still assume auto-apply or `baseFingerprint`. [§6.2] NR5
  - deps: T3.7
- [x] **T3.9** `[VERIFY]` Preservation property test v1 (`viewPreservation.property.test.ts`, `proposalProtection.property.test.ts`): random Change_Sets plus apply and undo never change source blocks unless the target is Text and the user applied. NR14.1
  - deps: T3.3, T3.8
- [x] **T3.10** `[VERIFY]` The damaged-conversion fixture scenario: the model output that deleted originals is rejected by the server and cannot be applied by the client. NR1
  - deps: T3.8
- [x] **T3.11** Shared freshness module `shared/document/freshness.ts` (pure, no React): `FreshnessItem`, `FreshnessSnapshot`, `StaleReason`, `captureFreshness(doc, changeSet, citedRefs)` and `checkFreshness(snapshot, doc)`. Items: `title`, `block` (roles source, target, derived), `item`, `span`, `ref`, `relationship`. The snapshot has no timestamps. `item` and `span` items must still occur in the named block, the `occurrence`th time. Items not in the snapshot never make it stale. Re-export through `src/core/document`. [§6.4] NR5.5, NR5.8, NR5.13
  - Test: each item kind fresh and stale, each `StaleReason` kind, other-document, a moved or split source gives `ref-unresolved`, reordering other items changes nothing, node drags and `nodePositions` do not matter.
  - deps: T3.1, T4.1
- [x] **T3.12** Freshness snapshot capture for every Proposal kind. `proposalStore.add` calls `captureFreshness` for chat, extractor, update and legacy-edit Proposals. Add `freshness`, the `stale` status and `staleReasons` to `Proposal`, add the `extractor` and `update` sources and the `extract` and `update` intents, and drop `baseFingerprint` from `Proposal`, `chatStore` and the store options (keep `baseDocument` for the before and after preview). `citedRefs` comes from added blocks' `origin.refs`. For update Proposals the snapshot records each updated derived block (full content hash, role `derived`) and its `ref` items. [§6.1, §6.4] NR5.5
  - Test: snapshot contents per kind (design §6.4 table), capture is deterministic, legacy-edit records the diffed target blocks and the title for `setTitle`, taken from the document revision the edit was generated against.
  - deps: T3.11, T3.7
- [x] **T3.13** Immediate staleness. `src/store/proposalFreshness.ts` subscribes once to `useDocumentStore` (same pattern as `selectionStore.ts`). On each document change it re-checks pending Proposals of that document, only when a changed block id, the title or a changed Relationship appears in a snapshot. A stale Proposal gets `status: "stale"` and `staleReasons`. A stale Proposal found fresh again (for example after undo) returns to `pending`. Edits held in the pending-edit registry turn the Proposal stale when they reach the document at the idle commit or flush. [§6.4] NR5.12, NR5.13
  - Test (required): a Proposal pending during an edit of a relevant source becomes stale at once; an unrelated edit does not; undo restores `pending`.
  - deps: T3.12
- [x] **T3.14** Apply-time enforcement in the store for all Proposal kinds, including update Proposals. `documentStore.applyAssistantChangeSet` takes the Proposal's `freshness` snapshot in its options (replacing `baseFingerprint`). After pending edits are flushed and before the existing Change_Set `expected` check, it calls `checkFreshness`. If stale it returns `{ ok: false, error: { kind: "stale-proposal", reasons } }` and leaves the document, the saved file and the undo log unchanged. `confirmedSourceChange` is evaluated after this check. `proposalActions.applyProposal` keeps its mapping to `reason: "stale"`. Remove the whole-document fingerprint staleness. The `expected` check stays as the second layer. [§6.4] NR5.4, NR5.10, NR5.11
  - Test (required): direct store call with a stale snapshot is refused for each kind and each operation type; document, file and undo log unchanged; second confirmation does not bypass; a fresh snapshot after an unrelated edit still applies.
  - deps: T3.12
- [x] **T3.15** UI disabled state with reason and regenerate offer. `ProposalCard`, `LegacyProposalDock` and the update confirmation read `status` and `staleReasons` from the store and no longer call `assessFreshness`. While stale: Apply and the second-confirmation checkbox are disabled, the reason names what changed in plain words, and Regenerate is offered. Regenerate builds a new Proposal with a new snapshot from the current document and supersedes the stale one. Remove `assessFreshness` and its fingerprint logic from `proposal.ts`. [§6.2, §6.4] NR5.9
  - Test (required): rendering for fresh, stale, and recovered states; the checkbox is disabled while stale; Regenerate supersedes. Update `proposalCard`, `proposalFlow` and `proposalCore` tests that used `assessFreshness`.
  - deps: T3.13, T3.14
- [x] **T3.16** Cross-owner relationship rejection in shared validation (server and client). Add `shared/document/relationshipRules.ts` with a pure `findCrossOwnerRelationships(doc, ops)` that resolves endpoint types from the document plus blocks added in the same Change_Set, using `relationshipOwner`. Call it first in `validateOwnership` (V1), in `assistantPipeline.ts`, in `routes/aiHandlers.ts` and on the legacy-edit diff path. Server code `cross-owner-relationship`: no Proposal is created. Client: `applyAssistantChangeSet` refuses with `invalid-relationship`. Stored cross-owner relationships are preserved and hidden. [§3.5, §6.3 V7] NR3.7, NR3.8
  - Test (required): server rejection and client refusal; a `related` relationship from a derived block to its source is rejected; existing stored cross-owner relationships still load and are not rewritten.
  - deps: T3.1, T3.3
- [x] **T3.17** Risk classification for edited and authored view content. `classifyChangeSet` and `classifyProposal` return `modifies-source` (second confirmation) when a Change_Set changes a derived block whose status is `edited` or an authored view block. [§6.1] NR5.3
  - Test: each risk class including edited derived, authored view block, untouched derived (`modifies-view`) and title changes.
  - deps: T3.6, T4.4
- [x] **T3.18 (required)** Property P1: stale Proposals are refused for every kind. For any Proposal kind and any later edit to an item of its snapshot, store apply returns `stale-proposal`; document, saved file and undo log unchanged; the UI path gives the same result; the second confirmation does not change it. [§17 P1] NR5.5, NR5.8, NR5.10, NR5.11, NR14.10
  - deps: T3.14, T3.15
- [x] **T3.19 (required)** Property P2: pending Proposals become stale immediately and recover on undo, with a reason naming what changed. [§17 P2] NR5.9, NR5.12, NR14.12
  - deps: T3.13, T3.15
- [x] **T3.20 (required)** Property P3: an edit, node drag, `nodePositions` change or block addition outside the snapshot does not make a Proposal stale, and it can still be applied. [§17 P3] NR5.13, NR14.11
  - deps: T3.13, T3.14
- [x] **T3.21 (required)** Property P12: for any Change_Set that adds or updates a cross-owner Relationship, `findCrossOwnerRelationships` reports it, the server returns `cross-owner-relationship` and the client refuses. For any rule-extractor output (run again once the extractors exist, T5.2 to T5.4) and any accepted AI output, no Relationship joins a derived block and a source block. [§17 P12] NR3.7, NR3.8, NR3.9, NR14.7
  - deps: T3.16
- [x] **T3.22 (required)** Property P16: for any model response in a `convert` or `extract` intent, validation rejects every `updateBlock`, `deleteBlock`, `moveBlock`, `deleteRelationship` and `setTitle`, and rejects any target view outside the server-derived allowed set. (Until the `extract` intent exists in T5.7, the property runs over `convert` and `generate` into a non-Text view.) [§17 P16] NR6.7, NR6.8, NR2.5
  - deps: T3.3
- [x] **T3.23 (required)** Store apply path enumeration test. List every apply entry point in `documentStore.ts` (`applyAssistantChangeSet` and any other action that applies a Change_Set or a Proposal from chat, an extractor, sync or update, an explicit rule update or a legacy route) and assert, in a test that fails when a new entry point is added without being listed, that each one goes through `checkFreshness` before it changes the document. No route may bypass stale protection. For the legacy `/api/ai/generate` new-document Proposal there is no existing document to go stale: the test asserts that it applies only if the target id still does not exist and is refused otherwise. [§6.4] NR5.14, NR5.15, NR14.14
  - Test (required): the enumerated list matches the exported store actions; each listed entry point is refused with `stale-proposal` for a stale snapshot and leaves the document, saved file and undo log unchanged; the new-document Proposal is refused when the id exists.
  - Follow-up (pending code change, decision 1): the confirmed push `pushToSource` (T6.5) is an apply entry point that goes through `applyAssistantChangeSet` and the same freshness and apply path. It is listed in the enumeration and classified as modifies-source, not as a "non-apply path" (design §6.4, §8.4). The enumeration test must be updated when T6.5 is changed. Status of T3.23 is not changed by this note.
  - deps: T3.14

## Phase 4: Ownership and provenance in the model and views [EXISTS, with gaps]

Gate: each view shows only its own blocks, provenance is stored and validated, empty views change nothing, loading and saving preserve the stored document, and node operations never touch source blocks. P13 and P19 pass.

- [x] **T4.1** `[VERIFY]` `origin` is in `shared/document/schema.ts` with its `superRefine` rules and in `shared/assistant/changeSet.ts` `BlockFields` and snapshots, and `NewBlockInput`. Add a test that `origin` round-trips through every Change_Set operation and that documents without it parse unchanged. [§3.2] NR3.4, NR3.6
  - deps: T3.1
- [x] **T4.2** (rewritten) `findOriginIssues` (self references, chains) exists in `src/core/document/provenance.ts`. Move it to `shared/document/` so the server uses it too, keep `src/core/document/provenance.ts` as a re-export, and call it when Proposals are validated and applied. [§0.1, §3.2] NR3.4
  - deps: T4.1
- [x] **T4.3** `[VERIFY]` `tableUtils` keeps `rowKeys` on `insertRow` and `deleteRow`, and ignores mismatched keys. Paste growth keeping keys is covered by T7.1. [§3.2] NR3.5
  - deps: T4.1
- [x] **T4.4** (rewritten) `[VERIFY]` `linkStatus(block, doc)` and row statuses exist in `src/core/views/linkStatus.ts`. The `unresolved` status needs matching and moves to T6.10. [§3.3]
  - deps: T4.1, T4.3
- [x] **T4.5** `[VERIFY]` Text view shows only Text-owned blocks plus the table preview. Insert and move indexes map through the visible subset, the type selector excludes Concept, Process and Decision, "used in" chips, delete warning. [§10.2] NR2.1, NR2.3
  - deps: T3.1
- [x] **T4.6** `[VERIFY]` Mind Map and Flowchart render only owned blocks, hidden-link counts, restricted connect types, node edits through the pending-edit registry, Mind Map delete re-attaches children. [§3.1, §10.3] NR2, NR10.3, NR10.4
  - deps: T3.1
- [x] **T4.7** `[VERIFY]` Grid shows only tables until Phase 7. [§10.1] NR2.2
  - deps: T3.1
- [x] **T4.8 (required)** `[VERIFY]` `translateSelection` and highlighting of linked blocks across views (`selection*View.test.ts`, `selectionStore.test.ts`). Add a test that selecting a source block highlights its derived nodes and the reverse. [§8.5] NR4.11
  - deps: T4.4, T4.5, T4.6
- [x] **T4.9 (required)** `[VERIFY]` The preservation property test covers node add, edit and delete in each view. NR14.1
  - deps: T4.6
- [x] **T4.10** Empty-state component. Add a pure `isEmptyView(doc, view)` and an `EmptyViewState` component used by Grid, Mind Map and Flowchart when the view owns no block. It states how many blocks the view does not show (`hiddenBlockCount`) and which view shows them, and offers rule-based extraction (wired in T5.5), "Improve with AI" (wired in T5.5) and "Add manually", which creates one block of the type the view owns. The state is display only. No code path creates, retypes, converts or removes a block because a view is empty. Replace the existing hidden-count notes where they would duplicate it. [§3.6, §10.5] NR2.7, NR2.8, NR10.5
  - Test (required): rendered text for each view with the right count and view name; "Add manually" creates exactly one block of the owned type; opening and leaving an empty view makes no store write and no save request.
  - deps: T3.1
- [x] **T4.11 (required)** Test first, then fix the save path if the test fails. Load and save preservation tests with fixtures only (never `e20774ad` or `0fc38654`, never `server/data`). Step 1, write and run the tests before changing any code: a text-only fixture with Grid, Mind Map and Flowchart empty (load makes no write; edit then save leaves every unrelated block, relationship, `views.*.nodePositions` entry and unknown field byte-equal), the same on `fixtures/sandbox/legacy-list-string.json` and `with-table.json`, and a new fixture `fixtures/sandbox/unknown-fields.json` with unknown fields at each level (top-level document, block, relationship, `views` entry). Step 2, if any unknown field is lost on load or save, fix the save path so existing data is preserved (design §3.6, O11: `passthrough` or an explicit keep list in `shared/document/schema.ts`, and a merge-on-save of the originally loaded object if the client re-parses on load). Unknown fields SHALL NOT be silently discarded. If the tests already pass, make no change to the save path. Property P13 over generated text-only documents. [§3.6, §17 P13] NR1.4, NR1.6, NR1.7, NR1.8, NR2.6, NR14.5, NR14.15
  - Required tests: empty-view no-write test; save preservation on text-only, list-string and table fixtures; unknown-fields fixture with a field at each level (document, block, relationship, `views` entry) present and equal after load, edit and save; the fix, if needed, covered by these same tests.
  - deps: T4.10
- [x] **T4.12 (required)** Property P19: for any document, each view shows exactly the blocks it owns, and a stored cross-owner Relationship is preserved but not shown. [§17 P19] NR2.1 to NR2.4
  - deps: T4.5, T4.6, T4.7

## Phase 12 (core, first part): Shared Limits module and gateway (see the full phase below)

The Limits module is built here, early in cycle A, because Phase 5 imports it. See T12.9 and T12.10 under Phase 12.

## Phase 5: Meaningful extraction

Gate: the fixtures produce bounded, hierarchical, supported output through Proposals, informational text yields no flowchart, AI output is validated for provenance, support and Limits, extractors add no cross-owner relationship, and P15 passes.

- [x] **T5.1** Shared helpers: `deriveLabel`, plain-text stripping, term and description split, hashing. `deriveLabel` and the table builder import the constants from the Limits module (T12.9), and use `toPlain` (T9.1). [§7] NR6.10, NR6.14
  - deps: T4.1, T12.9, T9.1
- [x] **T5.2** Mind Map extractor with caps and stats. Emits only same-owner Relationships and no Relationship between a derived block and its source. [§7] NR6.2, NR3.7
  - Test: both document fixtures, heading levels, empty branches dropped, bold terms, caps, additions-only on re-run (replaces the retired "Refresh from text" T6.8), output passes the Limits `check*` functions and `findCrossOwnerRelationships`.
  - deps: T5.1, T3.16
- [x] **T5.3** Flowchart extractor with scoring, decision handling only for stated outcomes, and the no-process result. Scoring includes the approved amendment: a process-cue heading plus a list of three or more short instruction-style items with no "Term: description" structure scores +1. A tips or best-practices list under an ordinary heading stays informational. [§7, §16.13] NR6.3, NR6.6, NR3.7
  - Test: the "What to Do If Your Account Is Hacked" section yields a flow; an informational document yields none; no invented branch; Limits and cross-owner checks pass.
  - deps: T5.1, T3.16
- [x] **T5.4** Grid extractor with `rowKeys` and `rowRefs`. [§7] NR6.4, NR3.5
  - Test: includes Limits cell and header checks.
  - deps: T5.1, T4.3
- [x] **T5.5** (rewritten) Extract buttons and `EmptyViewState` actions (T4.10) that create a Proposal of `source: "extractor"` in a view panel using `ProposalCard`. Each Proposal records its freshness snapshot (T3.12). Nothing runs automatically. The rule extractors run first and use no AI. The panel also offers an optional "Improve with AI" through the gateway. Extraction uses the whole document. [§12, §6.4] NR10.5, NR5.1, NR5.5
  - Test (required): an extractor Proposal goes stale when a cited source is edited and cannot be applied; re-running the extractor with derived blocks present gives additions only.
  - deps: T5.2, T5.3, T5.4, T3.7, T3.12, T4.10
- [x] **T5.6** (rewritten) Validators V4 (provenance), V5 (support with pass, warn, reject bands), V6 (structure caps from `EXTRACTION_LIMITS.size`) and the Limits checks (T12.9) in `validateOutput` for `extract` and `convert`, with `sources` to `origin` conversion. Limit warnings go into the Proposal `warnings`. V7 (T3.16) runs in the same pipeline. `ai-new` handling and warning. [§6.3, §6.5] NR3.2, NR6.5, NR6.10 to NR6.14
  - Test: accepting and rejecting cases per rule, including invented content and a label equal to a whole paragraph.
  - Required follow-up code change (decision 5, not done; status not changed): the `sources` to `origin` conversion for AI-added derived blocks must also set `origin.generatedHash` from the final plain content (generated-content baseline, design §3.2), in the server or pipeline code that performs the conversion. Add a test that an accepted AI extract or convert Proposal's added derived blocks carry `generatedHash` equal to the hash of their final content.
  - deps: T4.1, T3.3, T3.16, T12.9
- [x] **T5.7** (rewritten) AI extraction prompt and examples per view, including the empty flowchart outcome, and the `extract` intent in the response schema. The prompt states that view labels are plain text. [§6.3]
  - Required follow-up code change (decision 5, not done; status not changed): see T5.6. The `generatedHash` for AI blocks is set where the model's sources are converted to `origin`, from the final plain content (not in the prompt and not by the model).
  - deps: T5.6
- [x] **T5.8** Replace the old conversion tests (`referenceConverter`, coverage property, `conversionDistinctness`) with extraction and ownership tests. Update `modeConformance.property`. NR14.3
  - deps: T5.6
- [x] **T5.9** (rewritten) Legacy `/edit` produces a diff-based Change_Set validated as target Text (V1 to V3, V7) and returned with warnings. The client shows it as a Proposal with a freshness snapshot built from the document revision the request was generated against (the diffed target blocks, plus the title for `setTitle`), and the snapshot is re-checked at Apply by the store (T3.14). 422 for view-owned changes. [§5.4, §6.4] NR8.1, NR8.2, NR5.5, NR5.14
  - Test (required): a legacy-edit Proposal carries a snapshot of the generating revision; an edit to a diffed target block or the title after generation makes it stale and Apply is refused in the store; an unrelated edit does not.
  - deps: T3.8, T3.3, T3.12, T3.16
- [x] **T5.10 (required)** Extend the preservation property test with extractor Proposals. NR14.1
  - deps: T5.5
- [x] **T5.11** Live-AI harness and preflight: an opt-in command (not part of `vitest run`) that checks the key and model respond and reports only pass or the reason (missing key, 401 or 403, model not found, 429, network). It never falls back to mocks, redacts secrets, counts calls and tokens, and runs through the gateway with a small test budget. [§16.11] NR15.19
  - deps: T12.2, T5.6
- [x] **T5.12** Live extraction evaluation with real Gemini: Grid, Mind Map and Flowchart for the cybersecurity and AI-in-education fixtures and three authored realistic documents (a procedure with a decision, a feature and description specification, informational notes with no process). Rule assertions (additive only, provenance valid and accurate, originals byte-identical, empty flowchart for informational text, labels shorter than their source, real hierarchy, table rows from real term and description items), plus a written quality review and a comparison with the rule extractors. NR6, NR15.19
  - deps: T5.5, T5.7, T5.11
- [x] **T5.13** Live end to end in the browser through the sandbox server, with no mocking: chat extraction request, Proposal card, stored file unchanged until Apply, Apply, Discard and undo. The key, the model name and quota numbers never appear in the page or its traffic. NR5, NR15.19
  - deps: T5.12
- [x] **T5.14 (required)** Property P15: for any fixture document, every extractor output passes the shared Limits checks, adds no word that is absent from its cited sources, and an informational document yields no flowchart. [§17 P15] NR6.1, NR6.2, NR6.3, NR6.5, NR6.6
  - deps: T5.2, T5.3, T5.4, T12.9
- [x] **T5.15** Key-term warning: `warnKeyTerms(citedSources, extractedText, reply)` lists heading text and bold spans of cited sources that appear in neither the extracted content nor the reply. It only adds a Proposal warning and never rejects. Used for the `convert` intent. [§6.5] NR6.15
  - Test: missing term warns, present term does not, nothing is ever rejected.
  - deps: T5.6
- [x] **T5.16 (required)** Property P22: for any Proposal pathway in the enumerated list (chat, rule extractor, sync and update, explicit rule update, legacy `/api/ai/edit`) and any later edit to an item of its freshness snapshot, every apply entry point refuses the apply through `checkFreshness`. The legacy-edit Proposal carries a snapshot of the revision it was generated against. For the new-document `/api/ai/generate` Proposal, apply succeeds only if the target id does not exist. The pathways that do not exist yet when this task starts (update, explicit rule update) are added to the property when T6.12 and T6.13 are done. [§17 P22] NR5.14, NR5.15, NR14.14
  - deps: T3.23, T5.5, T5.9

## Phase 6: Explicit synchronization (priority 4)

Gate: every rule in design §8.2 has a passing test, no source edit changes any derived block, nothing edited is overwritten silently, unresolved sources are marked and never guessed, every explicit update has an undo record, and P4 to P11 pass. There is no refresh and no `reconcile` in this phase. Retired ids: T6.2, T6.3, T6.8.

- [x] **T6.1** (rewritten) `src/core/views/matching.ts` with `resolveRefs(prev, next)` for `item`, `span`, `title` and `block` refs: exact, anchored diff with similarity, relocation, unresolved, missing. It only computes where each ref points and never writes derived content or ref `text`. Position only separates identical texts. [§3.4] NR4.7, NR4.8
  - Test: exact, small edit, reorder, delete plus add of an unrelated item, duplicates (occurrence), split, merge, rewrite, multi-item gaps, mutual-best and margin rules.
  - deps: T4.1
- [x] **T6.4** (rewritten) Pending-draft registration. Mind Map and Flowchart node edits register in the pending-edit registry under `node:<doc>:<block>` so `planUpdate` can exclude blocks with a pending draft. No reconcile skip logic exists. [§8.3] NR4.5
  - Test: a block with a pending draft is not eligible for "Update all unedited".
  - deps: T4.6
- [x] **T6.5** (rewritten) `pushPlan` and the confirmed push to Text with a before and after dialog; reversible mappings only. A confirmed push (`pushToSource`) goes through the normal document-change path of design §8.4: `applyAssistantChangeSet` with a Change_Set, classified `modifies-source`, with the explicit before and after confirmation and `ConfirmedSourceChange` semantics (the one allowed "confirmed push from a derived node", NR1.1 rule c, NR4.3). It creates one Undo_Log entry (undo restores the source text and the derived block's origin bookkeeping; statuses are recomputed afterwards, NR4.10). The freshness and stale checks apply as for any change: the plan the user saw must still be fresh at apply time. It updates the pushed ref's `text` and `aligned`. There is no `commit` (design §8.1). `options.shown` (the plan the user reviewed: source location, before, after, edit) is MANDATORY: a missing or mismatched `shown` is rejected with reason `missing-shown` or `stale` before anything changes, and the fresh re-plan check is retained. [§8.4] NR4.2, NR4.3, NR4.10, NR4.13
  - Test: each allowed mapping; each rejected case with its reason.
  - Test (required): undo restores the source text and the derived block's origin; exactly one undo record is present after a push; a save failure after confirm reports the failure and keeps the document and the undo log consistent (retry or undo possible); an unconfirmed push changes nothing; source protection (no source change without the confirmation, `ConfirmedSourceChange` semantics, `modifies-source` classification); a missing `shown` is rejected (`missing-shown`) and a mismatched or stale `shown` is rejected (`stale`) with the document and undo log unchanged.
  - Pending code change (not marked complete): switch the implemented push to `applyAssistantChangeSet`, make `shown` mandatory, add the tests above, and list `pushToSource` in the T3.23 enumeration (apply entry point, same freshness path).
  - deps: T6.10
- [x] **T6.6** (rewritten) `NodeInspector` and status badges: status, source excerpt, Open source, "Update from text" (T6.12 or T6.13), "Keep mine", "Detach", "Choose source" (T6.15), "Update text to match" (push, T6.5; the confirmation dialog must pass to `pushToSource` the plan it displayed as `options.shown`, which is mandatory). Mind Map and Flowchart show "source changed", "source missing" and `unresolved` badges. [§8.2, §10.3] NR4.4, NR4.8, NR4.9
  - deps: T6.5, T6.12, T6.15, T3.7
- [x] **T6.7** (rewritten) Derived-table rows. Row statuses from `rowRefs`, the `origin.shape` check and the "mapping broken" state. Rows are updated only by an explicit per-row action through `planUpdate`. Rows whose cells still match their `generatedHash` are eligible for "Update all unedited". No row is refreshed automatically. [§8.3] NR4.4, NR4.5
  - deps: T6.11, T5.4
- [x] **T6.9 (required)** (rewritten) Property P6: for any generated sequence of extract, apply, node edit, node delete, explicit update and undo with no Text-view action, every source block and the title are identical to the start. [§17 P6] NR1.1, NR1.2, NR1.5, NR14.1
  - deps: T6.16, T5.10
- [x] **T6.10** Source-changed status computation. Extend `linkStatus` with `resolveRefs` so it also returns `unresolved` (candidates exist) and `missing` (none, or block gone). Statuses are pure functions of the document, read by every view at render time, and nothing writes them to the document. They are recomputed after every edit, Change_Set apply and undo without extra code. [§3.3, §8.1] NR4.4, NR4.8, NR4.9, NR4.10
  - Test (required): editing a source gives `source-changed` and leaves ref `text`, `aligned`, content and `generatedHash` untouched; deleting a source gives "source missing" and keeps the derived block; a rewrite gives `unresolved`; the statuses after an undo equal the statuses before the edit.
  - Required alignment code change (decision 5, not done; status not changed): "source changed" is computed by matching the ref's stored `text` against the current source (design §3.3), not from `text !== aligned`. A missing `generatedHash` is "baseline unknown": `linkStatus` reports not-edited-but-unknown (today it treats a missing hash as not edited while `sync.ts` treats it as edited), and `planUpdate` eligibility excludes it. Both modules must use the single rule in design §3.3. Add a test for a block without `generatedHash` (rule and ai).
  - deps: T6.1, T4.4
- [x] **T6.11** `planUpdate(blockIds, doc)` in `src/core/views/sync.ts` (pure, never writes). Per block it returns `{ ok: true, changes, before, after, refs }` or `{ ok: false, reason }`. Eligibility for "Update all unedited": visible in the current view, content hash equals `generatedHash`, no pending draft, `method` not `ai-new`, not `detached`, every ref matched as `exact`, `anchored` or `relocated` (matching steps 1 to 3). This holds for rule-method and AI-method blocks alike. A `similar` (similarity-step) match is not eligible for bulk updates and is skipped with reason `low-confidence`; an edited block is skipped with reason `edited`; a block with no `generatedHash` (baseline unknown, design §3.3) is not eligible. A single-block update has no such restriction, except that an edited or baseline-unknown block needs the second confirmation and a block with unresolved refs cannot be updated until a source is chosen; an explicit single-block update may act on a `similar` match (the user sees the before and after confirmation). Rule-method blocks recompute with the same `deriveLabel` and row builder as the extractors. The update changes `content`, `generatedHash`, and the refs' `text` and `aligned`, nothing else. [§8.3] NR4.4, NR4.5
  - Test: each branch of eligibility and each `reason` (including `edited`, `low-confidence` for a `similar` match, and a baseline-unknown block); the plan changes nothing in the input document; a recomputed label equals the extractor's label.
  - Pending code change (not marked complete): make bulk eligibility accept only `exact`, `anchored` and `relocated` (verify the implemented behaviour), and use the baseline-unknown rule shared with `linkStatus` (see T6.10).
  - deps: T6.10, T5.1, T6.4
- [x] **T6.12** Rule-method update flow with a before and after confirmation. A per-block "Update from text" and the "Update all unedited" plan build a Proposal of `source: "update"`, shown as a compact confirmation (title, old and new text per block, second-confirmation checkbox when an edited block would be overwritten). The snapshot records each derived block (content hash) and its `ref` items (T3.12). Apply goes through `applyAssistantChangeSet`, so the freshness check, scope check, `expected` check, save and undo record all apply. While the Proposal is stale, Apply and the checkbox are disabled and the confirmation offers to regenerate it (T3.15). [§8.3] NR4.4, NR5.4
  - Test (required): update applies and saves; stale after a source edit, after a derived-block edit and after a delete; a stale update is not applicable through the second confirmation.
  - deps: T6.11, T3.14, T3.15, T3.17
- [x] **T6.13** AI update intent restricted to user-selected blocks. Server: add the `update` intent and `updateBlockIds` to the request and the response schema. The server rejects an `update` response that has any operation other than `updateBlock` on a listed id (no add, delete, move, relationship or title operation), that changes anything other than `content` and origin bookkeeping, or that touches a source block. V4, V5 and the Limits checks apply to the new content. Client: "Update from text" on an AI-method block, and "Update all unedited" for AI blocks, send `updateBlockIds` taken from the user's selection or action. Decision recorded (design O1): an `update` Proposal is produced only from an explicit user selection or explicit user action (per-block "Update from text", "Update all unedited"). A plain chat message without a selection never produces update operations on derived blocks, and the client does not send the `update` intent for it; the server rejects an `update` intent with empty `updateBlockIds`. The result is a normal chat Proposal with the freshness snapshot of T3.12. `convert` and `extract` stay additive-only. Contract for `generatedHash` (decision 5): an AI update is applied only through a Proposal, and `generatedHash` is set from the final content only after the update is applied successfully, never for a failed, stale or discarded Proposal; the AI-method blocks created by T5.6 and T5.7 carry `generatedHash` from generation (follow-up there), so manual edits are detected for AI blocks by comparing the content hash with `generatedHash`. [§6.6, §3.2] NR6.16, NR4.4, NR4.6, NR3.10, NR4.15
  - Test: accept and reject cases per operation type; an id not in `updateBlockIds` is rejected; the new content is checked.
  - Required test (NR14.13): a chat message without a selection, such as "update the mind map", yields no update operations on derived blocks (the client sends no `update` intent, and a model response that contains such operations is rejected); an empty `updateBlockIds` is rejected by the server; an update from a selection or an explicit action produces an `update` Proposal.
  - deps: T5.6, T5.7, T3.12, T6.11
- [x] **T6.14** "Update all unedited" action. A control in each view (visible blocks only) that builds one update Proposal for the eligible blocks from `planUpdate`: rule-method blocks through T6.12 and AI-method blocks through T6.13. Edited (reason `edited`, rule and AI blocks), baseline-unknown, AI-new, detached, unresolved, pending-draft and `similar`-matched (reason `low-confidence`) blocks are listed as skipped with the reason. Only `exact`, `anchored` and `relocated` matches are confident. [§8.3] NR4.4, NR4.5, NR4.15, NR4.16
  - deps: T6.12, T6.13, T6.6
- [x] **T6.15** "Keep mine", "Detach" and "Choose source". They change only the `origin` bookkeeping of the one block, go through the normal edit path and are recorded like any edit. "Keep mine" (approved decision 3) refreshes the source reference: for each ref that now resolves with a CONFIDENT match (`exact`, `anchored`, `relocated` or `similar`, as defined by matching) it sets the ref's `blockId`, `occurrence`, `text` and `aligned` to the current matched source (a title ref to the current title, a block ref to the current content hash). It never changes derived content, type or `generatedHash`. If matching is `unresolved` or `missing` the ref is NOT guessed: only `aligned = text` is applied and its status stays `unresolved` or `missing`. For derived tables, rows whose `rowRefs` now match confidently are refreshed the same way so they no longer keep a stale "source changed" status, and other rows are left as they are. Intentional consequence: "Keep mine" clears the "source changed" (outdated-content) warning for that block because the user accepts the current state; the content may then no longer reflect the current source, and later explicit updates recompute from the current source. "Detach" sets `detached`. "Choose source" lists candidates for `unresolved` or `missing` refs and updates only the ref. None of these changes derived content. [§8.2, §3.3] NR4.8, NR4.14
  - Test: each action changes only its own block's `origin`; undo restores it. "Keep mine": a confident ref gets the new `blockId`, `occurrence`, `text` and `aligned` and the "source changed" status clears; an unresolved or missing ref only gets `aligned = text` and keeps its status; table rows with confident `rowRefs` are refreshed and other rows are untouched; content, type and `generatedHash` never change.
  - Required amendment to the schema comment in `shared/document/schema.ts` (pending code change, NOT made by this spec edit because it is code; make it when the next code task runs): the comment "text always tracks the current source" is obsolete. New meaning: `text` and `aligned` are the source text the derived content was generated from and are refreshed only by an explicit update, "Keep mine" or a confirmed push; the `generatedHash` comment becomes "generated-content baseline for rule and ai blocks" (design §3.2, §20).
  - Pending code change (not marked complete): `keepMineOrigin` refreshes confident refs and table rows as above (today it sets only `aligned = text`).
  - deps: T6.10
- [x] **T6.16** Undo records for explicit updates. Confirm that an explicit update is one entry in the existing undo log, that undo restores exactly what the Change_Set changed, and that statuses are recomputed afterwards. No code excludes update output from the undo log. [§8.3] NR4.10
  - Test (required): update then undo restores the document and the statuses; a source edit after the update and before the undo is handled by the existing undo conflict path.
  - deps: T6.12, T6.13
- [x] **T6.17 (required)** Property P17: for any `update` response, validation accepts only `updateBlock` on a listed `updateBlockIds` entry that changes only `content` and origin bookkeeping. [§17 P17] NR6.16
  - deps: T6.13
- [x] **T6.18 (required)** Property P4: for any update Proposal, a later change to a cited source, a change to the derived block being updated, or a source move or delete that leaves a ref unresolved makes the Proposal stale, and it cannot be applied, including through the second confirmation. Covers the NR14.12 cases. [§17 P4] NR4.4, NR6.16, NR14.12
  - deps: T6.12, T6.13, T3.14
- [x] **T6.19 (required)** Property P5: for any document with derived blocks and any sequence of source edits (Text edits, block splits, merges, deletes, title edits) containing no explicit update, every derived block is byte-identical before and after. Only computed statuses differ. [§17 P5] NR4.4, NR4.6, NR4.12, NR14.6
  - deps: T6.10
- [x] **T6.20 (required)** Property P7: for any derived block eligible for update, applying its update Proposal and then undoing yields a document equal to the one before, and the statuses computed afterwards equal the statuses computed before it. [§17 P7] NR4.10
  - deps: T6.16
- [x] **T6.21 (required)** Property P8: for any set of derived blocks (rule-method and AI-method), the "Update all unedited" plan includes exactly the blocks that have a `generatedHash` equal to their content hash, with no pending draft, not `ai-new`, not detached, and with every ref matched as `exact`, `anchored` or `relocated`. It never includes an edited block (reason `edited`), a block without `generatedHash` (baseline unknown), or a block with a `similar` match (reason `low-confidence`). [§17 P8] NR4.4, NR4.5, NR4.15, NR4.16
  - deps: T6.11
- [x] **T6.22 (required)** Property P9: for any edited derived block, no operation succeeds in changing its content without the explicit per-block action and the second confirmation. [§17 P9] NR4.5, NR5.3
  - deps: T6.12, T3.17
- [x] **T6.23 (required)** Properties P10 and P11 (two separate property tests in one task file section): P10, for any previous and next version of a source block, a ref resolves only through exact text, the anchored diff or a unique clearly better similarity match, otherwise it is `unresolved` or `missing` with `text` and derived content unchanged, and reordering the source items never makes a ref resolve to a DIFFERENT source item (different text): a ref MAY become `unresolved` or `missing` after a reorder, an exact match stays exact, and matching is not made more aggressive (no threshold changes). The P10 test already asserts "never a different target between confident results"; this matches the approved wording, only the task and property text change. P11, for any source deletion or change with no confident match, each affected derived block keeps its content and shows `missing` or `unresolved`, and no derived block is deleted. [§17 P10, P11] NR4.7, NR4.8, NR4.9, NR4.17
  - deps: T6.1, T6.10
- [x] **T6.24 (required)** Property P21: for any chat message with no selection and no explicit update action, including text such as "update the mind map", the resulting Proposal (if any) contains no `updateBlock`, `deleteBlock` or `moveBlock` operation on a derived block, and no `update` intent is sent. For any request with `updateBlockIds`, only `updateBlock` on those ids is accepted. [§17 P21] NR6.16, NR4.4, NR14.13
  - deps: T6.13

## Phase 7: Spreadsheet Grid (priority 5)

Gate: the v1 feature list in design §10.1 works with the keyboard and with clipboard data.

- [x] **T7.1** (rewritten) Pure `rangeModel` (selection, extension, normalization) and `clipboard` (TSV parse and serialize, quoting, growth plan). Paste growth keeps `rowKeys` aligned (uses `insertRow` from `tableUtils`). [§10.1] NR9.3, NR3.5
  - Test: ranges, quoting, ragged paste, growth with `rowKeys`.
- [x] **T7.2** `SheetTabs`: add, rename (`content.title`), delete with confirmation. NR9.1
  - deps: T4.7
- [x] **T7.3** `Spreadsheet` built on `TableEditor`: column letters, row numbers, frozen header, range selection, Delete to clear, fill down, navigation. NR9.2, NR9.3
  - deps: T7.1
- [x] **T7.4** Copy, cut and paste with growth through the existing commit path. NR9.3, NR9.5
  - deps: T7.3
- [x] **T7.5** Insert and delete rows and columns including the context menu, column resize, CSV export. NR9.3
  - deps: T7.3
- [x] **T7.6** Derived-sheet banner, row link indicators and actions (Update from text, Open source, Detach). NR9.6
  - deps: T6.7, T7.3
- [x] **T7.7** Replace the block-list Grid with the spreadsheet Grid, with a preservation audit first: list each capability of the old Grid and either port it (collapse, convert non-standard tables after confirmation, insert, move and delete tables) or record why it is dropped (the Type, ID and Links columns). A data test opens every stored table, including non-standard ones, and shows that no stored block or table changes. Then retire `gridModel.ts` if unused and port or remove its tests. The Grid uses `EmptyViewState` (T4.10) when there are no tables. [§10.1] NR9
  - deps: T7.3, T4.10
- [x] **T7.8** Manual keyboard and paste check with Excel and Sheets data in the sandbox. NR9

## Phase 8: Mind Map and Flowchart layouts (priority 6)

Gate: layouts reflect structure, never hang on cycles, and keep user-dragged positions.

- [x] **T8.1** `layout/tree.ts`: left-to-right tidy tree, several roots, unconnected column, cycle-safe. [§10.3] NR10.1
  - Test: cycles, forests, single node, wide branching.
- [x] **T8.2** `layout/layers.ts`: longest-path layers from start nodes, branch ordering, back edges for loops, several components. [§10.4] NR10.1
  - Test: loops, multiple starts, decision branches.
- [x] **T8.3** Mind Map view uses the tree layout, wrapped labels with hover text, collapse and expand, "Add child". Positions saved only on drag, Auto-layout clears them. Uses `EmptyViewState`. [§10.3] NR10.2
  - deps: T8.1, T4.6, T4.10
- [x] **T8.4** Flowchart view uses the layered layout, diamond decisions, labelled branches, editable edge labels, computed start and end shapes, "No process found" empty state. [§10.4] NR10.1
  - deps: T8.2, T4.6, T4.10
- [x] **T8.5** Manual visual check in the sandbox.

## Phase 9: Inline formatting (priority 7)

Gate: no raw markers outside editing in any view, markers stay visible while a block is edited in Text, the Text editor is a plain textarea, and P18 passes. Contenteditable, hidden-marker editing and any WYSIWYG editor are out of scope (NR11.5).

- [x] **T9.1** (rewritten) New `src/core/format/inline.ts` (the existing `src/components/text/inlineFormat.tsx` has only `renderInline` and `toggleMarker`): `parseInline` (AST of text, strong, em, code), `renderReact`, `renderSvg` (`<tspan>`), `toPlain` and `serializeInline`. Output is React or SVG nodes, never injected HTML. Stays in cycle A (not cycle C) by decision. Reason: the Limits checks (T12.9) run on plain text and need `toPlain`, and the extractors (T5.1) need the Limits module. T9.1 has no dependencies, so it is the first task of cycle A (wave A0). [§11, §19] NR11.3, NR11.4
  - Test: golden cases (nesting, `***`, `__`, `_` at word boundaries, escapes, unmatched markers, multi-line) and the round trip `parse(serialize(parse(x))) == parse(x)`.
- [x] **T9.2** (rewritten) Switch Text display, Grid and table cells, the Text table preview and `blockLabel` to the shared module. Inputs that edit a table cell show the stored string with its markers. NR11.1, NR11.8
  - Test (required): a view switch leaves the stored string unchanged (NR11.7); cell input shows raw markers; rendered cells show formatting.
  - deps: T9.1
- [x] **T9.3** (rewritten) Graph labels render with `<tspan>` when not being edited. The node label edit input shows the stored string with markers. NR11.1, NR11.8
  - Test (required): rendered label versus edit input for a Mind Map and a Flowchart node.
  - deps: T9.1, T8.3, T8.4
- [x] **T9.4** (rewritten) Chat messages render inline formatting as React nodes and stay inert for HTML. NR11.1, NR11.4
  - deps: T9.1
- [x] **T9.5** (rewritten) While a block is edited in Text, markers stay visible in the focused plain textarea. Move the toggle helper into the shared module. Ctrl+B, Ctrl+I and Ctrl+E keep toggling markers as today. NR11.2, NR11.5, NR11.6
  - Test (required): marker visibility while focused; toggle shortcuts unchanged.
  - deps: T9.1
- [x] **T9.6 (required)** Property P18: for any inline string, `parse(serialize(parse(x)))` equals `parse(x)`; for any string with no markers, `toPlain(x)` equals `x`; rendering never produces injected HTML. [§17 P18] NR11.1, NR11.3, NR11.4, NR11.7
  - deps: T9.1
- [x] **T9.7** Static check that the Text editor stays a plain textarea: a test that scans `src/components/text/` for `contentEditable` and `contenteditable` and fails if found. NR11.5
  - deps: T9.5

## Phase 10: Floating chat (priority 8)

Gate: toggling the chat never changes the editor's size, scroll position or layout.

- [x] **T10.1** Fixed bottom-right dock, launcher with pending badge and Proposal dot, panel size caps, narrow-screen sheet. Remove `.app-content` styling from `chat.css`. [§12] NR12.1, NR12.3
- [x] **T10.2** Keyboard behaviour (Esc collapses, focus returns to the launcher), retain messages and draft across view switches and collapse, keep aria names. NR12.4
  - deps: T10.1
- [x] **T10.3** Update the dock tests in `chatUi`. NR12
  - deps: T10.1
- [x] **T10.4** Manual check at several viewport sizes in the sandbox. NR12.2

## Phase 12: AI gateway, cost control and Limits (built first, inside cycle A)

Gate: every AI call in the product goes through one gateway. Limits, budget, queue and breaker work on a mock provider. No response or UI text names the model or shows quota numbers. The shared extraction Limits module exists and is the only place that defines those numbers. P14 passes. [design section 16.5, §6.5]

- [x] **T12.1** Provider usage reporting. `AIProvider` returns the text and the token usage (input and output) and a coarse error class. The model name stays on the server. [§16.5] NR15.2, NR15.13
  - Test: usage passes through; errors are classified; no model name in any output.
- [x] **T12.2** AI gateway module: admission (owner, IP, size caps), token-based fair use with a short-burst and a daily limit, one request at a time per owner, global request rate and daily budget, bounded queue with a timeout, pressure steps (normal, conserving, paused), circuit breaker honouring `Retry-After`, kill switch, retries counted as billed calls, durable daily ledger (atomic file, survives restart). Local mode uses the same path with generous limits. [§16.5] NR15.2, NR15.11
  - deps: T12.1
- [x] **T12.3** Route every AI path through the gateway: chat, AI extraction, and the legacy `/api/ai/generate` and `/api/ai/edit` (they stop calling the SDK directly in `services/ai.ts`). [§16.5] NR15.3
  - Test: no import of the Gemini SDK outside the provider module (static scan).
  - deps: T12.2
- [x] **T12.4** Availability signal and friendly error mapping: `GET /api/ai/status` returns `available` and `try: "soon" | "later"` only. Fixed friendly messages. No counts, limits or model names in any response. [§16.5, §16.12] NR15.14
  - deps: T12.2
- [x] **T12.5** Model configuration: one operator-chosen model from the environment, no automatic switching, a qualification record required to change it. [§16.6] NR15.13
  - deps: T12.1
- [x] **T12.6** Gateway tests on a mock provider: limits, queue, breaker, pressure steps, restart persistence, retries counted, simulated multi-user load, start-up refusals (hosted mode without an explicit budget or release flag). NR15.11, NR15.19
  - deps: T12.2, T12.3, T12.4, T12.5
- [x] **T12.7** Frontend: friendly "AI unavailable" messages in the chat and the Extract panels, AI controls follow the status check, no quota UI, Extract and editing stay usable. [§16.12] NR15.14, NR15.15
  - deps: T12.4, T5.5
- [ ] **T12.8** Cost estimate: measure real token use per request type with the selected model (from the live runs), write the estimate and proposed daily budgets with the pricing source and date. You approve the spending limit. Release gate. [§16.8] NR15.12
  - deps: T12.2, T5.12
- [x] **T12.9** Shared Limits module `shared/assistant/limits.ts` with `EXTRACTION_LIMITS` (label 12 target and 25 hard words and 160 hard characters, cell 80 target and 200 hard characters and 3 sentences, header 60, copy 25 words and 0.9 ratio, structure caps) and the pure functions `checkLabel`, `checkCell`, `checkHeader` and `checkCopy`. Each returns `ok`, `warn` (with a Proposal message) or `reject` (with a reason for the retry loop). Checks run on `toPlain()` text, so markers do not count, and they are not applied to Text blocks, to authored blocks (no `origin`) or to hand edits. Sentence counting ignores decimals and common abbreviations. No other file may define these numbers: add a static test that fails if the constants appear elsewhere. Wiring into the validator is in T5.6. [§6.5] NR6.10 to NR6.14
  - Test: boundaries at 12, 13, 25, 26 words; 160 characters; 80, 81, 200, 201 characters; 3 and 4 sentences; header 60 and 61; "Check whether the customer account is verified before issuing a refund" passes; a pasted paragraph, a prefix of it and a 90 percent near-copy are rejected; markers do not count; Text and authored blocks are exempt.
  - deps: T9.1
- [x] **T12.10 (required)** Property P14: for any generated label, cell or header, `check*` returns `ok`, `warn` or `reject` according to the constants. Inline markers do not count. The limits are not applied to Text or authored blocks. [§17 P14] NR6.10 to NR6.14, NR14.8
  - deps: T12.9

## Phase 13: Hosted workspaces and release readiness (cycle E)

Gate: two browsers cannot see each other's documents. Hosted start-up refuses unsafe settings. Retention, export and import work. Nothing leaks the key, the model name or quota numbers. Public access stays off until you approve. Hosted mode never uses `server/data`. [design section 16]

- [x] **T13.1** Hosted mode configuration and start-up checks: `OMNI_MODE`, hosted data root that may not be or lie inside `server/data`, origin allow-list, `OMNI_AUTH_SECRET`, `PUBLIC_BASE_URL`, email provider settings, unverified-account TTL, explicit budget and release flag. Hosted mode refuses to start when any required setting is missing, and refuses the file outbox sender. Local mode is unchanged. Required for launch. [§16.2, §16.3] NR15.5, NR15.12
  - deps: T12.2
- [x] **T13.2** OwnerIdentity interface and requireAuth/requireVerified middleware: the local/sandbox resolver returns the implicit owner; the hosted resolver reads the authenticated session; origin check on state-changing requests. Required for launch. [§16.3] NR15.1, NR15.4
  - deps: T13.1, T13.17, T13.18, T13.19
- [x] **T13.3** Owner-scoped storage per accountId: every documents route, history, restore, delete and export stays inside the caller's workspace. Another account's id behaves like a missing one. Local mode keeps one implicit owner on the existing data root. Phase 1 snapshot rules apply per account. Required for launch. [§16.4] NR15.4
  - Test: guessed ids, history ids and restore across accounts; extends the Phase 1 storage tests with temporary roots only.
  - deps: T13.2
- [-] **T13.4** Storage fairness caps per workspace (document count, size per document, total), friendly message when reached. [§16.4, §16.12] NR15.18
  - deps: T13.3
- [ ] **T13.5** Retention per NR15.6: delete unverified accounts and their data after 7 days, optional inactive-account deletion behind a flag (off by default), last activity written at most once a day. Limited to the hosted root, with a dry run and count-only logs. Never runs in local or sandbox mode. Required for launch. [§16.10] NR15.6
  - deps: T13.3, T13.17
- [ ] **T13.6** Export and import: one document or all documents, schema validation, new ids on collisions, no replacement without confirmation and a verified snapshot, size caps. UI in the Documents menu. [§16.9] NR15.7
  - deps: T13.3
- [ ] **T13.7** Account notice at registration and in the account menu: documents belong to this account, how to export and delete, and the retention rules. Required for launch. [§16.9] NR15.8
  - deps: T13.6, T13.22
- [ ] **T13.8** AI privacy notice: plain words that AI processing sends content to Google, shown at registration, before first AI use and reachable afterwards, worded from the verified terms. [§16.7] NR15.9
  - deps: T13.9, T5.13
- [x] **T13.9** Gemini tier and terms verification (release gate): I read the current Gemini API terms and pricing for your tier and write a short report with sources and date. You confirm the tier and billing state in Google AI Studio. No assumption of privacy. Start early, together with T12.8. [§16.7] NR15.10
- [x] **T13.10** Same-origin API base for the hosted build, origin allow-list instead of open CORS, security headers, trusted proxy setting, request ids, log redaction. [§16.2] NR15.2, NR15.18
  - deps: T13.1
- [ ] **T13.11** Abuse protection v1: login, registration, resend and reset throttling, per-IP backstop, per-account limits wired to the gateway, body size caps. The invisible challenge stays deferred. Required for launch. [§16.5] NR15.18
  - deps: T13.2, T13.10, T13.21
- [ ] **T13.12** Hosted tests: auth tests with a mock EmailSender (two-account isolation, enumeration uniformity, brute-force throttle, session fixation, cookie flags, token expiry and single use, session revocation, deletion cascade), start-up refusals, leak checks (key, model, quotas in responses, bundle, UI text and logs), retention, export and import round trip, simulated multi-user load on a mock provider, and a two-browser sandbox end-to-end check using the file outbox. Required for launch. NR15.19
  - deps: T13.1 to T13.11, T13.17 to T13.23
- [ ] **T13.13** Hosting checklist for one server instance: environment variables, secret handling, HTTPS reverse proxy, process manager, email domain SPF/DKIM/DMARC, email provider credentials as secrets, backups of `auth.sqlite`, the hosted root and the ledger, Google-side controls (API key restriction, quota cap, billing alerts). A document, not a deployment. [§16.8] NR15.17
  - deps: T13.12
- [ ] **T13.14** Release gate review: tier report accepted (T13.9), spending limit approved (T12.8), notices checked, auth tests green (T13.12), ledger fail-closed verified (T13.15), email provider verified with a real test mailbox (user task), final regression green (T11.1). Public access stays off until you approve it explicitly. NR15.10, NR15.12
  - deps: T13.13, T12.8, T13.9, T11.1, T13.12, T13.15
- [x] **T13.15** Pause the gateway on repeated ledger write failures (fail closed), with a mock-fs failure test, recovery test and no leakage test. Release gate: hosted release requires it. NR15.20
  - deps: T12.2
- [x] **T13.16** Authentication library spike and decision record: verify the checklist in design §16.3.2 in a sandbox against Express 5, document the result and the chosen library (Better Auth recommended) or the fallback. No production wiring, no real emails. Required for launch. [§16.3.2] NR15.1
  - deps: T12.2
- [x] **T13.17** Account store: SQLite schema at `<hostedRoot>/auth/auth.sqlite` with versioned migrations, startup check, opaque account ids, normalized unique emails, hosted-root guard. Tests on temp dirs. Required for launch. [§16.3] NR15.1, NR15.5
  - deps: T13.1, T13.16
- [x] **T13.18** EmailSender interface, FileOutboxSender (sandbox and tests only), provider implementation behind configuration (no credentials and no real sending in tests), email templates. Required for launch. [§16.3] NR15.2
  - deps: T13.17
- [x] **T13.19** Registration, email verification (hashed single-use 24 h tokens), resend limits, login, logout, session cookie flags and rotation, `GET /api/auth/me`. Required for launch. [§16.3] NR15.1, NR15.2
  - deps: T13.18
- [x] **T13.20** Password reset and recovery (hashed single-use 1 h tokens, revoke other sessions, uniform responses), change password, sign out everywhere. Required for launch. [§16.3] NR15.3
  - deps: T13.19
- [x] **T13.21** Brute-force and enumeration protections: progressive throttle and lockout per account and IP, dummy-hash timing equalisation, generic errors, security-event logging without secrets or emails. Required for launch. [§16.3, §16.5] NR15.3, NR15.18
  - deps: T13.20
- [x] **T13.22** Account frontend: AuthProvider, sign-up (with AI privacy notice and terms link), sign-in, verify-email landing, forgot and reset pages, account menu (sign out, sign out everywhere, export, delete). Signed-out hosted state shows only auth screens; local mode shows no auth UI. Required for launch. [§16.3] NR15.1, NR15.9
  - deps: T13.19, T13.20, T13.21
- [ ] **T13.23** Account deletion (password and typed confirmation) cascading to workspace, history and snapshots, with ledger entries kept only as anonymized counters; unverified-account purge job hook used by T13.5. Required for launch. [§16.10] NR15.6
  - deps: T13.3, T13.5, T13.20

## Phase 11: Regression and wrap-up (priority 10)

- [x] **T11.1** Full suite, lint, type-check and production build. `npm run check:bundle`. NR14.4
- [x] **T11.2** (rewritten) Manual pass in the sandbox: create document, Text edits, empty views and their empty states, extract each view, Apply and Discard, edit a source while a Proposal is pending and see it turn stale with a reason and Regenerate, edit derived nodes, change a source and watch "source changed" without any derived change, explicit per-block update, "Update all unedited", undo of an update, push with confirmation, Mind Map delete re-attachment, spreadsheet keyboard and paste, layouts, formatting in every view with visible markers while editing in Text, floating chat, history restore. NR14.4
- [x] **T11.3** Repeat the live Gemini checks (T5.12 and T5.13) on the finished product: extraction quality, rejection of invented content, empty flowchart, no source deletion, and the leak checks. Opt-in command; it fails clearly if the key or configuration is missing and never reports mocked results as real. NR15.19
- [x] **T11.4** Add a superseded banner to the old AI spec requirements file, if you approve editing it. Otherwise the supersession table in `requirements.md` stands alone. [requirements]
- [x] **T11.5** Final report: files changed, tests, known limits, and confirmation that sandbox-only commands were used and the original documents were not touched.
- [ ] **T11.6 (optional)** Record the long-term fate of `/api/ai/edit` and `/api/ai/generate` (design §5.4). Pinned milestone snapshots are not approved and out of scope (design §5.2, O8): this task does not implement them, and the 50-snapshot retention stays unchanged.
- [ ] **T11.7** Run the release gate review (T13.14) and report. Public access stays off until you approve it. NR15.12
- [ ] **T11.8** Final checkpoint after all implementation tasks. Ensure all tests pass (including P1 to P22), confirm no file in `server/data` or the two original documents was read or changed, and ask the user if questions arise.

---

## Dependency summary

Phases 0 to 4 exist. Their `[VERIFY]` tasks run first. The listed gaps (T1.9, T3.11 to T3.22, T4.2, T4.10 to T4.12) are real work.

```
Foundations (exist)  P0 -> P1 -> P2 ; P0 -> P3 -> P4        verify only, then the gap tasks below

Cycle A  (Phase 3 and 4 gaps, Phase 12 core, 5 and 6, with live Gemini checks)
  A0  T9.1 (pure, pulled forward from cycle B) , T12.9 -> T12.10     Limits module needs toPlain
      T12.1, T12.5 -> T12.2 -> T12.3, T12.4 -> T12.6                 gateway and cost control
  A1  T3.11 -> T3.12 -> T3.13, T3.14 -> T3.15 -> T3.18, T3.19, T3.20  freshness, then P1 to P3
      T3.16 -> T3.21 ; T3.17 (needs T4.4) ; T3.22 ; T3.23 (needs T3.14) ; T4.2
      T4.10 -> T4.11, T4.12                                           empty states, preservation, P13, P19
  A2  T5.1 -> T5.2, T5.3, T5.4 -> T5.14 ; T5.6 -> T5.7, T5.8, T5.15 ; T6.1
      T5.5 -> T12.7, T5.10 ; T5.9 ; T5.16 (needs T3.23, T5.5, T5.9)
  A3  T5.11 -> T5.12 -> T5.13
      T12.8 + T13.9                      cost estimate and tier verification -> you approve the spending limit
  A4  T6.10 -> T6.11 (needs T6.4, T5.1) -> T6.12 (needs T3.14, T3.15, T3.17) and T6.13 (needs T5.6, T5.7)
      T6.15 ; T6.5 ; T6.7 (needs T5.4) ; T6.6 -> T6.14 -> T6.16 -> T6.9
      properties T6.17 to T6.24
      then re-run T5.12, T5.13 after sync

Cycle B  (Phases 7 and 8)
  B0  T7.1, T8.1, T8.2                pure modules
  B1  T7.2, T7.3 -> T7.4, T7.5 ; T7.7 (with the preservation audit) ; T8.3, T8.4
  B2  T7.6 (needs T6.7)  ->  T7.8, T8.5

Cycle C  (Phases 9 and 10)
  C0  T9.2 (needs T7.3), T9.3 (needs T8.3, T8.4), T9.4, T9.5 -> T9.7 ; T9.6
  C1  T10.1 -> T10.2, T10.3 -> T10.4  (T9.4 and T10 edit the same chat files, so one pass)

Cycle E  (Phase 13)
  E0  foundation: T13.16 (spike) , T13.1 , T13.10 , T13.15
  E1  accounts: T13.17 -> T13.18 -> T13.19 -> T13.20 -> T13.21
  E2  identity and isolation: T13.2 -> T13.3 -> T13.4
  E3  frontend and AI protection: T13.22 , T13.11 , T13.9 -> T13.8 (T13.8 also needs T5.13)
  E4  data lifecycle: T13.6 -> T13.7 , T13.5 , T13.23
  E5  verification and docs: T13.12 , T13.13
  E6  gate: T13.14 (needs T12.8, T13.9, T13.15, T13.12, real mailbox check) , T11.7 , T11.8

Cycle D  (Phase 11 and the release gate)
  D0  T11.1 -> T11.2 -> T11.3 (live Gemini again) -> T11.5, T11.7 -> T13.14 -> T13.13 review -> T11.8 (final checkpoint)
```

Property coverage: P1 T3.18, P2 T3.19, P3 T3.20, P4 T6.18, P5 T6.19, P6 T6.9, P7 T6.20, P8 T6.21, P9 T6.22, P10 and P11 T6.23, P12 T3.21, P13 T4.11, P14 T12.10, P15 T5.14, P16 T3.22, P17 T6.17, P18 T9.6, P19 T4.12, P20 T1.9, P21 T6.24, P22 T5.16 (with the entry point enumeration in T3.23).

Same-file rule inside a cycle: `MindMapView` and `FlowchartView` (T6.4, T6.6, T8.3, T8.4, T9.3), `GridView` and `TableEditor` (T7.x, T9.2), `ChatPanel` and `ProposalCard` (T3.15, T5.5, T6.6, T6.12, T9.4, T10.x), `documentStore` (T3.14 only) and `proposalStore` (T3.12 only) are edited by one task at a time.

Review points: each cycle ends with a stop for your review. Inside a cycle, a checkpoint needs a green suite and stops only on a failure or a decision that is yours. Public access has two release gates that only you can open: the spending limit (T12.8) and the tier and privacy verification (T13.9), and a final explicit approval (T13.14).
