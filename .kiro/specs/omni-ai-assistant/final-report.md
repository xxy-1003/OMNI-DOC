# Omni AI Assistant: Final Report

## 1. Summary

The Omni AI Assistant adds a chat dock to all four views (Text, Grid, Mind Map, Flowchart). A message goes to `POST /api/ai/chat`. The server asks Gemini for a Change_Set (a list of operations), validates it, and returns it with a reply. The frontend applies the Change_Set through the Document_Store and records an Undo_Record, so each AI change can be undone. Selected Blocks limit the scope of a request. An explicit request for more Blocks is accepted only when the model returns a `scopeExpansion` that quotes the user's message. The REPL view is removed. `requirements.md` and `design.md` are unchanged.

## 2. Verified results

| Check | Result |
| --- | --- |
| `npm run lint` | 0 errors |
| Frontend build (`tsc -b && vite build`) | pass |
| Server build (`tsc`) | pass |
| `npm test` | 41 files, 508 tests passed, 0 failed, 0 skipped |
| `npm run check:bundle` | pass |
| Live smoke check (`npm run smoke:gemini` in `server`), run once, opt-in, key read from `server/.env` | pass, model `gemini-3.5-flash-lite` |

Existing endpoints:
- `/api/ai/generate` and `/api/ai/edit` are unchanged. `server/src/routes/ai.ts` has an empty diff.
- `server/src/services/ai.ts` changed only by adding `export` to `MODEL`.
- `server/src/index.ts` changed only by mounting the chat route (with its own JSON limit and error handler) before the global `express.json()`.

## 3. Files

Source of truth: `git status` and `git diff --stat`. Paths are relative to the repository root.

### 3.1 Created

Shared (`shared/assistant/`):
- `changeSet.ts`, `conformance.ts`, `coverage.ts`, `index.ts`, `messageRules.ts`, `scope.ts`

Server:
- `server/src/routes/chat.ts`
- `server/src/services/aiProvider.ts`
- `server/src/services/assistantPipeline.ts`
- `server/src/services/assistantPrompt.ts`
- `server/src/services/chatErrors.ts`
- `server/scripts/smokeGemini.ts`

Scripts:
- `scripts/checkBundleSecrets.mjs`

Frontend core and stores:
- `src/core/document/changeSet.ts`
- `src/store/chatStore.ts`
- `src/store/selectionStore.ts`

Chat components (`src/components/chat/`):
- `ChatDock.tsx`, `ChatPanel.tsx`, `ConflictPrompt.tsx`, `InputBar.tsx`, `SelectionChip.tsx`
- `chat.css`, `chatInput.ts`, `selectionChipModel.ts`, `summarizeChange.ts`

Selection and shell:
- `src/components/shared/selectionModel.ts`, `src/components/shared/selection.css`
- `src/components/text/selectionHandlers.ts`
- `src/components/grid/selectionHandlers.ts`
- `src/components/mindmap/selectionHandlers.ts`
- `src/components/flowchart/selectionHandlers.ts`
- `src/components/shell/viewMode.ts`

Tests (`src/__tests__/`):
- `aiProvider.test.ts`, `assistantPipeline.property.test.ts`, `assistantPromptScope.test.ts`
- `changeSetApply.property.test.ts`, `changeSetStore.property.test.ts`, `changeSetStore.test.ts`
- `changeSetUndo.test.ts`, `changeSetUndoConflicts.property.test.ts`
- `chatRequest.property.test.ts`, `chatRoute.test.ts`, `chatSelection.test.ts`, `chatUi.test.ts`
- `conversionDistinctness.test.ts`, `modeConformance.property.test.ts`
- `noSelectionScope.property.test.ts`, `scopeExpansion.property.test.ts`, `scopeExpansionFlow.test.ts`
- `secretScan.test.ts`, `selectedContextE2E.test.ts`, `selectedScope.property.test.ts`, `selectedScopeRejection.test.ts`
- `selectionChip.test.ts`, `selectionFlowchartView.test.ts`, `selectionGridView.test.ts`
- `selectionMindMapView.test.ts`, `selectionStore.test.ts`, `selectionTextView.test.ts`
- `viewMode.property.test.ts`, `viewSync.test.ts`
- `helpers/assistantArb.ts`

Spec folder (untracked): `.kiro/specs/omni-ai-assistant/` (`.config.kiro`, `requirements.md`, `design.md`, `tasks.md`, `tasks.meta.json`, `final-report.md`).

### 3.2 Modified

- `package.json`, `package-lock.json` (`fast-check` as devDependency; `check:bundle` script)
- `server/package.json` (`smoke:gemini` script), `server/tsconfig.json` (`@shared/*` path)
- `server/src/index.ts` (chat route mount), `server/src/services/ai.ts` (`export` on `MODEL`)
- `src/App.tsx` (REPL case removed, `parseAppMode`)
- `src/components/shell/AppShell.tsx` (dock wiring, REPL label removed)
- `src/components/shared/blockUtils.ts` (`resolveId` moved here)
- `src/components/text/TextView.tsx`, `src/components/text/TextBlock.tsx` (selection)
- `src/components/grid/GridView.tsx`, `src/components/grid/grid.css` (selection)
- `src/components/mindmap/MindMapView.tsx` (selection)
- `src/components/flowchart/FlowchartView.tsx` (selection)
- `src/core/document/index.ts` (export of `changeSet`), `src/core/document/operations.ts` (optional `id` on `addRelationship`)
- `src/services/api.ts` (`ChatApiError`, `sendChatMessage`)
- `src/store/documentStore.ts` (`undoLog`, `applyAssistantChangeSet`, `undoAssistantChange`)
- `src/omni.css` (REPL selectors removed)
- `docs/person-2-text-editor.md` (REPL column removed)
- `src/__tests__/idResolution.test.ts` (import of `resolveId`)
- `src/__tests__/documentLifecycle.test.ts` (small addition)

