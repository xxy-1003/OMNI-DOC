# Implementation Plan: Omni AI Assistant

## Overview

The design uses TypeScript throughout, so all tasks use TypeScript. The plan builds the feature in eight stages, each testable before the next begins:

1. Shared Change_Set schema, apply and inverse logic, Undo_Record, and Mode_Conformance_Validator, with property tests (fast-check as a test-only devDependency).
2. Backend provider interface, Gemini provider, prompt builder, chat route, error mapping, and retry-once, tested with a mocked SDK client.
3. Frontend Document_Store changes: Undo_Log, apply and undo, stale and conflict handling, lifecycle hook integration.
4. Chat store (first-error-wins, retry, timeout) and Chat UI components.
5. REPL cleanup, including moving `resolveId`, the fallback for a persisted `repl` view, and the four-view switcher test.
6. End-to-end synchronization, conversion and distinctness tests, an opt-in live smoke check, and a secret-leak check of the frontend bundle.
7. Block selection, Selected_Context, scope enforcement, and scope expansion without confirmation (tasks 12 to 16). With a selection only the selected Blocks may change by default; an explicit request for more Blocks is accepted when the model returns a verified `scopeExpansion` (a verbatim quote of the current message); unrequested out-of-selection changes are rejected on the server and in the Document_Store.
8. Builds, lint, the full test run, the final checkpoint, and the final report (tasks 17 to 19).

Constraints that apply to every task:

- `requirements.md` and `design.md` are not modified.
- `/api/ai/generate` and `/api/ai/edit` and their tests stay unchanged.
- Node-position data is never part of a Change_Set. No second schema, operations layer, or persistence path is added.
- Property tests use fast-check with at least 100 runs and carry the comment `// Feature: omni-ai-assistant, Property N: <text>`.

## Tasks

- [x] 1. Shared schema, apply and undo logic, and conformance validators
  - [x] 1.1 Add fast-check as a test-only devDependency
    - Add `fast-check` to `devDependencies` in the root `package.json` and update `package-lock.json`
    - Change no other dependency version and no `server/package.json` dependency
    - _Requirements: 8.8, 9.5_

  - [x] 1.2 Create the shared Change_Set schema and message rules in `shared/assistant/`
    - Create `changeSet.ts` with `ViewIdSchema`, `OperationSchema` (addBlock, updateBlock, deleteBlock, moveBlock, addRelationship, updateRelationship, deleteRelationship, setTitle), `ChangeSetSchema` (max 500 operations), `ModelOperationSchema`, `ModelResponseSchema`, `ChatRequestSchema`, and `AssistantResponseSchema`
    - Require `expected` prior content on every update and delete operation and `expectedTitle` on `setTitle`
    - Create `messageRules.ts` with `MAX_MESSAGE_LENGTH`, `MAX_HISTORY`, and `validateMessageText`
    - Create `index.ts` re-exporting the folder; reuse `OmniDocumentSchema` and the existing block and relationship enums without changing `shared/document`
    - _Requirements: 2.12, 5.1, 5.18, 5.26, 7.1_

  - [ ]* 1.3 Write property and unit tests for the schema and message rules
    - **Property 7: Change_Set serialization round trip**
    - **Property 15: Message length and emptiness rules**
    - **Validates: Requirements 5.18, 1.7, 2.12**
    - Add a unit test that update and delete operations without `expected` are rejected
    - Create `src/__tests__/changeSetSchema.property.test.ts`
    - _Requirements: 5.26_

  - [x] 1.4 Add an optional `id` argument to `addRelationship`
    - Edit `src/core/document/operations.ts` so `addRelationship(doc, source, target, type, label?, id?)` uses `id` when given and `crypto.randomUUID()` otherwise
    - Keep existing callers and behavior unchanged
    - _Requirements: 4.1, 5.9, 8.4_

  - [x] 1.5 Implement `applyChangeSet`, `summarizeChangeSet`, and the Undo_Record types
    - Create `src/core/document/changeSet.ts` and add `export * from "./changeSet"` to `src/core/document/index.ts`
    - Pre-check ids (`missing-id`), check expected prior content (`stale`), apply through the existing operations, re-check added relationship endpoints against the final Document (`invalid-relationship`), return `invalid-operation` on id collision or schema failure
    - Work on a local copy so a failure leaves the input Document untouched
    - Build `UndoRecord` with `touched` items (`before` and `after`), ordered `inverse` operations, cascaded relationships, prior node positions, indices, and prior title; store no whole-Document snapshot
    - Implement `summarizeChangeSet` counts and `deletedBlocks` with labels
    - _Requirements: 4.1, 4.2, 4.3, 4.9, 4.11, 4.12, 4.14, 4.15, 4.17, 4.26, 5.26_

  - [x] 1.6 Implement `undoChangeSet` and `detectConflicts`
    - Extend `src/core/document/changeSet.ts` with `UndoResolution` (`auto`, `nonConflicting`, `overwrite`), `Conflict`, and `UndoOutcome`
    - Detect `modified`, `deleted`, `occupied`, and `referenced` conflicts, including dependency closure so removal never cascades onto a conflicting item
    - Run inverse operations in the documented order on a local copy so the undo is atomic; treat moves as order, not content
    - `overwrite` applies only to item keys listed explicitly and never to `deleted` or `occupied` items
    - _Requirements: 4.6, 4.7, 4.8, 4.18, 4.19, 4.20, 4.21, 4.22, 4.23_

  - [x] 1.7 Implement the Mode_Conformance_Validator and conversion coverage checker
    - Create `shared/assistant/conformance.ts` with `validateModeConformance(changeSet, view, resultingDocument, opts?)` and the independent per-View rule sets (Text, Grid, Mind Map, Flowchart) with stable rule ids
    - Create `shared/assistant/coverage.ts` with `blockTexts` and `checkConversionCoverage`
    - Re-implement the canonical table shape check over `unknown` inside `shared/assistant`
    - Export both from `shared/assistant/index.ts`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.14, 3.15, 3.16, 3.17, 3.20_

  - [x] 1.8 Create shared test helpers
    - Create `src/__tests__/helpers/assistantArb.ts` with `arbDocument`, `arbValidChangeSet(doc)`, `arbManualEdit(doc, touchedKeys)`, `arbViewContent(view)`, `arbModelOutput`, `documentsEqualIgnoringTimestamps`, and `referenceConverter(doc, targetView)`
    - Generated Documents must pass `OmniDocumentSchema`
    - _Requirements: 9.5, 9.6, 9.15_

  - [x] 1.9 Write property tests for apply
    - **Property 1: Applying a Change_Set preserves validity and untouched content**
    - **Property 6: Change summary matches the operations**
    - **Property 3: Rejected Change_Sets change nothing** (core level)
    - **Validates: Requirements 4.1, 4.2, 4.9, 4.11, 4.12, 4.14, 4.15, 4.17, 4.26, 5.26, 9.5, 9.7**
    - Create `src/__tests__/changeSetApply.property.test.ts`

  - [x] 1.10 Write property test for apply then undo
    - **Property 2: Apply then undo restores touched items and keeps manual edits**
    - **Validates: Requirements 4.3, 4.6, 4.7, 4.12, 4.18, 4.23, 9.6, 9.12**
    - Append to `src/__tests__/changeSetApply.property.test.ts`

  - [x] 1.11 Write property test for conflicts
    - **Property 4: Conflicting items are never overwritten without explicit confirmation**
    - **Validates: Requirements 4.19, 4.20, 4.21, 4.22, 4.23, 9.13**
    - Create `src/__tests__/changeSetUndoConflicts.property.test.ts`

  - [x]* 1.12 Write validator tests
    - **Property 9: Mode_Conformance_Validator accepts conformant output and rejects violations**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.14, 3.15, 3.16, 3.17, 9.10**
    - Add unit tests with one passing and one violating fixture per View, including a paragraph-only Change_Set that passes both Text and Grid
    - Create `src/__tests__/modeConformance.property.test.ts`
    - _Requirements: 3.15, 9.10_

  - [x] 1.13 Write concrete undo tests
    - Apply then undo without a manual edit gives a Document equal to the original (ignoring `updatedAt`)
    - Manually edit an AI-touched Block, undo, and check a Conflict is reported and the edit survives without confirmation
    - Create `src/__tests__/changeSetUndo.test.ts`
    - _Requirements: 9.12, 9.13_

