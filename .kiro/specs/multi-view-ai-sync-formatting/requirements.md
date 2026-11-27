# Requirements: Omni multi-view architecture, extraction, sync and safety

Status: DRAFT v2, awaiting review. Nothing in this spec has been implemented.

Note for the owner (unresolved): the status line above conflicts with the repository, which already contains `ownership.ts`, an `origin` field in the schema, and a proposal store. The status claim is left unchanged for you to resolve. Also, the NR4 amendment (no automatic refresh, see "Amendments to earlier requirements") means `design.md` and `tasks.md` are out of step with this document and need aligning later.

This spec supersedes parts of `.kiro/specs/omni-ai-assistant/requirements.md`. That spec is kept unchanged for history. The mapping is in "Supersession of the old AI spec" at the end.

## Glossary

- **Source block**: a Text-owned block (`heading`, `paragraph`, `list`). The document title also counts as source content.
- **View block**: a block owned by Grid (`table`), Mind Map (`concept`) or Flowchart (`process`, `decision`).
- **Derived block**: a view block with an `origin` that names the source content it came from.
- **Authored block**: a view block with no `origin`, created by the user in that view.
- **Proposal**: a set of changes (a Change_Set plus metadata) shown to the user for Apply or Discard. Nothing in it is applied until the user applies it.
- **Empty view**: a view that owns no blocks of the open document. It is a display state only and never changes the document.
- **Freshness snapshot**: the record stored in a Proposal at generation time of every relevant source, target, origin ref and, for update Proposals, the derived block content and hash (NR5.5).
- **Stale Proposal**: a Proposal whose freshness snapshot no longer matches the current document. It cannot be applied (NR5.8 to NR5.13).
- **Source changed**: a status on a derived block, shown when the current source, found by matching the ref's stored `text`, differs from the source text the derived content was generated from (ref `text` and `aligned` stay as generated until an explicit update, "Keep mine" or a confirmed push). It changes no content.
- **Limits module**: the single shared module of constants that defines extraction conciseness limits (NR6.10 to NR6.15).
- **Original documents**: the stored documents `e20774ad-f887-4638-afa8-dc248ba087ab` and `0fc38654-6740-4f58-a6b1-22aa9bf09812`.

## NR1 Source preservation and non-destructive conversion

1. Original Text content SHALL remain intact when a view is generated, refreshed or converted.
2. Conversion, extraction and view generation SHALL NOT delete, replace, retype or reorder source blocks.
3. A source block SHALL change only through (a) the Text editor, (b) an applied Proposal whose target view is Text, or (c) an explicit, confirmed push from a derived node.
4. Switching views SHALL NOT change the stored document.
5. Deleting a derived or authored block SHALL NOT delete or alter any source block.
6. An empty view SHALL NEVER cause any block of the document to be deleted, converted, retyped, reordered or rewritten.
7. Loading a document SHALL NOT rewrite its stored file.
8. Saving after an edit SHALL preserve every unrelated block, relationship, node position and unknown field of the stored document. Unknown fields (top-level document fields, block fields, relationship fields and `views` entries) SHALL NOT be silently discarded on load or save. IF a test shows that load or save loses unknown fields, THEN the save path SHALL be fixed so that existing data is preserved.

## NR2 Ownership: each view shows its own content

1. Text SHALL show `heading`, `paragraph` and `list` blocks, and SHALL show `table` blocks as a read-only preview.
2. Grid SHALL show `table` blocks as sheets. Mind Map SHALL show `concept` blocks. Flowchart SHALL show `process` and `decision` blocks.
3. A block SHALL NOT be displayed as an editable item in a view that does not own it.
4. Relationships SHALL be displayed only when both endpoints are visible in the view. Relationships that are not displayed SHALL be preserved.
5. New relationships SHALL connect two blocks of the same owner. Mind Map SHALL offer `parent-child` and `related`. Flowchart SHALL offer `next` and `branch`.
6. A stored document created before this spec SHALL load without migration and without any change to its stored file.
7. WHEN a view is empty, THE view SHALL show an empty state that states how many blocks of the document the view does not show and which view shows them, and SHALL offer rule-based extraction, "Improve with AI" (which produces a Proposal) and manual creation.
8. WHEN a user creates a block in a view, THE system SHALL create a block of the type that view owns.

## NR3 Provenance