### 3.3 Deleted

- `src/components/repl/ReplView.tsx`, `replParser.ts`, `replUtils.ts`
- `src/__tests__/replParser.test.ts`

## 4. Configuration

Environment variables (set in `server/.env` or the server environment; never in `src` or `dist`):

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | yes | Authenticates the server's Gemini calls. If absent, empty, or whitespace, `/api/ai/chat` returns 503. |
| `GEMINI_MODEL` | no | Overrides the chat model. Default is the exported `MODEL` constant. Chat only. |
| `ASSISTANT_MAX_PROMPT_CHARS` | no | Limit on prompt size (413 when exceeded). |
| `ASSISTANT_MAX_BODY_BYTES` | no | Limit on request body size (413 when exceeded). |

No secret value appears in this report.

## 5. Not implemented (optional tasks)

- 1.3 schema and message-rule property tests
- 3.5 prompt tests
- 7.7 chat lifecycle tests (Property 16)
- 7.9 inert reply rendering test (Property 17)

## 6. Remaining items and limitations

1. No existing tests cover the `/api/ai/generate` and `/api/ai/edit` routes. They are unchanged, but unchanged behavior is shown only by the empty diff of `routes/ai.ts`.
2. Route tests call the handler with fake `req`/`res` objects. They do not go through the real Express app.
3. The chat UI, the selection gestures, and real-model behaviour (mode-aware output quality, `scopeExpansion` quotes) were not exercised in a browser. They need the manual verification below.
4. The `scopeExpansion` check is a substring match of the quote against the user's message. It cannot prove the user's intent. Undo is the safety net.
5. The optional `GEMINI_MODEL` override is a decision the user has not confirmed.
6. The `__dirname` warning from `vite.config.ts` existed before this work.

## 7. Manual verification steps

Setup: set `GEMINI_API_KEY` in `server/.env`. Start the server and the frontend (`npm run dev` in the root and the server's dev script). Open a document with a few Blocks.

1. **Send by button.** Type "Add a short summary" and click Send. Expected: the loading indicator shows, Send is disabled, then a reply appears with a change summary and an Undo control. The input clears.
2. **Enter sends.** Type a message and press Enter. Expected: the message is sent.
3. **Shift+Enter.** Type a line, press Shift+Enter, type another. Expected: a new line is inserted and nothing is sent.
4. **Empty message.** Press Enter with an empty input. Expected: nothing is sent and the draft is kept.
5. **Text generation.** In Text view ask for a short article outline. Expected: headings, paragraphs and lists, with no table or relationships.
6. **Grid generation.** In Grid view ask for a comparison. Expected: table Blocks with a valid header and rows.
7. **Mind Map generation.** In Mind Map view ask for a topic breakdown. Expected: a central idea with child nodes and `parent-child` relationships, with no table.
8. **Flowchart generation.** In Flowchart view ask for a login process. Expected: step and decision nodes with directed relationships.
9. **Conversion.** In Text view with content, switch to Flowchart and ask "convert this to a flowchart". Expected: every original text item appears in a node or in the reply, and the result looks like a flowchart. Repeat for another pair, for example Grid to Mind Map.
10. **Selection scope.** Click a Block (try Shift-click and Ctrl/Cmd-click in each view). Expected: selected Blocks are highlighted and the selection chip lists them. Ask "shorten this". Expected: only the selected Blocks change.
11. **Selection persists across views.** With a selection, switch views. Expected: the same Blocks stay selected.
12. **Scope expansion.** With one Block selected, ask "also update the Block about X" naming another Block. Expected: that Block changes too, and no confirmation prompt appears.
13. **Unrequested out-of-selection change.** With a Block selected, ask a request that names nothing else. Expected: if the model changes other Blocks, the response is rejected with an error and the Document is unchanged.
14. **Undo.** After an AI change, click Undo. Expected: the Document returns to its earlier content, and the Undo record is marked undone.
15. **Undo conflict.** Apply an AI change that edits Block A. Manually edit Block A. Click Undo. Expected: a conflict prompt appears with "Undo non-conflicting changes only" and "Cancel". Your manual edit stays unless you confirm an overwrite for that item.
16. **Stale change.** Start a request, then edit a Block the AI will update before the reply arrives. Expected: the change is rejected as stale, the Document is unchanged, and a retry control is offered.
17. **Retry.** After an error message, click Retry. Expected: the last user message is resent with no duplicate user message.
18. **New conversation.** Click the new-conversation control. Expected: messages clear.
19. **Keep state.** Collapse and expand the dock, and switch views, with an unsent draft. Expected: messages and draft are kept.
20. **REPL absent.** Check the view switcher. Expected: only Text, Grid, Mind Map, Flowchart. A stored `repl` view value opens Text.
21. **Missing key.** Remove or blank `GEMINI_API_KEY`, restart the server, and send a message. Expected: an error message (HTTP 503) that does not mention the key value; other routes (document load and save) still work. Restore the key afterwards.
22. **Secret check.** Run `npm run build` then `npm run check:bundle`. Expected: passes.