- [x] 2. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Backend provider, prompt, pipeline, and chat route
  - [x] 3.1 Prepare the server for shared imports and a shared model constant
    - Add `paths: { "@shared/*": ["../shared/*"] }` to `server/tsconfig.json`
    - Change `const MODEL` in `server/src/services/ai.ts` to `export const MODEL` with the same value and no other change
    - Do not touch `routes/ai.ts`, `generateWithGemini`, or the existing `/generate` and `/edit` behavior
    - _Requirements: 5.15, 5.16, 5.19, 5.20, 5.21, 8.4_

  - [x] 3.2 Implement the provider interface and Gemini provider
    - Create `server/src/services/aiProvider.ts` with `AIProvider`, `ProviderError` (`quota`, `timeout`, `not-found`, `not-configured`, `other`), and `createGeminiProvider({ getApiKey, getModel, createClient? })`
    - Import `@google/genai` lazily; call `generateContent` with `responseMimeType: "application/json"` and `abortSignal`
    - Classify errors: 429 or `RESOURCE_EXHAUSTED` as quota, 404 as not-found, deadline abort as timeout, absent, empty, or whitespace key as not-configured
    - Resolve the model as `process.env.GEMINI_MODEL?.trim() || MODEL`, for chat only
    - _Requirements: 5.10, 5.11, 5.12, 5.13, 5.14, 5.15, 5.19, 5.22, 5.23, 5.25, 6.1, 6.7_

  - [x]* 3.3 Write mocked-SDK provider tests
    - Cover success, invalid JSON text, valid JSON that fails schema validation, quota, timeout, missing key (and empty and whitespace keys), and model-not-found
    - Check `getModel()` returns the default when `GEMINI_MODEL` is unset and the override when set
    - Use a fake client; no call reaches `@google/genai`
    - Create `src/__tests__/aiProvider.test.ts`
    - _Requirements: 5.22, 5.23, 9.4_

  - [x] 3.4 Implement the prompt builder
    - Create `server/src/services/assistantPrompt.ts` with `buildChatPrompt({ request, attempt, previousError })`
    - Include the output contract, the data-only instruction, the target View's rules, exactly one one-shot example per View, unset node positions, no flat-text copying, intent handling, Selected_Context restriction when present, view-named override, conversion rules, temporary-id convention, the Document without `views`, and the previous validation error on retry
    - _Requirements: 2.4, 2.7, 2.10, 2.11, 3.5, 3.6, 3.10, 3.11, 3.13, 3.21, 4.13, 7.1, 7.5_

  - [ ]* 3.5 Write prompt tests
    - Prompt contains the data-only instruction, the target View's rules, and exactly four examples (one per View)
    - Create `src/__tests__/assistantPrompt.test.ts`
    - _Requirements: 3.21, 7.5_

  - [x] 3.6 Implement the assistant pipeline
    - Create `server/src/services/assistantPipeline.ts` with `runAssistant({ request, provider, deadlineMs = 60000, log })`
    - Parse JSON, discard unsupported or position operations, parse with `ModelResponseSchema`, hydrate `expected` from the request Document, remap ids with `assignIds`, simulate with `applyChangeSet`, run `validateModeConformance` when content is added
    - Use one 60 s deadline for both attempts; call the provider exactly once more on any validation failure, then return 502 without a Change_Set
    - Map provider errors: quota to 429 with no retry, timeout to 504, not-found and other to 502, not-configured to 503
    - Log only error type, stage, and timestamp; never log the key or the Document; never write to disk
    - _Requirements: 3.18, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 5.12, 5.17, 5.25, 7.2_

  - [x] 3.7 Implement the chat route, error handler, and server mount
    - Create `server/src/routes/chat.ts` (`createChatHandler(deps)` plus router) and `server/src/services/chatErrors.ts`
    - Check in order: field validation (400 naming the field), prompt size (413), `GEMINI_API_KEY` trimmed empty (503 with identical message for absent, empty, and whitespace), then the pipeline
    - Respond with `{ success: true, documentId, reply, changeSet }`
    - In `server/src/index.ts`, add one `app.use("/api/ai/chat", express.json({ limit }), chatRouter, chatErrorHandler)` before `express.json()`; map `entity.too.large` to 413
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.8, 5.13, 5.16, 6.1, 6.7, 7.3_

  - [x]* 3.8 Write pipeline property and unit tests
    - **Property 8: Assigned ids are unique and consistent**
    - **Property 11: Output validation retries the provider exactly once**
    - **Property 13: Node positions are excluded** (server half: position operations are discarded)
    - **Validates: Requirements 3.18, 5.6, 5.7, 5.9, 5.10, 7.2, 9.16**
    - Add a unit test where the mocked provider returns a conformance violation twice: exactly two calls, HTTP 502, no Change_Set
    - Create `src/__tests__/assistantPipeline.property.test.ts`
    - _Requirements: 9.16_

  - [x]* 3.9 Write route tests
    - **Property 12: Invalid requests never reach the provider**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.8, 7.3**
    - Add unit tests: 413 for body too large; identical 503 for absent, empty, and whitespace keys with the server still serving other routes; no `fs` or `writeJsonAtomic` call; logs contain no key or Document content
    - Check `/api/ai/generate` and `/api/ai/edit` and their existing tests pass unmodified
    - Call handlers with fake req/res objects; create `src/__tests__/chatRoute.test.ts`
    - _Requirements: 5.5, 5.8, 5.13, 5.16, 5.17, 6.7_

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Frontend Document_Store: Undo_Log, apply, undo, stale and conflict handling
  - [x] 5.1 Add `undoLog`, `applyAssistantChangeSet`, and `undoAssistantChange` to the Document_Store
    - Edit `src/store/documentStore.ts` only; keep existing actions unchanged
    - Apply: return `busy` while loading, `document-changed` when the id differs, run `runLifecycleHooks()` (`pending-edits` on failure), return `{ ok: true, record: null }` for zero operations, call `applyChangeSet`, then `set` synchronously with the log capped at 20 (oldest dropped), then `persistDocument`
    - On save failure keep the Document in memory and the log, and return `saveError`
    - Undo: choose the record by id or the latest `applied` one, return `nothing-to-undo` without state change or throw, run lifecycle hooks, call `undoChangeSet`, mark the record `undone`, persist through the existing save path
    - Clear `undoLog` in `openDocument`, `createDocument`, and `generateAIDocument`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.8, 4.14, 4.15, 4.16, 4.17, 4.19, 4.20, 4.21, 4.24, 4.25, 4.27, 4.29, 4.30_

  - [x] 5.2 Write store property and unit tests
    - **Property 3: Rejected Change_Sets change nothing** (store level: Undo_Log unchanged)
    - **Property 5: Undo_Log is capped and orders newest last**
    - **Validates: Requirements 4.3, 4.14, 4.15, 4.17, 4.25, 4.29, 9.7, 9.8**
    - Add a unit test that undo on an empty log called twice leaves the Document and log (length 0) unchanged and never throws
    - Mock `services/api` as in `saveQueue.test.ts`; create `src/__tests__/changeSetStore.property.test.ts`
    - _Requirements: 9.8_

  - [x] 5.3 Write store lifecycle, stale, and save-failure tests
    - A lifecycle hook commits a draft that changes a Block the Change_Set updates: apply is rejected as stale, the Document is deeply equal, the log is unchanged, and the error names the item
    - Opening or creating a Document clears the log
    - A failing save keeps the Document in memory and the log and returns `saveError`; undo and save retry remain available
    - Create `src/__tests__/changeSetStore.test.ts`
    - _Requirements: 4.16, 4.17, 4.24, 4.27, 9.18_

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Chat store and Chat UI
  - [x] 7.1 Add `sendChatMessage` to the API client
    - Edit `src/services/api.ts`: add `ChatApiError` and `sendChatMessage(req, { signal })` posting to `/api/ai/chat` with only `Content-Type`, and validate the response with `AssistantResponseSchema`
    - Leave existing exports unchanged so `src/__tests__/mocks/api.ts` keeps working
    - Do not mention `GEMINI_API_KEY` anywhere in `src`
    - _Requirements: 5.1, 6.1, 6.2, 6.4_

  - [x] 7.2 Create the selection store
    - Create `src/store/selectionStore.ts` with `selectedBlockIds`, `setSelection`, and `clearSelection`, starting empty
    - _Requirements: 2.7, 2.8_

  - [x] 7.3 Implement the headless chat store
    - Create `src/store/chatStore.ts` with `createChatStore(deps)` and `useChatStore`, holding `messages`, `expanded`, `draft`, `pending`, `activeView`
    - Implement `send` (validate with `validateMessageText`, keep the draft on failure), request building (Document with `views: {}`, up to 20 most recent user and assistant messages excluding errors, Active_View, `selectedContext` only if the selection is non-empty at send time), a single `settle(requestId, outcome)` where the first outcome wins and later events are ignored, a 60 s timeout, `retry` without a duplicate user message, `newConversation`, `setExpanded`, `setDraft`, `setActiveView`, and `undo`
    - Map apply results to messages: change summary with undo control, `missing-id`, `invalid-relationship`, `stale` with retry, `document-changed`, `saveError`, and a conflict prompt
    - Keep messages, draft, and expanded state in the store so they survive view switches and collapse
    - _Requirements: 1.4, 1.7, 1.9, 1.10, 1.11, 1.12, 1.15, 2.5, 2.7, 2.8, 2.9, 2.12, 4.4, 4.5, 4.9, 4.12, 4.14, 4.15, 4.17, 4.19, 4.27, 4.29, 7.1, 7.4_

  - [x] 7.4 Build the chat components
    - Create `src/components/chat/chatInput.ts` (`handleInputKeyDown` returning `send`, `newline`, or `none`; ignore IME composition), `InputBar.tsx`, `ChatPanel.tsx`, and `ConflictPrompt.tsx`
    - Use roles and accessible names: `role="log"` for the conversation, `role="status"` for the loading indicator, labelled textarea, `aria-expanded` and `aria-controls` on the toggle
    - Render message text as React text nodes or through `renderInline`; never use `dangerouslySetInnerHTML`
    - Show the loading indicator, disable sending while pending, show retry on error messages, per-message and last-change undo controls, new-conversation control, and the conflict choices "Undo non-conflicting changes only" and "Cancel" with per-item overwrite confirmation
    - Auto-scroll to the newest message; handle the Ctrl/Cmd+Z shortcut per design decision D10
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12, 1.14, 4.4, 4.5, 4.9, 4.19, 4.29, 6.4, 6.6_

  - [x] 7.5 Add styles, `ChatDock`, and shell wiring
    - Create `src/components/chat/chat.css` using only existing `omni.css` custom properties, with panel animation of 200 ms or less
    - Create `ChatDock.tsx` (`role="region"`, `aria-label="AI assistant"`)
    - Edit `src/components/shell/AppShell.tsx` to wrap `main` and the dock in a flex column container so the Input_Bar does not overlap content in any view, pass the mode to the dock, and keep the dock mounted across view switches
    - Do not remove REPL code here; that happens in task 9
    - _Requirements: 1.1, 1.13, 1.15, 4.28, 8.5, 8.9_

  - [x] 7.6 Write request-building property tests
    - **Property 13: Node positions are excluded** (client half: request Document has empty `views`)
    - **Property 14: Requests carry exactly the current context**
    - **Validates: Requirements 2.7, 2.8, 2.9, 7.1, 9.20**
    - Add a unit test for the selection sequence: send with a selection, then without; the second request has no `selectedContext` and a Change_Set outside the earlier selection is accepted
    - Create `src/__tests__/chatRequest.property.test.ts`
    - _Requirements: 2.8, 9.20_

  - [ ]* 7.7 Write lifecycle tests
    - **Property 16: The first terminal event of a request wins**
    - **Validates: Requirements 1.10, 1.11, 1.12, 9.19**
    - Add the two timing scenarios with fake timers: failure then timeout, and timeout then late response; only the first error shows and neither the Conversation nor the Document changes afterwards
    - Create `src/__tests__/chatLifecycle.property.test.ts`
    - _Requirements: 1.11, 9.19_

  - [x]* 7.8 Write headless Chat_UI tests
    - Enter submits; Shift+Enter yields `newline` and does not submit; loading indicator shown and send disabled while pending; error message and retry control after failure; retry resends the last user message without a duplicate; new conversation clears messages
    - Expand, collapse, and view switch keep messages and unsent text
    - Static markup (via `renderToStaticMarkup`) has the expected roles and accessible names
    - Create `src/__tests__/chatUi.test.ts`
    - _Requirements: 1.4, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12, 1.14, 1.15, 9.11_

  - [ ]* 7.9 Write property test for inert reply rendering
    - **Property 17: Reply text is rendered inertly**
    - **Validates: Requirements 6.6**
    - Create `src/__tests__/chatRender.property.test.ts`