1. Every derived block SHALL identify the source block, list item, text span or document title it was derived from (`origin.refs`).
2. A block written by the AI from scratch SHALL be marked `method: "ai-new"` and SHALL be labelled as AI-written in the preview and in the view.
3. Authored blocks SHALL have no `origin`.
4. `origin` SHALL be accepted only on view-owned blocks, and its refs SHALL point only to source content. Derived-from-derived chains and self references SHALL be rejected.
5. Derived tables SHALL identify the source list item of each row (`rowKeys` and `origin.rowRefs`). If row keys do not match rows, the rows SHALL be treated as unlinked and SHALL NOT be guessed.
6. Adding `origin` SHALL be an additive optional schema change. `schemaVersion` stays 1.
7. Derived blocks SHALL be linked to their sources exclusively through `origin.refs`. The AI and the rule extractors SHALL NOT create `related` or any other Relationship to represent a link between a derived block and its source block.
8. The server SHALL reject any Change_Set operation that adds a Relationship whose endpoints are owned by different views. Relationships remain for connections between blocks of the same owner (NR2.5).
9. A validator and a test SHALL check NR3.7 and NR3.8 for AI and extractor output.
10. `origin.generatedHash` SHALL record the generated-content baseline (the hash of the derived content as generated or last successfully regenerated) for BOTH rule-method and AI-method blocks. The system SHALL set it when a block is generated (rule extractor or AI) and after every successful generated update, and SHALL NOT set it for a failed, stale or discarded Proposal. A schema rule SHALL still require it for `rule` blocks; for `ai` blocks it MAY be absent only in data created before this change (see NR4.15). `ai-new` blocks have no refs and are not updated from sources.

## NR4 Synchronization

1. Editing a derived block in its view SHALL change only that block. It SHALL NOT modify Text.
2. Pushing a derived edit back to Text SHALL require an explicit action and a confirmation that shows the source location and the before and after text. A confirmed push SHALL be applied as specified in NR4.13.
3. A push SHALL be allowed only when the source resolves exactly and the derivation is 1:1 (not lossy). Otherwise the action SHALL be unavailable and SHALL state why.
4. WHEN a source block changes, THE system SHALL NOT change any derived block (rule, ai or ai-new) as a side effect. Each affected derived block SHALL show a visible "source changed" status. Updating it SHALL be an explicit user action per block, or an explicit "Update all unedited" action for a set of blocks the user can see. The result SHALL be applied through a Proposal (NR5) for AI-method blocks, and through a shown before and after confirmation for rule-method blocks. An update Proposal SHALL be subject to the freshness snapshot and stale rules in NR5.5 and NR5.8 to NR5.13: IF the source or the derived block changed after the Proposal was generated, THEN the Proposal SHALL be stale and SHALL NOT be applicable. The same re-check SHALL apply to the before and after confirmation for rule-method blocks. In both cases the update SHALL use the existing Change_Set apply, so that stale checks, scope checks, saving and an undo record apply.
5. Manually edited derived content SHALL NEVER be overwritten silently. It SHALL show a "source changed" status, and updating it SHALL require an explicit per-block action. "Update all unedited" SHALL include only blocks (rule-method and AI-method alike) whose content hash equals `generatedHash`, with no draft pending, and with every ref resolved with sufficient confidence (NR4.15, NR4.16).
6. AI-method derived blocks SHALL NOT refresh automatically. They SHALL show "source changed" and MAY be refreshed through a Proposal.
7. Source matching SHALL NOT rely on list position alone. It SHALL use exact text, then a transaction diff anchored on unchanged items, then a similarity match that is unique and clearly better than the alternatives. Position MAY only break ties between identical texts. Reordering source items SHALL NEVER make a ref resolve to a different source item (NR4.17).
8. IF a source cannot be matched confidently, the derived block SHALL be marked `unresolved` (candidates exist) or `missing` (none), SHALL keep its content, and SHALL offer "choose source" and "detach". "Keep mine" is specified in NR4.14.
9. Deleting a source block SHALL leave derived blocks in place with a "source missing" status.
10. Explicit updates under NR4.4 SHALL be recorded in the undo log. After an undo, THE system SHALL recompute the "source changed" statuses. A confirmed push SHALL also create an undo record (NR4.13).
11. Selecting a block in one view SHALL highlight its linked blocks in other views.
12. A source edit SHALL change only the source block. A property test SHALL show that derived blocks are byte-identical before and after any sequence of source edits that includes no explicit update action.
13. WHEN the user confirms a push from a derived node, THE system SHALL apply it through the normal document-change path (`applyAssistantChangeSet` with a Change_Set), classified `modifies-source`, with the explicit before and after confirmation and `ConfirmedSourceChange` semantics, and SHALL create one undo record. The confirmation SHALL carry the plan the user reviewed (source location, before text, after text, edit). IF that plan is missing or differs from a fresh re-plan at apply time, THEN THE system SHALL reject the push with reason `missing-shown` or `stale` before anything changes. The freshness and stale rules of NR5.5 and NR5.8 to NR5.13 SHALL apply. Undo SHALL restore the source text and the derived block's origin bookkeeping, and THE system SHALL recompute the statuses afterwards (NR4.10). IF saving fails after the confirmation, THEN THE system SHALL report the failure and keep the document and the undo log consistent, so that a retry or an undo remains possible. A push that is not confirmed SHALL change nothing.
14. WHEN the user chooses "Keep mine" on a derived block, THE system SHALL, for each ref that now resolves with a confident match (exact, anchored, relocated or similar, as defined by matching), set the ref's `blockId`, `occurrence`, `text` and `aligned` to the current matched source. For a ref whose matching is unresolved or ambiguous (`unresolved` or `missing`), THE system SHALL set only `aligned = text` and SHALL leave its status `unresolved` or `missing`, without guessing a source. For derived tables, rows whose `rowRefs` now match confidently SHALL be refreshed in the same way, and other rows SHALL be left as they are. "Keep mine" SHALL NOT change derived content, block type or `generatedHash`. Keep mine intentionally clears the "source changed" warning for that block: the user accepts the current state, the content MAY no longer reflect the current source, and later explicit updates recompute from the current source.
15. THE system SHALL detect manual edits of both rule-method and AI-method blocks by comparing the block's current content hash with `origin.generatedHash`. A block with no `generatedHash` (for example one created before this change) SHALL be treated as "baseline unknown": its status SHALL be reported as not edited but baseline unknown, it SHALL NOT be eligible for "Update all unedited", and a single-block update SHALL ask for the second confirmation. "Update all unedited" SHALL skip an edited block with reason `edited` for both methods. AI-method updates SHALL still use Proposals and never direct writes.
16. WHEN "Update all unedited" is built, THE system SHALL treat only exact, anchored and relocated matches as confident. A block with a `similar` match SHALL be skipped with reason `low-confidence`. An explicit single-block update MAY act on a `similar` match, because the user sees the before and after confirmation.
17. WHEN source items are reordered, THE matching SHALL NEVER resolve a ref to a different source item (different text). A ref MAY become `unresolved` or `missing` after a reorder when the evidence is insufficient, an exact match SHALL stay exact, and matching SHALL NOT be made more aggressive (no threshold changes) to preserve a match.