- [x] 8. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. REPL cleanup
  - [x] 9.1 Add `viewMode.ts` and remove `repl` from the shell and `App.tsx`
    - Create `src/components/shell/viewMode.ts` with `APP_MODES`, `AppMode`, and `parseAppMode` (any value other than the four modes, including `repl`, returns `text`)
    - Edit `AppShell.tsx` to re-export `AppMode` and remove `repl` from `MODE_LABELS`
    - Edit `App.tsx` to remove the `ReplView` import and `repl` case, and to use `parseAppMode` for any externally supplied view value, keeping the default mode `mindmap`
    - Keep the `prepareViewSwitch` guard behavior unchanged
    - _Requirements: 8.1, 8.2, 8.9, 8.10_

  - [x] 9.2 Move `resolveId` to `blockUtils.ts`
    - Add a generic `resolveId` (message text free of REPL wording) to `src/components/shared/blockUtils.ts`
    - Change the import in `src/__tests__/idResolution.test.ts` and keep every assertion
    - _Requirements: 8.2, 8.11_

  - [x] 9.3 Delete REPL files, styles, and documentation references
    - Delete `src/components/repl/ReplView.tsx`, `replParser.ts`, `replUtils.ts`, and `src/__tests__/replParser.test.ts`
    - Remove REPL selectors from `src/omni.css` and the REPL column in `docs/person-2-text-editor.md`
    - Confirm no import of the deleted files remains
    - _Requirements: 8.2, 8.3, 8.11_

  - [x]* 9.4 Write REPL-removal and view switcher tests
    - **Property 18: Unknown view values fall back to Text**
    - **Validates: Requirements 8.10, 9.17**
    - Add a unit test that `APP_MODES` and `MODE_LABELS` keys are exactly Text, Grid, Mind Map, Flowchart
    - Add a unit test that a case-insensitive whole-word search for `repl|ReplView|replParser|replUtils` over `src`, `docs`, and `README.md` returns no match, and that `idResolution.test.ts` still passes
    - Create `src/__tests__/viewMode.property.test.ts`
    - _Requirements: 8.1, 8.2, 8.11, 8.13, 9.17_

- [x] 10. End-to-end checks, smoke check, and secret-leak checks
  - [x]* 10.1 Write the cross-view synchronization test
    - Apply a Change_Set through the store, then run the pure derivations used by Text, Grid (`gridModel`), Mind Map, and Flowchart over the same Document and check each reflects every added or modified Block
    - Create `src/__tests__/viewSync.test.ts`
    - _Requirements: 4.10, 9.9_

  - [x]* 10.2 Write conversion and distinctness tests
    - **Property 10: Conversion preserves information**
    - **Validates: Requirements 3.5, 3.6, 3.19, 3.20, 9.15**
    - Add the 12-ordered-pair conversion test: each result passes the target View's validator and every source Block's text appears in a target Block or the reply
    - Add the pairwise-distinctness test: one request fixture through all four Views gives Block and Relationship type sets that differ pairwise and no two identical text renderings
    - Create `src/__tests__/conversionDistinctness.test.ts`
    - _Requirements: 3.5, 3.6, 3.12, 3.13, 3.19, 3.20, 9.14, 9.15_

  - [x] 10.3 Add the opt-in live smoke check
    - Create `server/scripts/smokeGemini.ts` that exits 0 with a skip message when `GEMINI_API_KEY` is absent, otherwise sends one small JSON-mode request to the configured model and prints pass or fail, reporting model-not-found distinctly
    - Add the `smoke:gemini` script entry to `server/package.json` `scripts` only
    - Keep it outside the vitest `include`
    - _Requirements: 5.24, 5.25, 9.3_

  - [x] 10.4 Add the secret-leak checks
    - Add a source-scan test asserting `GEMINI_API_KEY` does not appear in `src` and that `.gitignore` lists `server/.env`
    - Add a script `scripts/checkBundleSecrets.mjs` (and an `npm run check:bundle` entry) that searches `dist` for the string `GEMINI_API_KEY` and for the key value read from `server/.env` when present, exiting non-zero on any match
    - Create `src/__tests__/secretScan.test.ts`
    - _Requirements: 6.2, 6.3, 6.5_