## NR5 Preview before apply

1. Every AI-produced or extractor-produced change to an existing document SHALL be shown as a Proposal first. Nothing SHALL be applied automatically.
2. A Proposal SHALL show added, changed, removed and relationship counts, a visual preview of added view content, before and after text for changes, and warnings.
3. A Proposal SHALL be classified `additive`, `modifies-view`, `modifies-source` or `destructive`. The last two SHALL require a second confirmation. Changing edited or authored view content SHALL also require it.
4. Apply SHALL use the existing Change_Set apply, so that stale checks (including the Proposal freshness checks in NR5.5 and NR5.8 to NR5.13), scope checks, saving and the undo record all still apply. Existing undo SHALL be kept.
5. WHEN a Proposal of any kind is generated (`additive`, `modifies-view`, `modifies-source`, `destructive`, rule-extractor, AI, legacy-edit, and sync or update Proposals), THE system SHALL record in the Proposal a freshness snapshot of every relevant item: every source block, list item, text span and document title that the Proposal cites, every origin ref it cites, every block or relationship the Proposal updates, deletes or moves, and, for an update Proposal, the current content and hash of the derived block being updated and the sources that block derives from.
6. A new message SHALL supersede a pending Proposal. Discard SHALL leave the document unchanged.
7. History sent to the model SHALL state that discarded or pending Proposals were not applied.
8. Before Apply, THE system SHALL re-check every item of the freshness snapshot against the current document. IF any relevant source or target changed, was deleted, or was moved so that its refs no longer resolve, or IF the derived block being updated changed since generation, THEN THE system SHALL mark the Proposal stale.
9. WHILE a Proposal is stale, THE system SHALL disable Apply, SHALL show the reason naming what changed, and SHALL offer to regenerate the Proposal.
10. A stale Proposal SHALL NEVER be applied, not partially, and not through a forced or confirmed second step. The second confirmation in NR5.3 SHALL NOT bypass staleness.
11. THE store SHALL run the freshness re-check at the moment of apply, together with the existing Change_Set stale check, so that the guarantee does not depend on the UI. IF the re-check finds a changed item, THEN THE store SHALL refuse the apply and SHALL leave the document and the undo log unchanged.
12. WHEN a user edits a relevant source or target while a Proposal is pending, THE system SHALL mark that Proposal stale immediately, without waiting for Apply.
13. WHEN an edit changes only content outside the freshness snapshot of a Proposal, THE system SHALL NOT mark that Proposal stale.
14. THE system SHALL apply the freshness rules of NR5.5 and NR5.8 to NR5.13 to every Proposal pathway, including the legacy routes (`/api/ai/edit`), chat, rule extractors, sync and update Proposals and explicit rule updates. No route SHALL bypass stale protection, and every apply entry point of the document store SHALL go through `checkFreshness`. A legacy `/api/ai/edit` Proposal SHALL carry a freshness snapshot built from the document revision it was generated against, and THE system SHALL re-check it at Apply.
15. WHEN `/api/ai/generate` creates a new document, THE system SHALL treat the result as a new-document Proposal for which no existing document can go stale, and SHALL apply it only if the target document id still does not exist.

## NR6 Extraction and no invention