- [x] 12. Block selection in the four Views
  - [x] 12.1 Add the shared selection gesture helper and selected styling
    - Create `src/components/shared/selectionModel.ts` with pure functions: `applySelectionGesture(current, id, orderedIds, { shift, ctrlOrMeta })` (plain click selects only `id`; Ctrl/Cmd-click toggles `id`; Shift-click selects the range from the last anchor to `id` in `orderedIds`), `pruneSelection(selected, existingIds)`, and `isSelected(selected, id)`
    - Create `src/components/shared/selection.css` with a `.is-block-selected` rule (outline plus background tint) using only existing `omni.css` custom properties; each view imports it (no edit to `omni.css`, which task 9.3 also edits)
    - Before writing code, inspect `TextView.tsx`, `GridView.tsx`, `MindMapView.tsx`, and `FlowchartView.tsx` and record which element ids map to block ids in each (all four use the Block id)
    - _Requirements: 2.7_

  - [x] 12.2 Keep the selection consistent with the Document
    - Edit `src/store/selectionStore.ts` only: normalize `setSelection` (drop duplicates, keep order), and subscribe once to the existing `documentStore` so the selection is cleared when `document.id` changes (open, create, generate) and pruned with `pruneSelection` when selected Blocks are deleted
    - The store is global and keyed by Block id, so the selection survives a view switch unchanged; no view clears it on unmount
    - Do not edit `documentStore.ts`
    - _Requirements: 1.15, 2.7, 2.8_

  - [x] 12.3 Wire the Text view to the selection store
    - Edit `src/components/text/TextView.tsx` and `TextBlock.tsx` (and `text.css` only if needed): click, Shift-click, and Ctrl/Cmd-click on a block's non-editing gutter or container call `setSelection` through `applySelectionGesture`; add `.is-block-selected` and `aria-selected` to selected blocks
    - Escape (when no draft is being edited) and a click on empty view space call `clearSelection`
    - Do not intercept clicks inside the block's textarea or inline-format toolbar; keep `useBlockDraft`, `draftCommit`, and the `usePendingEditGuards` registration unchanged
    - _Requirements: 2.7, 2.8, 4.16_

  - [x] 12.4 Wire the Grid view to the selection store
    - Edit `src/components/grid/GridView.tsx` (and `grid.css` for selected row styling): click, Shift-click, and Ctrl/Cmd-click on a row's type or gutter cell call `setSelection` with the row's Block id (a `table` Block is selected as one Block, not per cell); selected rows get `.is-block-selected`
    - Keep the existing cell `selection` state, arrow-key navigation, `onFocus` handling, and `TableEditor` cell clicks unchanged (the early return for `button, textarea, .grid-table` stays); Escape on a non-editing cell and a click outside the table call `clearSelection`
    - Keep `CellEditor` commit-on-blur and the pending-edit guards unchanged
    - _Requirements: 2.7, 2.8, 4.16_

  - [x] 12.5 Wire the Mind Map view to the selection store
    - Edit `src/components/mindmap/MindMapView.tsx`: click, Shift-click, and Ctrl/Cmd-click on a node call `setSelection` with the node's Block id; selected nodes get `.is-block-selected`; click on empty canvas and Escape call `clearSelection`
    - Do not select on a drag, pan, or zoom gesture (apply the selection on pointer-up only when the pointer moved less than the existing drag threshold); keep node dragging, connect mode, inline edit, and the pending-edit guards unchanged
    - _Requirements: 2.7, 2.8, 4.16_

  - [x] 12.6 Wire the Flowchart view to the selection store
    - Edit `src/components/flowchart/FlowchartView.tsx`: click, Shift-click, and Ctrl/Cmd-click on a node call `setSelection` with the node's Block id; selected nodes get `.is-block-selected`; click on empty canvas and Escape call `clearSelection`
    - Keep edge selection (`selectedEdgeId`) separate: selecting an edge does not select a Block; the existing Escape handler that resets connect mode and edit state also clears the Block selection, and Delete/Backspace on an edge keeps its current behavior
    - Do not select on a drag, pan, or zoom gesture; keep node dragging, connect mode, inline edit, and the pending-edit guards unchanged
    - _Requirements: 2.7, 2.8, 4.16_

- [x] 13. Send Selected_Context with chat requests
  - [x] 13.1 Build the request from the selection snapshot
    - Edit `src/store/chatStore.ts`: at send time (and again on retry, never from the original send) read `selectionStore.selectedBlockIds`, drop ids that are not Blocks of the current Document, order by Document order, and set `selectedContext: { blockIds }` only when the result is non-empty; otherwise omit the field
    - The request carries Block ids only; the server reads the selected Blocks' content from the request Document, so no second copy of the content is sent (the design schema has no content field)
    - If more than 500 Blocks are selected, do not send and show an error message "Select at most 500 blocks"; keep the draft
    - Keep the selection snapshot used for the request with the pending request and pass it as `selectedBlockIds` to `applyAssistantChangeSet`
    - Keep the exact message text sent (`sentMessage`) with the pending request, and pass `{ selectedBlockIds, sentMessage, scopeExpansion: response.scopeExpansion }` to `applyAssistantChangeSet`; a retry sends the same message text with a new selection snapshot
    - Map the `out-of-scope` apply error (reasons `expansion-missing`, `targets-invalid`, `quote-invalid`, `quote-not-in-message`, `not-covered`) to an error message that names the offending ids and the unmet condition; its retry control only re-sends the request
    - There is no confirmation state: a returned Change_Set is applied immediately or rejected by the Document_Store
    - Never write to `selectionStore` from the chat store, and never cache a selection between sends
    - _Requirements: 2.7, 2.8, 2.9_

  - [x] 13.2 Show a selection chip with a clear control in the Input_Bar
    - Create `src/components/chat/SelectionChip.tsx` and render it from `InputBar.tsx`: text "N blocks selected" (singular for one), a clear button with accessible name "Clear selection" that calls `clearSelection`, hidden when the selection is empty, `role="status"` on the indicator
    - Add chip styles to `src/components/chat/chat.css` using existing custom properties
    - Export a pure `selectionChipModel(selectedIds, document)` returning `{ visible, label }` so the logic is testable headlessly
    - _Requirements: 1.14, 2.7, 2.8_

- [x] 14. Scope enforcement: selection only by default, verified scope expansion
  - [x] 14.1 Extend the shared schemas for scope handling
    - Edit `shared/assistant/changeSet.ts`: export `MIN_EXPANSION_QUOTE_LENGTH = 3` and `ScopeExpansionSchema = { targets: string[] (1 to 500, each non-empty), userRequestQuote: string }` with a refinement that the normalized quote length is at least `MIN_EXPANSION_QUOTE_LENGTH`; export the `ScopeExpansion` type
    - Add optional `scopeExpansion: ScopeExpansionSchema` to `ModelResponseSchema` and to `AssistantResponseSchema` (in the response it is present only when the server accepted it and it was needed)
    - Add a refinement on `ChatRequestSchema` that every `selectedContext.blockIds` entry is unique and is a Block id of `document` (failure names `selectedContext`)
    - `ChangeSetSchema` stays unchanged, so an expansion is never part of a Change_Set, an Undo_Record, or a replay
    - _Requirements: 2.7, 2.8, 5.2_

  - [x] 14.2 Implement `validateSelectedScope`, `normalizeForQuote`, `checkExpansionQuote`, and `evaluateScope`
    - Create `shared/assistant/scope.ts` and export it from `shared/assistant/index.ts`
    - `validateSelectedScope(changeSet, document, resultingDocument, selectedIds, view): { ok: true } | { ok: false; violations: { opIndex: number; op: string; id?: string; rule: string }[] }`. Rules: `updateBlock`, `deleteBlock`, and `moveBlock` targets must be selected; `updateRelationship` and `deleteRelationship` need at least one selected endpoint; `addRelationship` needs at least one endpoint that is selected or added by the same Change_Set; `setTitle` is out of scope; every `addBlock` must be linked to a selected Block, either through an added relationship chain (Mind Map, Flowchart) or by being inserted directly before or after a selected or already-linked added Block in the resulting Document (Text, Grid)
    - A Change_Set with no operations, or an empty `selectedIds`, always passes; deleting a selected Block may cascade to relationships whose other end is unselected
    - `normalizeForQuote(text)` is `text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim()`
    - `checkExpansionQuote(quote, currentMessage, selectedBlocks)` checks in order: normalized length of at least 3 (`too-short`); at least one Unicode letter or digit (`no-letter-or-digit`); the normalized quote is a substring of the normalized CURRENT message only, never history or Block content (`not-in-message`); the quote is not equal to a selected Block id or text and not a substring of a selected Block's text (`selection-only`)
    - `evaluateScope({ changeSet, document, resultingDocument, selectedIds, view, message, expansion? })` returns `ScopeDecision`: ok with `expansionUsed: null` when `selectedIds` or the operations are empty (any expansion is ignored) or when `validateSelectedScope` has no violations; otherwise `expansion-missing` without an expansion, `targets-invalid` when targets are duplicated or not Block ids of `document`, `quote-not-in-message` or `quote-invalid` (with `quoteReason`) from `checkExpansionQuote`, and `not-covered` when violations remain for `selectedIds` plus `expansion.targets` (a `setTitle` can never be covered); ok with `expansionUsed: expansion` otherwise; failures carry the remaining violations
    - The module is pure and has no server or store dependency
    - _Requirements: 2.7, 2.8, 4.13_

  - [x] 14.3 Add scope instructions to the prompt builder
    - Edit `server/src/services/assistantPrompt.ts`: when `selectedContext` is present, list the selected Block ids with their content and state that only those Blocks may change (update, delete, and move may target only those ids; additions must connect to or sit next to a selected Block)
    - State that other Blocks may change only when the user's message explicitly asks for it, in which case the model returns `scopeExpansion` with `targets` (the extra Blocks, and for an addition the Block it sits next to) and a `userRequestQuote` copied word for word from the current message; say that a quote that is not in the current message, is under 3 characters, or is only the selected content is rejected, and that unrequested changes outside the selection are rejected
    - Add `scopeExpansion` to the output contract; omit all scope text when nothing is selected
    - _Requirements: 2.7, 2.8_

  - [x] 14.4 Enforce scope in the pipeline and route
    - Edit `server/src/services/assistantPipeline.ts`: after hydration, id remapping, simulation, and conformance, run `evaluateScope` with `message = request.message` and the model's `scopeExpansion` whenever `request.selectedContext` is non-empty (never skipped, never replaced by a model flag)
    - Any failed decision is a validation failure: the retry prompt names the violations and the reason, the provider is called exactly once more, and a second failure returns HTTP 502 with no Change_Set; log only `{ type, stage: "output-validation", ts }`
    - On success with `expansionUsed`, return the Change_Set with `scopeExpansion` and make no retry call; with no violations or no selection, omit `scopeExpansion` even if the model sent one
    - Edit `server/src/routes/chat.ts` to pass `scopeExpansion` through in the response body
    - _Requirements: 2.7, 5.6, 5.7_

  - [x] 14.5 Add the defensive scope check to the Document_Store
    - Edit `src/store/documentStore.ts`: `applyAssistantChangeSet(documentId, changeSet, options?: { selectedBlockIds?: string[]; sentMessage?: string; scopeExpansion?: ScopeExpansion })`
    - After the lifecycle hooks and before the stale check, when `selectedBlockIds` is non-empty, simulate the apply on a local copy and call `evaluateScope` with `message = sentMessage`; a missing `sentMessage` with an expansion counts as `quote-not-in-message`
    - On failure return `{ ok: false, error: { kind: "out-of-scope", reason, violations, message } }` with `reason` one of `expansion-missing`, `targets-invalid`, `quote-invalid`, `quote-not-in-message`, `not-covered`; the whole Change_Set is rejected atomically and the Document and Undo_Log stay unchanged
    - The stale check and the Undo_Record are unchanged and apply to every applied Change_Set, including one that used an expansion
    - Callers that pass no options (or an empty `selectedBlockIds`) behave exactly as before and skip the scope check
    - Use the selection snapshot taken at send time, never the live selection
    - _Requirements: 2.7, 4.14_