1. Extraction SHALL produce only the information relevant to the target view, not a copy of the text.
2. Mind Map extraction SHALL produce a hierarchy (root, branches, leaves) with short labels and bounded size.
3. Flowchart extraction SHALL produce steps and decisions only where the text describes a process. IF none is found, it SHALL report that and SHALL NOT force informational text into a flowchart.
4. Grid extraction SHALL produce tables from lists with a term and description structure.
5. Extracted content SHALL be supported by its cited sources. Rule extraction SHALL NOT add words that are not in the source. AI output SHALL be validated for source support (full support passes, partial support passes with a warning, low support is rejected).
6. Rule extraction SHALL NOT invent a decision branch that the text does not state.
7. Conversion and extraction by the AI SHALL be additive-only. The server SHALL reject any update, delete or move operation in these intents.
8. The server SHALL derive the set of allowed target views from the request (active view, plus a view the user's message names). The model's `targetView` SHALL be accepted only if it is in that set.
9. DEFERRED: source-scope selection. Whole-document extraction remains the approved approach. A selection SHALL act as target scope for the active view only, and SHALL NOT restrict which sources an extraction may cite. A request with a selection and a different target view SHALL NOT be treated as source scope.
10. Extraction output SHALL be concise, as defined by the Limits module. All limits SHALL be constants in that one module and SHALL be tunable there only.
11. Mind Map and Flowchart labels SHALL target at most 12 words. IF a label exceeds 25 words or 160 characters, THEN THE server SHALL reject it. IF a label is between the target and the hard limit, THEN THE server SHALL accept it and THE Proposal SHALL show a warning.
12. Table cells SHALL target at most 80 characters. IF a cell exceeds 200 characters or 3 sentences, THEN THE server SHALL reject it. Between target and hard limit, THE Proposal SHALL show a warning. IF a header exceeds 60 characters, THEN THE server SHALL reject it.
13. IF a derived label or cell equals, is a prefix of, or is a near-copy of a whole source paragraph or list item longer than 25 words, THEN THE server SHALL reject it. A near-copy is normalized text containment of at least 90 percent of the source block text.
14. The limits in NR6.10 to NR6.13 SHALL be measured on plain text with markers removed. They SHALL NOT apply to Text view blocks or to manually authored blocks.
15. WHEN the AI intent is convert, key terms (heading text and bold spans) from the cited sources SHOULD appear in the extracted content or be mentioned in the reply. A missing key term SHALL produce a warning and SHALL NOT cause rejection.
16. Explicit updates of derived blocks under NR4.4 SHALL be a separate intent from convert and extract. NR6.7 (additive-only) applies to convert and extract. An update intent MAY change only the derived blocks the user selected for update. An update Proposal SHALL record a freshness snapshot and SHALL be subject to the stale rules in NR5.5 and NR5.8 to NR5.13, including the current content and hash of each derived block it updates. An `update` Proposal SHALL be produced only from an explicit user selection or an explicit user action (per-block "Update from text", "Update all unedited"). A plain chat message without a selection SHALL NOT produce update operations on derived blocks.

## NR7 Storage safety, history and sandbox

1. Before every successful overwrite of an existing stored document, the server SHALL create a new snapshot that is a byte-exact copy of the file being replaced.
2. The server SHALL verify the snapshot before replacing the document. IF the snapshot cannot be created or verified, the overwrite SHALL NOT happen and the request SHALL fail with the stored document untouched.
3. Snapshots SHALL never overwrite an existing snapshot.
4. The server SHALL keep the latest 50 snapshots per document. A failure while pruning SHALL NOT fail the save.
5. The server SHALL snapshot before restore and before delete. IF that snapshot fails, the restore or delete SHALL NOT happen.
6. Restore SHALL reproduce the snapshot's document exactly.
7. All document file access SHALL go through one storage module. Concurrent operations on one document SHALL be serialized.
8. The data directory, port and API URL SHALL be configurable (`OMNI_DATA_DIR`, `PORT`, `VITE_API_URL`). Defaults SHALL stay unchanged.
9. Development and manual testing SHALL use a separate sandbox data directory and port. The frontend SHALL show which server it is connected to, and SHALL show a visible sandbox indicator when it is the sandbox.
10. Automated tests SHALL use temporary directories or in-memory fixtures. No implementation, test or script command SHALL read or write the original documents. The storage module SHALL refuse to run in sandbox or test mode against the protected default directory.
11. The original documents SHALL NOT be migrated, repaired, overwritten or deleted.

## NR8 Legacy AI endpoints

1. `POST /api/ai/edit` SHALL NOT write to disk. It SHALL return a proposed change (`persisted: false`, a Change_Set and warnings) validated by the same rules as chat, with target view Text. The resulting Proposal is subject to NR5.14.
2. The store's legacy edit action SHALL show its result as a Proposal and SHALL NOT replace the open document.
3. `POST /api/ai/generate` SHALL NOT write to disk. It SHALL return a generated document as a proposal (`persisted: false`, the `document`, a Change_Set that fills an empty document with it, and `warnings`), and the client creates the document only if the user approves. Its stale rule is in NR5.15.
4. The long-term status of these endpoints SHALL be decided after the chat flow ships.

## NR9 Spreadsheet Grid (v1)

1. The Grid view SHALL present table blocks as sheets with a tab strip (add, rename, delete with confirmation).
2. A sheet SHALL show column letters, row numbers and a frozen header row.
3. A sheet SHALL support range selection, copy, cut and paste as tab-separated text (growing rows and columns when needed), clearing a selection with Delete, fill down, keyboard navigation, inserting and deleting rows and columns, column resizing and CSV export.
4. Formulas, sorting, filtering, merged cells and charts are out of scope for v1.
5. Cell edits SHALL use the existing commit path (pending-edit registry, store validation, save queue).
6. Derived sheets SHALL show their source and link status.

## NR10 Mind Map and Flowchart behaviour

1. Mind Map SHALL lay nodes out as a tree from `parent-child` relationships. Flowchart SHALL lay them out in layers from `next` and `branch` relationships, with labelled branches and computed start and end shapes.
2. Saved positions SHALL be kept only for nodes the user dragged. Auto-layout SHALL clear them.
3. Deleting a Mind Map node SHALL re-attach its children to the deleted node's parent and SHALL NOT delete the subtree.
4. Node editing SHALL use the pending-edit registry. Long labels SHALL wrap and show full text on hover.
5. An empty view SHALL show the empty state defined in NR2.7.

## NR11 Inline formatting

1. Bold, italic and code markers SHALL render as formatting in every view when the block is not being edited, including graph labels, table cells, the Text table preview and chat messages.
2. While a block is being edited in the Text view, the Markdown markers SHALL stay visible.
3. Storage SHALL remain plain strings. A shared parse, render and serialize module SHALL allow a future WYSIWYG editor to be added without a storage change.
4. Rendering SHALL build React or SVG nodes only and SHALL NOT inject HTML.
5. The Text editor SHALL remain a plain text control. Contenteditable, hidden-marker editing and any WYSIWYG editor are OUT OF SCOPE and deferred.
6. Ctrl+B, Ctrl+I and Ctrl+E SHALL keep toggling markers as they do today.
7. Formatting SHALL survive view switches, and the stored string SHALL remain unchanged by a view switch.
8. WHEN not being edited, graph labels, table cells and chat messages SHALL render markers as formatting. The inputs for editing a node label or a cell SHALL show the stored string with markers.

## NR12 Floating chat

1. The chat SHALL be a fixed panel at the bottom-right, independent of the document layout.
2. Opening, closing or resizing the chat SHALL NOT change the size, scroll position or layout of the editor or any view.
3. Collapsed, the chat SHALL be a launcher button that shows pending requests and waiting Proposals.
4. The chat SHALL keep its messages and draft across view switches, and SHALL be usable by keyboard (Esc collapses and returns focus to the launcher).
5. WHEN no saved document is open, sending SHALL be disabled with an explanation.

## NR13 Document creation

1. A "New document" control SHALL be available near the document title and in the document navigation.
2. A user SHALL be able to create, name, edit and save a new document without any existing stored document.
3. WHEN no saved document is open, every view SHALL show a welcome panel with creation and a list of recent documents.

## NR14 Tests and regression

1. A preservation property test SHALL show that, over random sequences of extract, apply, node edit, node delete, sync and undo, source blocks never change except through Text-view actions.
2. Tests SHALL cover each rule in NR4 and NR7, including exact restoration and fail-closed snapshots.
3. Tests that assert "every view shows every block" or "every source text is copied" SHALL be replaced by ownership and extraction tests.
4. The suite SHALL pass with 0 failures before each phase is closed. Real-model behaviour and browser layout SHALL be checked in a manual pass in the sandbox.
5. A test SHALL show that loading and re-saving a document that has only text blocks, with the Grid, Mind Map and Flowchart views empty, leaves all original blocks and relationships byte-equal after save. A fixture with unknown fields at the top-level document, block, relationship and `views` entry levels SHALL keep all of them after load and save. The preservation test SHALL run before any save-path fix and the fix SHALL be made only if it fails. Tests SHALL use fixtures only and SHALL NOT use the original documents.
6. A property test SHALL cover NR4.12 (derived blocks byte-identical across source edits without an explicit update).
7. Tests SHALL cover NR3.7 to NR3.9 (no cross-owner provenance Relationships, server rejection).
8. Tests SHALL cover NR6.10 to NR6.15, including that a realistic long process step such as "Check whether the customer account is verified before issuing a refund" passes, that a pasted paragraph fails, that values between target and hard limit warn, and that the limits do not apply to Text or authored blocks.
9. Tests SHALL cover NR2.7, NR2.8, NR11.2 and NR11.5 to NR11.8.
10. A property test SHALL show that, for any Proposal kind and any edit to a relevant source or target after generation, apply is refused and the document and the undo log are unchanged (NR5.8 to NR5.11). The test SHALL cover refusal both through the UI path and directly in the store.
11. A property test SHALL show that an edit outside the freshness snapshot of a Proposal does not make it stale and that the Proposal can still be applied (NR5.13).
12. Tests SHALL show that a stale update Proposal results when the source changed, when the derived block changed, and when the refs no longer resolve after a move or delete. They SHALL also show that a Proposal pending during an edit of a relevant source becomes stale immediately, and that a stale Proposal cannot be applied through the second confirmation (NR5.10, NR5.12, NR4.4, NR6.16).
13. A required test SHALL show that a plain chat message without a selection, including a message such as "update the mind map", produces no update operations on derived blocks, and that an `update` Proposal is produced only from an explicit selection or an explicit action (NR6.16, NR4.4).
14. A required test SHALL enumerate every apply entry point in the document store and every Proposal pathway (chat, rule extractors, sync and update, explicit rule updates, legacy `/api/ai/edit`, legacy `/api/ai/generate`) and show that each goes through `checkFreshness`, or, for a new-document `/api/ai/generate` Proposal, through the target-id-does-not-exist check (NR5.14).
15. A required test SHALL show that unknown fields at the top-level document, block, relationship and `views` entry levels survive load and save unchanged, using a fixture with unknown fields at each level and never an original document (NR1.8, NR14.5).

## NR15 Hosted operation and cost protection

Omni is to be a website that anyone can register for with an email address and a password, and then use, including its AI features. These requirements apply to the hosted mode. Local and sandbox mode keep working as before, with one implicit owner and no accounts. Anonymous browser-based sessions are not used in hosted mode.

1. Registration and AI access (replaces the earlier anonymous access requirement). WHEN a visitor registers on the hosted site with an email address and a password, THEN the system SHALL create a user account. There SHALL be no API key entry, no model choice and no visible quota setting. AI features SHALL be available only to a signed-in account whose email address is verified.
2. Central key. All AI requests SHALL go through one backend AI service that uses a single server-held Gemini API key. The key SHALL NOT appear in frontend code, browser traffic, API responses, logs, test reports or the repository.
3. Single entry. No code path SHALL call the model except through the AI gateway: chat, extraction and the legacy `/api/ai/generate` and `/api/ai/edit` routes included. A test SHALL enforce this.
4. Strict workspace isolation (replaces the earlier browser-based private workspaces). Every documents route, and every history, snapshot, restore, import, export, delete and AI call SHALL be scoped to the authenticated account id. WHEN a request names a document id that belongs to another account, THEN the system SHALL respond as it does for a missing document. The AI usage ledger and the per-user limits in NR15.11 SHALL be keyed by account id.
5. Protected originals. Hosted mode SHALL refuse to start if its data root is, or lies inside, `server/data`. It SHALL never serve `server/data/documents`. Local and sandbox mode SHALL keep one implicit owner and their current behaviour.
6. Retention (replaces the earlier 90-day inactive workspace deletion). An unverified account and its data SHALL be deleted 7 days after registration. A verified account SHALL NOT be deleted automatically for inactivity unless the operator enables inactive-account deletion; the default SHALL be off. Deletion SHALL be limited to the hosted data root, last activity SHALL be recorded at most once a day, and a dry-run mode SHALL exist.
7. Export and import. The first hosted version SHALL let a user export one document or all documents, and import them. Import SHALL validate against the document schema, SHALL give new ids on a collision, and SHALL NOT replace an existing document without confirmation and a verified snapshot. Private recovery links are deferred because of their security implications.
8. Account notice (replaces the earlier browser-tied notice). The product SHALL explain briefly, at first sign-in and in the Documents menu, that the documents belong to the user's account, that export is available, and that account deletion is permanent.
9. AI privacy notice. The product SHALL tell users in plain words that AI processing sends their content to Google. It SHALL be shown before the first AI use and stay reachable afterwards. Its wording SHALL follow the verified terms for the actual API tier. The product SHALL NOT claim that documents are private from the AI provider.
10. Tier verification. Before public release, the actual Gemini API tier and the current data-use terms SHALL be verified and recorded. This is a release gate.
11. Automatic cost control. The server SHALL apply, without user action: per-user fair-use limits measured in tokens, a per-IP backstop, global rate and daily budget limits, a bounded queue, a circuit breaker for repeated upstream errors, and a kill switch. Validation retries SHALL count as billed calls. Usage SHALL be recorded in a ledger that survives restarts. The daily budget SHALL be set by backend configuration.
12. Budget approval gate. Public access SHALL stay off until the owner of the product approves a spending limit. That limit SHALL be based on an estimate made from measured token use with the selected model. Hosted mode SHALL NOT start with public access unless an explicit budget and an explicit release flag are configured.
13. Model handling. The server SHALL choose the model. Users SHALL NOT see or choose it, and no response, UI text or client-visible log SHALL name it. The server SHALL NOT switch models automatically. A different model MAY be used only after it passed the live qualification run (compatibility and output quality) and an operator configured it.
14. Graceful unavailability. IF AI is unavailable (capacity, daily cap, breaker, kill switch or no configuration), THEN the UI SHALL show a short friendly message with no quota numbers. Editing, saving, history, export, import and rule-based extraction SHALL keep working. The status check SHALL return only whether AI is available and whether to try "soon" or "later".
15. Rule-first extraction. The Extract buttons SHALL use the rule-based extractors first, with no AI use. AI extraction SHALL be an optional "Improve with AI" that produces a Proposal.
16. Proposals unchanged. Every AI change SHALL remain a Proposal with explicit Apply or Discard. Hosted mode SHALL NOT weaken NR1, NR5 or NR6.
17. Single instance. The first hosted version SHALL be designed for one server instance, with file-based storage and a durable ledger. Interfaces SHALL NOT prevent a later shared store, but scaling out is out of scope.
18. Abuse protection. Allowed origins SHALL be an explicit list. Request sizes SHALL be capped. Registration, login, verification-resend and reset-request attempts SHALL be rate limited as set out in NR15.27. Each account's workspace SHALL have storage caps that ordinary use never reaches. An invisible challenge for suspicious behaviour is deferred.
19. Tests. Tests SHALL show account isolation between two accounts, that the key, model name and quota numbers never reach the client, simulated multi-user load on a mock provider, and the gateway limits. Live tests with real Gemini SHALL be opt-in, SHALL fail clearly when the key or configuration is missing, SHALL NOT fall back to mocked results, and SHALL redact secrets from every report. Auth tests with a mock EmailSender SHALL cover registration, email verification, login and logout, password reset, enumeration uniformity of responses, brute-force throttling, session fixation, cookie flags, and isolation between two accounts.
20. Ledger persistence. If the gateway cannot persist its usage ledger (repeated write failures), THEN the gateway SHALL pause AI calls (fail closed, same friendly 'unavailable later' outcome, no counts shown) until persistence works again, and hosted mode SHALL NOT be released before this is implemented and tested.
21. Email verification. WHEN an account is registered, THEN the system SHALL email a verification link. The system SHALL require a verified email address before any AI use and before the creation of workspaces beyond a small unverified allowance set by backend configuration. A verification link SHALL be single-use and SHALL expire after 24 hours. The system SHALL store verification tokens only as hashes. Resending a verification email SHALL be rate limited.
22. Login and logout. WHEN a user submits a valid email address and password, THEN the system SHALL sign the user in. WHEN a user logs out, THEN the system SHALL revoke the server-side session.
23. Password storage. The system SHALL hash passwords with a memory-hard algorithm (argon2id or scrypt, with parameters following the current OWASP guidance) through one maintained library, and SHALL NOT use custom cryptography. The system SHALL NOT store or log a password in plain text. The system SHALL accept passwords of 10 to 128 characters, SHALL apply no composition rules, and SHALL reject passwords found in a blocklist of common passwords.
24. Password reset and recovery. WHEN a user requests a password reset, THEN the system SHALL email a single-use token link that expires after 1 hour and is stored only as a hash. WHEN a reset is completed, THEN the system SHALL revoke all other sessions of that account. Responses to registration, verification-resend and reset requests SHALL be uniform and SHALL NOT reveal whether an email address is registered, and their timing SHALL be similar for registered and unregistered addresses.
25. Session management. The system SHALL keep sessions server-side in the account store and SHALL identify them by a random session id in a signed, httpOnly, Secure, SameSite=Lax cookie. The system SHALL issue a new session id on login and on every privilege change. Sessions SHALL have an idle timeout and an absolute lifetime (proposed: 30 days sliding and 90 days absolute, to be confirmed) and SHALL be revocable. A user SHALL be able to list their sessions and sign out everywhere. WHEN a state-changing request arrives, THEN the system SHALL check its origin against the allowed-origins list, in addition to SameSite protection.
26. Account persistence. An account and its documents SHALL be available from any browser or device after sign-in.
27. Brute-force protection. The system SHALL throttle login attempts per account and per IP with a progressive delay and a temporary lock-out, without revealing whether the account exists. Registration, verification-resend and reset-request attempts SHALL each have a rate limit, and a per-IP backstop SHALL apply to all of them.
28. Email delivery. The system SHALL send email only through one EmailSender interface with a configurable provider. Sandbox and test mode SHALL use a local file outbox and SHALL NOT send real email. The repository SHALL NOT contain email credentials. An email SHALL contain no secret other than its single-use token link, and every link SHALL use HTTPS and the configured public base URL.
29. Account deletion. WHEN a signed-in user re-enters their password and confirms deletion, THEN the system SHALL permanently delete the account and all its documents, history and snapshots.
30. Privacy. WHEN a visitor registers, THEN the system SHALL show the AI privacy notice (NR15.9) and a link to the terms. The system SHALL store only the minimum personal data: email address, password hash and timestamps. Email addresses SHALL NOT appear in logs, except redacted or hashed, and SHALL NOT appear in AI requests.
31. Security event logging. The system SHALL log security events (failed login counts, password resets) without secrets, passwords, tokens or plain email addresses.

Amendments to earlier requirements (approved):
- NR15.1 and NR15.4 replaced: real email-and-password accounts replace anonymous sessions (approved). Anonymous browser-based sessions are not used in hosted mode; local and sandbox mode keep their single implicit owner.
- NR15.6 and NR15.8 replaced (consequence of accounts; the 90-day inactive workspace deletion is replaced by NR15.6, decision to confirm): retention is now unverified-account deletion after 7 days, with inactive-account deletion off by default, and the browser-tied notice is now an account notice. NR15.18 and NR15.19 gained account-related wording. NR15.21 to NR15.31 added. The 30-day sliding and 90-day absolute session lifetimes in NR15.25 are proposals to be confirmed.
- NR6.3 amended: an actionable instruction list under a process-cue heading counts as a process. An ordinary informational list does not.
- NR6.9 amended and DEFERRED: extraction uses the whole document. Source-scope selection is deferred. The selection acts as target scope for the active view only.
- NR9 amended: the block-list Grid is replaced by the spreadsheet Grid, and every stored block and table is preserved.
- NR4.4, NR4.10 amended (this revision): automatic refresh of rule-generated derived blocks is removed. No derived block changes as a side effect of a source edit. Updates are explicit and go through a Proposal or a before and after confirmation, with an undo record. `design.md` and `tasks.md` still describe the earlier refresh behaviour and need aligning later. They have not been edited.
- NR5.5 amended (this revision): source freshness and stale checks apply to every Proposal kind (additive, modifies-view, modifies-source, destructive, rule-extractor, sync and update), not only additive ones. Each Proposal records a freshness snapshot at generation, is re-checked before Apply and again inside the store at apply time, becomes stale immediately when a relevant item changes, and can never be applied while stale (new NR5.8 to NR5.13). NR4.4, NR6.16 and NR14.10 to NR14.12 refer to it. All earlier approved decisions (origin provenance, visible Markdown markers, explicit synchronisation, preservation of original content) are unchanged. `design.md` and `tasks.md` have not been edited and need aligning later.
- NR11.2 amended: markers stay visible while a block is edited in Text (MAY became SHALL).
- NR3.10 and NR4.13 to NR4.17 added (sync decisions 1 to 6: push through the Change_Set path with undo and mandatory `shown`, "Keep mine" refresh of confident refs, `generatedHash` baseline for AI blocks and "baseline unknown", bulk updates only for exact, anchored and relocated matches, reorder wording). NR4.2, NR4.5, NR4.7, NR4.8 and NR4.10 only gained cross-references.
- NR14.4 amended: real-model behaviour SHALL be checked with real Gemini through the opt-in live tests in NR15.19.

## Supersession of the old AI spec

`.kiro/specs/omni-ai-assistant/` stays in place. These requirements are changed by this spec:

| Old requirement | Status | Replaced or amended by |
|---|---|---|
| R1.1 Input_Bar docked at the bottom edge and not overlapping content | Superseded | NR12 |
| R2.6 Convert "represents all existing information" in the target view | Superseded | NR1, NR6 |
| R2.7, R2.8 Selected_Context semantics | Amended | NR6.9 (selection acts as target scope only, source-scope deferred) |
| R3.5 Conversion includes "100% of facts, items and relationships" | Superseded | NR1, NR6 |
| R3.7 Every new block connected, one root per group | Kept, amended | NR6 (extracted Mind Map root is the document title) |
| R3.13 No copying one flat text into several structures | Kept, strengthened | NR6.1, NR6.5 |
| R3.19 Conversions pass the target view's validator | Kept | plus NR6.7, NR6.8 |
| R3.20 Every source Block's text appears in a target Block or the reply | Superseded | NR1, NR6.5 |
| R4.1 Returned Change_Set is applied and persisted | Superseded for apply timing | NR5 (apply on user Apply; R4.2 to R4.30 apply from that point) |
| R4.9 Summary shown after a change is applied | Amended | NR5.2 (also before Apply) |
| R4.10 All four views display the updated document | Amended | NR2 (each view shows its own blocks) |
| R4.28 AI changes applied only through the Chat_UI | Amended | NR5 (through a Proposal Apply, from chat or a view) |
| R5.16 Keep `/api/ai/generate` and `/edit` unchanged | Superseded | NR8 |
| R8.6 Saved document shows the same blocks in every view | Superseded | NR2.3, NR2.6 (the stored file is still not altered) |
| R8.7 No schema change | Amended | NR3.6 (one additive optional field) |
| R9.9 View derivation test | Amended | NR14.3 |
| R9.15 Conversion coverage test over 12 pairs | Superseded | NR14.3 |
| R5.8, R5.20, R6, R7, R4.11 to R4.30 (apply, undo, secrets, limits) | Kept | unchanged |