- [x] 15. Tests for selection, request building, scope, and end to end
  - [x] 15.1 Write selection model and store tests
    - Cover click, Shift range, and Ctrl/Cmd toggle in `applySelectionGesture`; `pruneSelection`; `setSelection` dedupe; clear on `document.id` change; prune on Block deletion; the selection is unchanged by a view switch (same Block ids, no view in the middle)
    - Create `src/__tests__/selectionStore.test.ts`
    - _Requirements: 1.15, 2.7, 2.8_

  - [x] 15.2 Write Text view selection tests
    - Inspect existing view tests in `src/__tests__` and use the same headless approach (`renderToStaticMarkup` with a preset store, plus calls to exported pure handlers)
    - Check selected Blocks render `.is-block-selected` and `aria-selected`, gestures call `setSelection` as expected, Escape clears, and editing handlers are not affected
    - Create `src/__tests__/selectionTextView.test.ts`
    - _Requirements: 2.7, 4.16_

  - [x] 15.3 Write Grid view selection tests
    - Same approach as 15.2; include that a `table` Block is selected as one Block and that cell navigation state is unchanged
    - Create `src/__tests__/selectionGridView.test.ts`
    - _Requirements: 2.7, 4.16_

  - [x] 15.4 Write Mind Map view selection tests
    - Same approach as 15.2; include that a drag past the threshold does not change the selection
    - Create `src/__tests__/selectionMindMapView.test.ts`
    - _Requirements: 2.7, 4.16_

  - [x] 15.5 Write Flowchart view selection tests
    - Same approach as 15.2; include that edge selection does not select a Block and that Delete on a selected edge still deletes only the edge
    - Create `src/__tests__/selectionFlowchartView.test.ts`
    - _Requirements: 2.7, 4.16_

  - [x] 15.6 Write request-building tests for Selected_Context
    - Selection included in document order; field omitted when empty; stale ids dropped; more than 500 not sent; a second send after `clearSelection` carries no `selectedContext`; a retry reads the selection at retry time, not the original one (Requirement 2.8)
    - Create `src/__tests__/chatSelection.test.ts`
    - _Requirements: 2.7, 2.8, 2.9_

  - [x] 15.7 Write selection chip tests
    - `selectionChipModel` hidden for empty, singular and plural labels; static markup has role `status` and a button named "Clear selection"
    - Create `src/__tests__/selectionChip.test.ts`
    - _Requirements: 2.7, 2.8_

  - [x] 15.8 Write prompt-content tests for scope
    - With a selection the prompt lists the selected ids and content, the update/delete/move restriction, and the `scopeExpansion` rule with the verbatim-quote requirement; without a selection no scope text appears
    - Create `src/__tests__/assistantPromptScope.test.ts`
    - _Requirements: 2.7, 2.8_

  - [x] 15.9 Write property test for scope
    - **Property 19: Applied Change_Sets touch only the selection plus validly expanded Blocks**
    - **Validates: Requirements 2.7**
    - For arbitrary Documents, non-empty selections, and model outputs with and without `scopeExpansion` run through `runAssistant` with a mocked provider, whenever a Change_Set is returned or applied: every `updateBlock`, `deleteBlock`, and `moveBlock` target is in the selection or in `scopeExpansion.targets`, every `updateRelationship` and `deleteRelationship` has an endpoint in that union, no `setTitle` is present, every added Block is linked to a Block in that union, and `scopeExpansion` is present only when its quote passes `checkExpansionQuote` against the current message; every Block outside the union and not adjacent to an addition is deeply equal to its prior value
    - A Change_Set that fails these conditions is rejected with `out-of-scope` (store) or as a validation failure with retry once, then HTTP 502 (pipeline), and is never applied
    - Rejection of unrequested changes is Property 20 (task 16.3); the no-selection no-op is Property 21 (task 16.4)
    - Create `src/__tests__/selectedScope.property.test.ts` with at least 100 runs and the comment `// Feature: omni-ai-assistant, Property 19: ...`

  - [x] 15.10 Write rejection and acceptance tests for scope
    - Pipeline: out-of-selection update, delete, and move without `scopeExpansion` each fail, trigger exactly one retry, and give HTTP 502 with no Change_Set when the second output is also invalid; a valid second output is accepted; `setTitle` with a selection fails even with an expansion
    - Pipeline: an expansion whose quote is absent from the current message (but present in history or in a Block), is too short, is only the selection text, or whose target is unknown fails the same way (retry once, then 502)
    - Pipeline: a valid expansion returns HTTP 200 with `scopeExpansion` and exactly one provider call; an expansion with no violations, or with no selection, returns no `scopeExpansion` field
    - Store: `applyAssistantChangeSet` is rejected with each of `expansion-missing`, `targets-invalid`, `quote-invalid`, `quote-not-in-message`, and `not-covered`, and the Document and Undo_Log are unchanged each time; it is accepted with a valid expansion and the sent message; a quote taken from a different message is rejected; the stale check still runs on an expansion apply; a selection changed in `selectionStore` after send does not affect the re-check; a Change_Set that passes the server check but not the client check against a differing `sentMessage` is rejected atomically; an in-selection Change_Set is applied with no expansion
    - Create `src/__tests__/selectedScopeRejection.test.ts` (mock `services/api` as in `saveQueue.test.ts`)
    - _Requirements: 2.7, 4.14, 5.7_

  - [x] 15.11 Write the mocked-provider end-to-end tests
    - Select Blocks through `selectionStore`, send through `chatStore`, call the chat handler with fake req/res and a mocked provider, apply through the Document_Store, and check the result for four cases: no selection (any Block may change, no `selectedContext`, no rejection); selection only (unselected Blocks deeply equal); valid expansion (the message explicitly asks for another Block, the provider returns a valid `scopeExpansion`, the change is applied with no prompt and can be undone); unrequested out-of-scope (first output retried, a second invalid output gives 502 and the Document is unchanged)
    - Create `src/__tests__/selectedContextE2E.test.ts`
    - _Requirements: 2.7, 2.8, 4.3, 5.7_

- [x] 16. Scope expansion
  - [x] 16.1 Show a plain-text expansion notice in the assistant message
    - Edit `src/store/chatStore.ts`: when a winning response carries `scopeExpansion` and the apply succeeds, add to the assistant message a plain-text notice that Blocks outside the selection were changed because of the quoted phrase (the `userRequestQuote`), next to the existing change summary and Undo control
    - The notice is plain text (rendered as React text nodes, no HTML); no new state, no buttons, no prompt; the Change_Set is applied immediately through the normal path
    - Responses without `scopeExpansion` produce no notice
    - _Requirements: 2.7, 4.1, 6.6_

  - [x] 16.3 Write property tests for rejection and the quote check
    - **Property 20: An operation outside the selection without a valid scopeExpansion is always rejected**
    - **Property 22: The expansion quote check is deterministic and message-bound**
    - **Validates: Requirements 2.7, 4.3, 4.14, 4.17, 5.7**
    - Property 20: for arbitrary Documents, non-empty selections, and Change_Sets with at least one out-of-selection operation, with an expansion that is absent, has an unknown or duplicate target, a quote under 3 normalized characters, no letter or digit, absent from the current message (including a quote from history, a Block, or a different message), only the selection, or does not cover every out-of-selection operation: `applyAssistantChangeSet` returns `out-of-scope` and leaves the Document and Undo_Log deeply equal, and the pipeline returns no Change_Set (one retry, then 502); a valid covering expansion is accepted and adds exactly one Undo_Record that restores the prior Document on undo; a stale Change_Set is still rejected
    - Property 22: `checkExpansionQuote` returns ok if and only if the normalized quote has at least 3 characters and a letter or digit, is a substring of the normalized current message, and is neither a selected Block id or text nor a substring of a selected Block text; changing only the case or whitespace of a valid quote or of the message never changes the result
    - Create `src/__tests__/scopeExpansion.property.test.ts` with at least 100 runs and the comments `// Feature: omni-ai-assistant, Property 20: ...` and `// Feature: omni-ai-assistant, Property 22: ...`

  - [x] 16.4 Write property test and sequence test for a missing Selected_Context
    - **Property 21: With no Selected_Context the scope check is a no-op**
    - **Validates: Requirements 2.8, 9.20**
    - For arbitrary Documents and Change_Sets: `validateSelectedScope` and `evaluateScope` with an empty selection return ok; a supplied `scopeExpansion` is ignored when there is no selection, not returned by the pipeline, and no restriction applies; a request carries no `selectedContext` after `clearSelection`; `applyAssistantChangeSet` without `selectedBlockIds` applies exactly as without scope handling
    - Add the Requirement 9.20 sequence test: send with a selection, clear it, send again; the second request has no `selectedContext` and a Change_Set affecting Blocks outside the earlier selection is applied with no rejection
    - Create `src/__tests__/noSelectionScope.property.test.ts` with at least 100 runs and the comment `// Feature: omni-ai-assistant, Property 21: ...`
    - _Requirements: 2.8, 9.20_

  - [x] 16.6 Write the scope-expansion flow and quote-helper tests
    - Flow with the mocked provider: select Blocks, ask explicitly for another Block, receive `scopeExpansion`; the change applies once with no prompt, no pending state, the assistant message shows the notice and an Undo control, and undo restores the prior Document; a Block edited by hand after the apply is reported as a Conflict by undo and the edit survives
    - An expansion whose quote is not in the sent message is rejected by the store and the Document is unchanged; a stale change at apply time (a Block edited between send and apply) is rejected for an expansion apply and for an ordinary apply, and the Document and Undo_Log are unchanged
    - `normalizeForQuote` and `checkExpansionQuote` examples: case and whitespace differences accepted, a 2-character quote, a punctuation-only quote, and a selection-only quote rejected
    - Source scan: no identifier, state, component, or response field of the removed confirmation flow (the list in `design.md`, scope rule 7) remains in `src`, `shared`, or `server/src` (excluding this test file); `AssistantResponseSchema` has no `outOfScope` field; the `ChangeSetSchema` keys match a snapshot
    - Create `src/__tests__/scopeExpansionFlow.test.ts` (mock `services/api` as in `saveQueue.test.ts`)
    - _Requirements: 2.7, 4.3, 4.14, 4.16, 4.17_

- [x] 17. Builds, lint, and full test run
  - [x] 17.1 Run builds, lint, and the full test suite
    - Run `npm run build`, `npm run lint`, `npm run build --prefix server`, `npm test` (`vitest run`), then `npm run check:bundle`, after all of tasks 1 to 16 are complete
    - Fix any TypeScript, ESLint, or test failure caused by this feature
    - Confirm existing tests pass unmodified apart from the deleted REPL-only test and the moved import, that `/api/ai/generate` and `/api/ai/edit` are unchanged, and that an older stored document still loads
    - Run the live smoke check only if `GEMINI_API_KEY` is set, and record whether it ran
    - _Requirements: 5.16, 8.3, 8.5, 8.6, 8.12, 9.1, 9.2, 9.3_

- [x] 18. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 19. Final report
  - [x] 19.1 Write the final report
    - Create `.kiro/specs/omni-ai-assistant/final-report.md` listing implemented features, changed files, build results (frontend and backend pass or fail), test results (passed, failed, skipped counts), required environment variables (`GEMINI_API_KEY`, `GEMINI_MODEL`, `ASSISTANT_MAX_BODY_BYTES`, `ASSISTANT_MAX_PROMPT_CHARS`, each with purpose), remaining issues (including any model-not-found result and the known limitation that the quote guard cannot prove intent), and numbered manual test steps with the expected result for each
    - Include selection steps in the manual test list: (a) select one and several Blocks in each of Text, Grid, Mind Map, and Flowchart (click, Shift-click, Ctrl/Cmd-click) and see the selected styling; (b) switch Views and check the same Blocks stay selected; (c) press Escape or click empty space to clear; (d) open another Document and check the selection is cleared; (e) send a message with a selection and check the chip and that only selected Blocks change
    - Include scope-expansion steps: (f) with a selection, ask for a change that clearly names another Block, and check that it is applied with no prompt, the assistant message names the quoted phrase, and Undo restores the Document; (g) with a selection, ask a vague request such as "improve it" and check that no Block outside the selection changes; (h) repeat step (f) after editing an affected Block by hand and check that a stale-change message appears and the manual edit is kept; (i) clear the selection, send again, and check that any Block can change and no chip is shown
    - _Requirements: 2.7, 2.8, 5.25, 9.21_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; their parent tasks and all core implementation tasks are required.
- Each task references specific requirements for traceability.
- Property tests validate universal correctness properties; unit tests validate specific examples and edge cases.
- Tasks 12 to 16 wire the views to `selectionStore`, send Selected_Context, enforce scope, and add scope expansion. The build, lint, and full test run (17.1), the final checkpoint (18), and the final report (19.1) come after them.
- Numbering gaps are intentional so that references stay stable: task 11 is retired (its checkpoint moved to task 18); task 14.6 and tasks 16.2 and 16.5 were removed with the confirmation flow, and 16.1, 16.3, 16.4, and 16.6 keep their numbers.
- Scope design (D11, D12): with no selection nothing is restricted. With a selection only the selected Blocks may change by default. When the message explicitly asks for other Blocks, the model returns `scopeExpansion { targets, userRequestQuote }`, and `evaluateScope` accepts it only if the quote is a verbatim, non-trivial substring of the current message and is not just the selection; the change is then applied with no confirmation. Unrequested out-of-selection changes are rejected on the server (retry once, then HTTP 502) and in the Document_Store (atomically). Server and store validation are both kept. Stale-change protection and Undo apply to every applied change, including an expanded one. There is no confirmation state, UI, or test. Properties 19 to 22 in `design.md` cover this.
- Tests for block selection (12, 15.1-15.5), Selected_Context transmission (7.6, 15.6, 15.7), scope enforcement (15.8-15.11, 16.3, 16.6), missing Selected_Context (16.4), undo (1.9-1.11, 1.13, 5.2), stale-change protection (1.9, 5.3, 15.10, 16.6), and the scope-rule tests are required, not optional. Only unrelated tests carry the `*` marker.
- The final checkpoint (18) runs after all implementation tasks and the verification run (17.1). The final report (19.1) follows it because the report records the verified results.
- The live smoke check is manual and never part of the default test run.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.4", "3.1", "9.2"] },
    { "id": 1, "tasks": ["1.3", "1.5", "1.7", "3.2", "7.1", "7.2", "12.1", "14.1"] },
    { "id": 2, "tasks": ["1.6", "1.8", "3.3", "3.4", "12.2", "14.2"] },
    { "id": 3, "tasks": ["1.9", "1.11", "1.12", "1.13", "3.5", "3.6", "5.1", "10.3", "12.3", "12.4", "12.5", "12.6", "14.3", "15.1"] },
    { "id": 4, "tasks": ["1.10", "3.7", "3.8", "5.2", "5.3", "7.3", "10.1", "10.2", "14.5", "15.2", "15.3", "15.4", "15.5", "15.8"] },
    { "id": 5, "tasks": ["3.9", "7.4", "7.6", "7.7", "13.1", "14.4"] },
    { "id": 6, "tasks": ["7.5", "7.8", "7.9", "15.6", "15.9", "15.10", "15.11", "16.1", "16.4"] },
    { "id": 7, "tasks": ["9.1", "13.2", "16.3", "16.6"] },
    { "id": 8, "tasks": ["9.3", "15.7"] },
    { "id": 9, "tasks": ["9.4", "10.4"] },
    { "id": 10, "tasks": ["17.1"] },
    { "id": 11, "tasks": ["19.1"] }
  ]
}
```
