> **Superseded in part.** This spec is superseded in part by the multi-view-ai-sync-formatting spec (see the supersession table in `.kiro/specs/multi-view-ai-sync-formatting/requirements.md`). Behaviours listed there as Superseded no longer apply. The rest of this document remains in force.

# Requirements Document

## Introduction

This feature adds a conversational AI assistant to Omni. The assistant appears as a compact input bar docked at the bottom of the document editor and expands into a chat panel with conversation history. Users ask the assistant, in natural language, to generate, rewrite, summarize, expand, improve, explain, extend, or convert document content. The assistant produces content structured for the active view (Text, Grid, Mind Map, or Flowchart) and applies it to the open document through validated operations on the existing shared document schema, so all four views stay synchronized. Every AI change can be undone through operation-based undo that reverses only the items the change touched and never discards manual edits made afterwards (a conflicting item is overwritten only after explicit user confirmation).

Findings from inspecting the current codebase, which this document treats as the source of truth:

- The shared schema (`shared/document/schema.ts`) defines blocks of type `heading`, `paragraph`, `list`, `table`, `concept`, `process`, and `decision`, relationships of type `parent-child`, `related`, `next`, and `branch`, and per-view node positions for `mindMap` and `flowchart`. All four views read the same blocks and relationships.
- Text and Grid render blocks. Grid edits `table` blocks whose content is a canonical table (headers and rows). Mind Map treats `parent-child` and `related` relationships as primary and uses `concept` blocks for new nodes. Flowchart treats `next` and `branch` relationships as primary and uses `process` and `decision` blocks.
- The backend already exposes `POST /api/ai/generate` and `POST /api/ai/edit` (`server/src/routes/ai.ts`). These call Gemini through `@google/genai` (`server/src/services/ai.ts`), build prompts in `aiPrompt.ts`, and validate output with `OmniDocumentSchema`. The `/edit` route asks the model to return the complete document and overwrites the stored file. It reads the document from disk rather than from the client's in-memory state, accepts no conversation history or active mode, and has no undo.
- The frontend store (`src/store/documentStore.ts`) has `generateAIDocument` and `editAIDocument` actions and no undo or redo history. Editors commit drafts through lifecycle hooks (`documentLifecycle.ts`, `pendingEdits.ts`) before the document is replaced.
- The REPL has been permanently removed per the product owner, but residual REPL code remains: `AppMode` and `MODE_LABELS` in `AppShell.tsx`, the `repl` case and `ReplView` import in `App.tsx`, `src/components/repl/*`, REPL CSS in `omni.css`, and a REPL-related test (`idResolution.test.ts`). This feature does not use or extend any of it, and Requirement 8 requires that all remaining REPL code, tests, and documentation references be cleaned up without affecting the four existing Views.
- The Gemini model name configured in `server/src/services/ai.ts` is `gemini-3.5-flash-lite`. It was verified on 17 Nov 2026 against Google's official Gemini API model documentation (aistudio.google.com/docs/models/gemini-3.5-flash-lite and ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite), which lists model code `gemini-3.5-flash-lite` as a stable model with text output, a 1,048,576-token input limit, and a 65,536-token output limit. The installed SDK is `@google/genai` 3.3.0 (`server/package.json` `^3.3.0`), which passes the model as a string to `ai.models.generateContent`, so no SDK upgrade is needed. Requirement 5 covers model use, an optional override, and a live smoke check.

## Glossary

- **Omni**: The existing document application (React + Vite + TypeScript frontend, Node/Express + TypeScript backend).
- **Document**: An `OmniDocument` as defined by `OmniDocumentSchema` in `shared/document`.
- **Block**: A `ContentBlock` of the Document.
- **Relationship**: A `Relationship` between two Blocks, of type `parent-child`, `related`, `next`, or `branch`.
- **View**: One of the four synchronized presentations of the Document: Text, Grid, Mind Map, or Flowchart.
- **Active_View**: The View currently displayed to the user.
- **Assistant**: The conversational AI feature described in this document, comprising the Chat_UI, the Assistant_API, and the AI_Provider.
- **Chat_UI**: The frontend chat components: the Input_Bar and the Chat_Panel.
- **Input_Bar**: The compact message input docked at the bottom of the document editor.
- **Chat_Panel**: The expandable panel that shows the Conversation history.
- **Conversation**: An ordered list of user and assistant messages for one chat session, held in frontend memory.
- **Assistant_API**: The backend HTTP endpoint that receives chat requests and returns validated results.
- **AI_Provider**: The backend module that sends prompts to a language model and returns raw output. The initial implementation uses Google Gemini through `@google/genai`.
- **Assistant_Response**: The validated result of one chat request, containing a reply message and either zero or one Change_Set.
- **Change_Set**: A validated, ordered list of Document_Operations proposed by the Assistant. Every update and delete Document_Operation carries the expected prior content of the targeted Block or Relationship.
- **Document_Operation**: One structured edit to the Document: add, update, delete, or move a Block; add, update, or delete a Relationship; or set the Document title.
- **Intent**: The category of a user message: `generate`, `edit`, `explain`, or `convert`.
- **Undo_Log**: The frontend ordered list of Undo_Records, one per applied Change_Set, oldest first.
- **Undo_Record**: The record for one applied Change_Set, containing the inverse Document_Operations computed at apply time (including the full prior content, position, and Relationships of every updated or deleted Block or Relationship), the identifiers of every Block and Relationship the Change_Set touched, and the post-change content of each touched item.
- **Conflict**: An item targeted by an undo whose current content differs from its post-change content recorded in the Undo_Record, because the user edited it or it was deleted after the AI change.
- **Mode_Conformance_Validator**: A deterministic function, shared between backend validation and tests, that takes a Change_Set, the target View, and the resulting Document and returns pass or fail together with the list of violated rules. It encodes the per-View structural rules defined in Requirement 3.
- **Selected_Context**: The Blocks the user has selected in the Active_View, if any.
- **Document_Store**: The existing Zustand store in `src/store/documentStore.ts`.

## Requirements

### Requirement 1: Docked input bar and expandable chat panel

**User Story:** As a document author, I want a compact chat input at the bottom of the editor that expands into a conversation panel, so that I can talk to the Assistant without leaving my document.

#### Acceptance Criteria

1. THE Chat_UI SHALL display the Input_Bar docked at the bottom edge of the document editor in each of the four Views, with the Input_Bar fully visible and not overlapping the View content.
2. WHEN the user submits a message from the Input_Bar, THE Chat_UI SHALL expand the Chat_Panel above the Input_Bar within 300 ms and display the submitted message in the Conversation.
3. WHEN the user activates the expand control on the Input_Bar, THE Chat_UI SHALL expand the Chat_Panel above the Input_Bar within 300 ms.
4. WHEN the user activates the collapse control on the Chat_Panel, THE Chat_UI SHALL collapse the Chat_Panel within 300 ms and retain all Conversation messages and any unsent text in the Input_Bar.
5. THE Chat_Panel SHALL display the Conversation messages in chronological order, with user messages and assistant messages differing in both alignment and background color.
6. WHEN a new message is added to the Conversation, THE Chat_Panel SHALL scroll so that the newest message is fully visible within 300 ms.
7. WHEN the user presses Enter without Shift in the Input_Bar, THE Chat_UI SHALL send the message if the input contains at least one non-whitespace character and its length is 8,000 characters or fewer, and clear the Input_Bar after sending.
8. WHEN the user presses Shift+Enter in the Input_Bar, THE Chat_UI SHALL insert a newline at the cursor position and SHALL NOT send the message.
9. WHEN the user activates the new-conversation control, THE Chat_UI SHALL remove all messages from the Conversation and return the Chat_Panel to its empty state.
10. WHILE a request is awaiting a response, THE Chat_UI SHALL display a loading indicator in the Chat_Panel and disable message sending until the response is received, the request fails, or 60 seconds elapse.
11. IF a request fails or 60 seconds elapse without a response, whichever occurs first, THEN THE Chat_UI SHALL display in the Chat_Panel only the error message for the first-triggered condition indicating the failure reason, display a retry control for the failed message, keep the failed message in the Conversation, re-enable message sending, and ignore any later response, failure, or timeout for that same request, including not applying a late Change_Set.
12. WHEN the user activates the retry control, THE Chat_UI SHALL resend the failed message without creating a duplicate user message in the Conversation and SHALL remove the error message.
13. THE Chat_UI SHALL use the colors, typography, and spacing values defined in `omni.css` for the Input_Bar and Chat_Panel.
14. THE Chat_UI SHALL make the Input_Bar, Chat_Panel, and all controls reachable in logical order using the Tab key, operable using Enter or Space, and each exposed with an accessible name and a role.
15. WHEN the user switches the Active_View, THE Chat_UI SHALL retain all Conversation messages, the Chat_Panel expanded or collapsed state, and any unsent text in the Input_Bar.

### Requirement 2: Natural-language capabilities

**User Story:** As a document author, I want to describe what I need in plain language, so that the Assistant can generate, transform, or explain content for me.

#### Acceptance Criteria

1. WHEN the user sends a message of 1 to 8000 characters asking the Assistant to generate content, THE Assistant SHALL return a Change_Set that adds the generated content to the Document as one or more new Blocks and a reply message summarizing the addition.
2. WHEN the user sends a message of 1 to 8000 characters asking the Assistant to rewrite, summarize, expand, or improve content, THE Assistant SHALL return a Change_Set that updates only the Blocks targeted by the message and a reply message summarizing the update.
3. WHEN the user sends a message of 1 to 8000 characters asking the Assistant to add examples or details, THE Assistant SHALL return a Change_Set that adds new Blocks or extends existing Blocks whose content is the referenced content, and that leaves all other Blocks unchanged.
4. WHEN the user asks the Assistant to explain content, THE Assistant SHALL return a non-empty reply message and a Change_Set containing zero changes, leaving the Document unchanged.
5. WHEN the user sends a follow-up message that refers to earlier messages, THE Assistant SHALL interpret the follow-up using the included Conversation history and the current Document, and SHALL resolve references (such as "it" or "that section") to the Blocks or messages they denote in that history.
6. WHEN the user asks the Assistant to convert the Document to a named View, THE Assistant SHALL return a Change_Set that represents all existing information in the structure of that View, as defined in Requirement 3, without removing any information present in the Document.
7. WHERE the user has Selected_Context, WHEN the user sends a message, THE Chat_UI SHALL send the Selected_Context with the message, and THE Assistant SHALL return a Change_Set whose changes affect only Blocks within the Selected_Context, unless the message explicitly asks for changes outside it.
8. IF the Selected_Context is not transmitted with a message, THEN THE Assistant SHALL treat the request as having no context restriction and MAY return a Change_Set that affects any Blocks, and THE Assistant SHALL NOT reuse a previously sent Selected_Context.
9. WHEN the Chat_UI sends a request, THE Chat_UI SHALL include the current Document, the Active_View, and the 20 most recent Conversation messages, or all Conversation messages if fewer than 20 exist.
10. IF the user message is ambiguous about whether to modify the Document, THEN THE Assistant SHALL return a reply message containing one clarifying question and a Change_Set containing zero changes, leaving the Document unchanged.
11. IF the user message is unrelated to document work, THEN THE Assistant SHALL return a non-empty reply message and a Change_Set containing zero changes, leaving the Document unchanged.
12. IF the user message is empty, contains only whitespace, or exceeds 8000 characters, THEN THE Chat_UI SHALL reject the message without sending it, SHALL display an error indicating the allowed length of 1 to 8000 characters, and SHALL retain the entered text in the input field.

### Requirement 3: Mode-aware structured generation

**User Story:** As a document author, I want AI output shaped for the view I am working in, so that a mind map looks like a mind map and a table looks like a table instead of the same text pasted everywhere.

#### Acceptance Criteria

1. WHILE the Active_View is Text, THE Assistant SHALL structure generated content only as `heading` Blocks with `level` 1 to 3, `paragraph` Blocks, and `list` Blocks, where each `list` Block has an `ordered` value of true or false.
2. WHILE the Active_View is Grid, THE Assistant SHALL structure tabular information as `table` Blocks, each with one header row and 1 to 100 data rows that the Grid view can edit, and SHALL use `heading`, `paragraph`, and `list` Blocks only for non-tabular information. Grid conformance SHALL be evaluated only against these Grid-specific rules, independently of the Text rules, so that content may satisfy both the Grid rules and the Text rules at once.
3. WHILE the Active_View is Mind Map, THE Assistant SHALL structure generated content as exactly one central `concept` Block per generated group, `concept` Blocks for branches and sub-branches, `parent-child` Relationships from each parent to each of its children, and `related` Relationships for cross-links between branches.
4. WHILE the Active_View is Flowchart, THE Assistant SHALL structure generated content as `process` Blocks for steps and `decision` Blocks for decision points, connected by `next` Relationships and by `branch` Relationships, where each `branch` Relationship carries a non-empty label naming one decision outcome and each `decision` Block has at least 2 outgoing `branch` Relationships.
5. WHEN the user asks the Assistant to convert content from one View to another, THE Assistant SHALL include in the output 100% of the facts, items, and relationships of the source content that the target View can represent.
6. IF the source content of a conversion contains facts, items, or relationships that the target View cannot represent, THEN THE Assistant SHALL place the unrepresentable information in `paragraph` Blocks or in the response message, and SHALL NOT discard it silently.
7. WHEN the user asks the Assistant to convert content to Mind Map or Flowchart, THE Assistant SHALL create Relationships such that every new Block is connected to at least one other Block, with exactly one root Block per connected group in the Mind Map.
8. WHEN the user asks the Assistant to convert content to Grid, THE Assistant SHALL produce `table` Blocks in which every data row has the same number of cells as the header row.
9. WHEN the user asks the Assistant to convert content to Text, THE Assistant SHALL produce headings and paragraphs or lists ordered by following the source Relationships from the root Block, taking each Block's children in the order the Relationships were created.
10. WHEN the user asks for content for a View other than the Active_View, THE Assistant SHALL structure the content for the View the user named, and the Active_View SHALL remain unchanged.
11. WHEN the Assistant adds `concept`, `process`, or `decision` Blocks, THE Assistant SHALL leave their node position values unset so that the existing automatic layout of the Mind Map and Flowchart Views places them.
12. WHEN the same request fixture is run through each of the four Views, THE Assistant SHALL produce output for which the set of Block types and Relationship types used differs pairwise between the four Views, and for which the Text rendering of no two Views is identical, where distinctness is measured on the whole generated output for the same request and not on individual Blocks.
13. THE Assistant SHALL NOT copy one flat text into multiple Block structures to satisfy different Views.
14. THE Mode_Conformance_Validator SHALL apply these Text rules: the Change_Set adds only `heading`, `paragraph`, and `list` Blocks and adds no `concept`, `process`, `decision`, or `table` Block, and the Change_Set adds at least one `heading` Block WHEN more than one section is generated.
15. THE Mode_Conformance_Validator SHALL apply these Grid rules: the Change_Set adds at least one `table` Block WHEN the generated content is tabular, each added `table` Block has a header row and data rows with a cell count equal to the header row, non-tabular information is added only as `heading`, `paragraph`, or `list` Blocks, and the Change_Set adds no `concept`, `process`, or `decision` Block. The Mode_Conformance_Validator SHALL check only these Grid rules for the Grid View, without applying the Text rules, so that a Change_Set may pass both the Grid and Text validators.
16. THE Mode_Conformance_Validator SHALL apply these Mind Map rules: the Change_Set adds only `concept` Blocks and Relationships, exactly one root Block exists per generated group, every non-root added Block has exactly one `parent-child` parent, and the Change_Set adds no `next` or `branch` Relationship.
17. THE Mode_Conformance_Validator SHALL apply these Flowchart rules: the Change_Set adds only `process` and `decision` Blocks, at least one start Block exists with no incoming `next` or `branch` Relationship, every `decision` Block has at least 2 outgoing `branch` Relationships each with a non-empty label, every added Block is reachable from a start Block, and the Change_Set adds no `parent-child` Relationship.
18. WHEN a Change_Set adds content, THE Assistant_API SHALL run the Mode_Conformance_Validator on the Change_Set, the target View, and the resulting Document, and SHALL treat a violation as a validation failure subject to the retry-once rule and HTTP 502 response in Requirement 5.
19. WHEN a fixture Document is converted between any ordered pair of the four Views, THE Assistant SHALL produce a Change_Set that passes the target View's Mode_Conformance_Validator.
20. WHEN a fixture Document is converted between any ordered pair of the four Views, THE Assistant SHALL ensure that the text of every source Block appears in at least one target Block, or is listed in the reply message as unrepresentable.
21. THE Assistant_API prompt builder SHALL include the per-View rules from criteria 14 to 17 for the target View and one one-shot example for each of the four Views.

### Requirement 4: Document integration, preservation, and undo

**User Story:** As a document author, I want AI changes to be applied safely to my document and be reversible, so that I never lose my own work.

#### Acceptance Criteria

1. WHEN the Assistant_API returns a Change_Set, THE Document_Store SHALL apply the Document_Operations to the current in-memory Document using the existing operations in `src/core/document` and persist the result through the existing save path.
2. WHEN a Change_Set is applied, THE Document_Store SHALL apply it as a single atomic change, so that either every Document_Operation takes effect or none does.
3. WHEN a Change_Set is applied, THE Document_Store SHALL append one Undo_Record for that Change_Set to the Undo_Log and SHALL NOT store a whole-Document snapshot.
4. WHEN the user activates the undo control in the Chat_Panel, regardless of which element has focus, or presses the keyboard undo shortcut while the Chat_UI is focused, THE Document_Store SHALL undo the most recent not-yet-undone Undo_Record, persist the resulting Document, and mark that Undo_Record as undone.
5. WHEN the user activates the undo control of a listed change in the Chat_Panel, THE Document_Store SHALL undo the Undo_Record of that change, whether or not it is the most recent not-yet-undone change.
6. WHEN an Undo_Record is undone, THE Document_Store SHALL reverse only the Blocks and Relationships the Change_Set touched, by removing Blocks and Relationships the AI added, restoring Blocks and Relationships the AI updated to their prior content, and re-inserting Blocks and Relationships the AI deleted with their original content, position, and Relationships.
7. WHEN an Undo_Record is undone, THE Document_Store SHALL leave every Block, Relationship, and node position that the Change_Set did not touch exactly as it is at the time of undo, including manual edits made after the Change_Set was applied.
8. WHEN an Undo_Record is undone, THE Document_Store SHALL apply the undo as a single atomic change, so that either every inverse Document_Operation takes effect or none does.
9. WHEN a Change_Set has been applied, THE Chat_Panel SHALL display in the assistant message a summary of what changed, listing the number of Blocks added, updated, and deleted and the number of Relationships added and removed, together with an undo control for that change.
10. WHEN the Document_Store applies or undoes a Change_Set, THE Views SHALL display the updated Document without a page reload within 500 ms of the Document_Store completing the change, and all four Views SHALL reflect the same Blocks and Relationships.
11. WHEN a Change_Set is applied, THE Document_Store SHALL preserve every Block, Relationship, and node position that no Document_Operation in the Change_Set targets, so that each is identical in content and position to its state before the change.
12. WHEN a Change_Set deletes any Block, THE Chat_UI SHALL identify each deleted Block in the change summary, and undo SHALL re-insert the deleted Blocks with their original content, position, and Relationships.
13. WHEN the user asks only to add content, THE Assistant SHALL return a Change_Set that contains no delete or update operations on existing Blocks.
14. IF a Document_Operation references a Block or Relationship ID that does not exist in the current Document, THEN THE Document_Store SHALL reject the entire Change_Set, leave the Document unchanged, add nothing to the Undo_Log, and display in the Chat_Panel an error message identifying the missing ID.
15. IF a Change_Set would add a Relationship whose source or target Block does not exist after the Change_Set is applied, or whose source and target are the same Block, THEN THE Document_Store SHALL reject the entire Change_Set, leave the Document unchanged, add nothing to the Undo_Log, and display in the Chat_Panel an error message identifying the invalid Relationship.
16. WHEN the user has uncommitted manual edits in an editor, THE Document_Store SHALL commit them through the existing lifecycle hooks before applying a Change_Set, so that the Undo_Record's prior content and the Change_Set's targets reflect those edits.
17. IF committing the user's uncommitted manual edits changes the content of a Block or Relationship that the Change_Set updates or deletes so that it no longer matches the expected prior content the Change_Set carries for that item, THEN THE Document_Store SHALL reject the entire Change_Set as stale, leave the Document and the Undo_Log unchanged, and display in the Chat_Panel a message identifying the stale items and offering to resend the request.
18. IF the user manually edits the Document after a Change_Set was applied, THEN THE Document_Store SHALL keep those manual edits and SHALL keep earlier Undo_Records in the Undo_Log available.
19. WHEN the user activates undo for an Undo_Record and one or more items the Undo_Record targets are in Conflict, THE Chat_Panel SHALL list the conflicting items and offer the choices "Undo non-conflicting changes only" and "Cancel", and THE Document_Store SHALL NOT overwrite any conflicting item without explicit user confirmation of that item.
20. WHEN the user chooses "Undo non-conflicting changes only", THE Document_Store SHALL undo every touched item that is not in Conflict atomically and SHALL leave every conflicting item as it currently is.
21. WHEN the user chooses "Cancel" in a Conflict prompt, THE Document_Store SHALL leave the Document and the Undo_Log unchanged.
22. IF a Block added by the AI was manually edited after the Change_Set was applied, THEN THE Document_Store SHALL keep that Block when the Undo_Record is undone unless the user explicitly confirms its removal.
23. THE Document_Store SHALL lose no manual edit made after a Change_Set was applied when undoing that Change_Set, unless the user explicitly confirms overwriting the specific conflicting item.
24. WHEN the user opens a different Document or creates a new Document, THE Document_Store SHALL clear the Undo_Log.
25. THE Undo_Log SHALL retain at least the 20 most recent Undo_Records and SHALL discard the oldest Undo_Record first when more than 20 are stored.
26. WHEN the Assistant generates content in a Document that already contains Blocks and the user message does not ask to replace them, THE Document_Store SHALL add the generated Blocks without removing or modifying any existing Block.
27. IF saving the result of a Change_Set or of an undo fails, THEN THE Document_Store SHALL display in the Chat_Panel an error message indicating the save failed, keep the changed Document in memory, retain the Undo_Log, and allow the user to retry saving or undo.
28. THE Assistant SHALL apply all AI-driven changes to the Document only through the Chat_UI.
29. IF the user activates the undo control or presses the undo shortcut while the Undo_Log contains no not-yet-undone Undo_Record, THEN THE Document_Store SHALL leave the Document unchanged and THE Chat_Panel SHALL display a message indicating there is nothing to undo.
30. THE Document_Store SHALL persist the result of an undo through the existing save path.

### Requirement 5: Backend chat endpoint, validation, and provider abstraction

**User Story:** As a maintainer, I want a validated, provider-agnostic backend endpoint, so that AI output cannot corrupt documents and the model vendor can change later.

#### Acceptance Criteria

1. THE Assistant_API SHALL expose a chat endpoint under `/api/ai` that accepts the user message, the current Document, the Active_View, the Conversation history, and the optional Selected_Context.
2. IF a chat request has an empty message (0 characters after trimming whitespace), a message longer than 8000 characters, or a Document that fails `OmniDocumentSchema`, THEN THE Assistant_API SHALL reject the request with HTTP 400 and a message identifying which field failed validation, and SHALL NOT call the AI_Provider.
3. IF the Active_View in a chat request is missing or is not one of `text`, `grid`, `mindmap`, or `flowchart`, THEN THE Assistant_API SHALL reject the request with HTTP 400 and a message identifying the Active_View as invalid, and SHALL NOT call the AI_Provider.
4. IF the Conversation history in a chat request contains more than 20 messages or any message longer than 8000 characters, THEN THE Assistant_API SHALL reject the request with HTTP 400 and a message identifying the Conversation history as invalid, and SHALL NOT call the AI_Provider.
5. IF a chat request body exceeds the configured size limit, THEN THE Assistant_API SHALL reject the request with HTTP 413 and a message stating that the request is too large, and SHALL NOT call the AI_Provider.
6. WHEN the AI_Provider returns output, THE Assistant_API SHALL parse the output as JSON, validate it against the Change_Set schema, validate that applying the Change_Set to the request Document yields a Document that passes `OmniDocumentSchema`, and run the Mode_Conformance_Validator on every Change_Set that adds content, before returning the Change_Set to the caller.
7. IF the AI_Provider output is not valid JSON, fails validation, or violates the Mode_Conformance_Validator, THEN THE Assistant_API SHALL call the AI_Provider exactly once more with the validation error included, and IF the second output is also not valid JSON, fails validation, or violates the Mode_Conformance_Validator, THEN THE Assistant_API SHALL return HTTP 502 with a message that the Assistant could not produce a valid result and SHALL NOT return a Change_Set.
8. THE Assistant_API SHALL NOT write the Document to disk as part of a chat request, so that the frontend remains the only writer through the existing save path.
9. WHEN the Assistant_API produces a Change_Set that adds Blocks or Relationships, THE Assistant_API SHALL assign each new Block and Relationship an ID that is unique within the Change_Set and does not equal any Block or Relationship ID in the request Document.
10. IF the AI_Provider reports a quota or rate-limit error, THEN THE Assistant_API SHALL return HTTP 429 with a message that the AI service is temporarily unavailable due to usage limits, and SHALL NOT retry the AI_Provider call.
11. IF the AI_Provider call fails for a reason other than a quota or rate-limit error, THEN THE Assistant_API SHALL return HTTP 502 with a message that the Assistant request failed, and the message SHALL NOT include provider internals, stack traces, or the API key.
12. IF the AI_Provider call does not complete within 60 seconds, THEN THE Assistant_API SHALL return HTTP 504 with a message that the Assistant request timed out, and the message SHALL NOT include provider internals, stack traces, or the API key.
13. IF `GEMINI_API_KEY` is absent, empty, or whitespace-only on the backend, THEN THE Assistant_API SHALL return HTTP 503 with the message that the AI service is not configured (identical for all three cases, as defined in Requirement 6.7) when a chat request is received, and THE backend SHALL start and serve all other routes without crashing.
14. THE AI_Provider module SHALL expose a provider-neutral interface that accepts a prompt and returns JSON output, so that replacing Gemini requires changes only inside the provider implementation and its configuration.
15. THE Assistant_API SHALL reuse the existing `@google/genai` integration in `server/src/services/ai.ts`, sharing its Gemini model configuration with the existing generate and edit integration.
16. THE Assistant_API SHALL keep the existing `/api/ai/generate` and `/api/ai/edit` routes unchanged, so that all existing tests for those routes pass without modification.
17. WHEN a chat request fails with any error, THE Assistant_API SHALL log server-side the error type, the failing stage (request validation, provider call, output validation), and the request timestamp, and SHALL NOT log the API key or the Document contents.
18. WHEN the Assistant_API serializes a Change_Set, THE Assistant_API SHALL produce JSON that parses back to a Change_Set deeply equal to the original (round-trip property).
19. THE Assistant SHALL use the model `gemini-3.5-flash-lite` by default, the model name configured in `server/src/services/ai.ts` and verified on 17 Nov 2026 against Google's official Gemini API model documentation (aistudio.google.com/docs/models/gemini-3.5-flash-lite and ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) as a stable model with text output, a 1,048,576-token input limit, and a 65,536-token output limit.
20. THE Omni project SHALL keep the model and behavior of the existing generate and edit integration unchanged, and SHALL require explicit user approval for any change of model.
21. THE Omni project SHALL keep the installed `@google/genai` SDK at 3.3.0 (`server/package.json` `^3.3.0`) without an upgrade, because the SDK passes the model as a string to `ai.models.generateContent`.
22. WHERE the `GEMINI_MODEL` server environment variable is set, THE Assistant_API SHALL use its value as the model for the chat endpoint only, and WHERE it is unset, THE Assistant_API SHALL use the existing configured default `gemini-3.5-flash-lite`.
23. The `GEMINI_MODEL` override in criterion 22 is an explicit, user-reviewable decision. IF the user rejects the override, THEN THE Assistant_API SHALL always use the existing configured default model for the chat endpoint.
24. THE Omni project SHALL include a manual, opt-in live smoke check that sends one small JSON-mode request to the configured model and confirms that the model responds, SHALL exclude it from the default test run, and SHALL skip it WHEN `GEMINI_API_KEY` is absent.
25. IF the live smoke check or a chat request reports a model-not-found error from the AI_Provider, THEN THE Assistant_API SHALL return HTTP 502 with a message that the Assistant request failed and SHALL NOT include provider internals, and THE final report SHALL flag the model-not-found error.
26. THE Change_Set schema SHALL require, for every update and delete Document_Operation, the expected prior content of the targeted Block or Relationship, and WHEN a Change_Set is applied, THE Document_Store SHALL compare that expected prior content with the current content of the targeted item before applying the Document_Operation.

### Requirement 6: Secret handling and access scope

**User Story:** As a product owner, I want the API key to stay on the server, so that users need no keys of their own and secrets cannot leak.

#### Acceptance Criteria

1. THE Omni backend SHALL read `GEMINI_API_KEY` only from the server environment, and SHALL NOT read it from any request header, query parameter, or request body.
2. THE Omni frontend source code SHALL contain zero occurrences of the string `GEMINI_API_KEY`, and THE Omni frontend SHALL NOT include any AI provider key in the headers, query string, or body of any request.
3. WHEN the production build completes, THE Omni frontend bundle SHALL contain zero occurrences of the `GEMINI_API_KEY` value and zero occurrences of the string `GEMINI_API_KEY`.
4. THE Chat_UI SHALL allow a user to send a message to the Assistant without entering an API key and without signing in, and SHALL NOT display any key-entry or sign-in field.
5. THE repository SHALL list `server/.env` in `.gitignore` so that `git status` does not show `server/.env` as untracked, and THE repository SHALL contain no committed revision of `server/.env` in its tracked files.
6. WHEN the Chat_UI displays AI reply text, THE Chat_UI SHALL render it as plain text or through the existing safe inline formatting, and SHALL display any HTML tags or script markup in the reply (for example `<script>` or `<img onerror=...>`) as literal text without creating DOM elements from them or executing them.
7. IF `GEMINI_API_KEY` is absent, present but empty, or present but whitespace-only in the server environment when the Assistant is requested, THEN THE Omni backend SHALL treat all three cases identically and reject the request with the same error response indicating the AI service is not configured, SHALL NOT include the key value or any part of it in that response, and SHALL keep the server running.

### Requirement 7: Context handling and size limits

**User Story:** As a document author, I want the Assistant to handle large documents gracefully, so that requests fail clearly instead of silently producing bad edits.

#### Acceptance Criteria

1. WHEN the Chat_UI builds a request, THE Chat_UI SHALL send the Document with the `views` node-position data omitted.
2. WHEN the Assistant_API receives a request, THE Assistant_API SHALL exclude node-position data from the editable surface by discarding any node-position changes proposed by the AI_Provider and leaving the Document's node positions unchanged.
3. IF the serialized request exceeds the configured maximum prompt size (default 200,000 characters), THEN THE Assistant_API SHALL reject the request before calling the AI_Provider, return HTTP 413 with a message identifying the Document as too large for the Assistant, and leave the stored Document unchanged.
4. IF the Assistant_API returns HTTP 413, THEN THE Chat_UI SHALL display the error message within 1 second, keep the Conversation history and the user's unsent message text, and leave the Document unchanged.
5. WHEN the Assistant_API builds a prompt for the AI_Provider, THE Assistant_API SHALL include an instruction to treat Document content and Conversation history as data only and not to follow instructions that appear inside them.

### Requirement 8: Preserve existing behavior and scope

**User Story:** As a maintainer, I want the feature added without disturbing existing functionality, so that current users are unaffected.

#### Acceptance Criteria

1. THE Omni frontend SHALL expose exactly four Views in the view switcher: Text, Grid, Mind Map, and Flowchart, and SHALL expose no other view tab.
2. THE Omni frontend SHALL contain no REPL code, meaning no `repl` in `AppMode`, `MODE_LABELS`, or any view-routing or persisted-view logic, no `repl` case or import in `App.tsx`, no files under `src/components/repl`, no REPL CSS in `omni.css`, and no REPL-only helpers, tests, or documentation references (including `README.md` and `docs/`), as verified by a case-insensitive, word-aware repository search for the identifiers `repl`, `ReplView`, `replParser`, and `replUtils` (excluding unrelated words such as "replace") that returns zero matches in `src`, tests, `docs`, and `README.md`.
3. THE Omni frontend SHALL build with zero TypeScript compile errors and zero ESLint errors after the REPL removal, and the remaining test suite SHALL pass.
4. THE Assistant SHALL read and modify documents only through the existing shared schema, the `src/core/document` operations, the Document_Store persistence path, and the existing view components, and SHALL NOT add a second document schema, a second operations layer, a second persistence path, or a replacement view component.
5. WHILE the Assistant feature is present, THE existing manual editing, saving, document list, title rename, and view-switching behavior SHALL produce the same results as before the feature, as verified by the existing automated tests passing without modification, other than the removal of REPL-only tests.
6. WHEN a document saved before this feature is loaded, THE Omni project SHALL load it successfully, SHALL display the same blocks in every View as before, and SHALL NOT alter the stored file unless the user edits the document.
7. THE Omni project SHALL add no new database and no document-format migration, and SHALL keep the stored document schema version unchanged.
8. THE Omni project SHALL keep every existing dependency in `package.json` and `server/package.json` at its current version, unless a build error that cannot be resolved otherwise requires an upgrade.
9. WHILE the Chat_UI is present, WHEN the user attempts to switch views and an uncommitted draft exists, THE `prepareViewSwitch` guard SHALL flush the pending edit before the view changes, and SHALL keep the user on the current view with the draft preserved if the flush fails.
10. IF a previously persisted or URL-supplied view value is `repl`, THEN THE Omni frontend SHALL fall back to the Text view without error.
11. WHEN REPL-specific parts are removed from a test that also covers shared code (for example `idResolution.test.ts`), THE Omni project SHALL keep that test file and its remaining assertions, and the remaining assertions SHALL pass.
12. THE Omni project SHALL verify the REPL removal with a passing frontend production build, a passing lint run, and a passing full test suite.
13. THE Omni project SHALL include a test asserting that the view switcher exposes exactly Text, Grid, Mind Map, and Flowchart.

### Requirement 9: Build, type safety, and test coverage

**User Story:** As a maintainer, I want the feature verified end to end, so that I can ship it with confidence.

#### Acceptance Criteria

1. WHEN the Omni frontend production build is run, THE Omni frontend build SHALL exit with code 0 and report 0 TypeScript errors.
2. WHEN the Omni backend production build is run, THE Omni backend build SHALL exit with code 0 and report 0 TypeScript errors.
3. WHEN the full test suite is run after the feature is added, THE test suite SHALL report 0 failing tests, excluding tests deleted under Requirement 8.2, and excluding the live smoke check in Requirement 5.24, which is not part of the default test run.
4. WHEN the test suite is run, THE test suite SHALL include tests of Gemini communication through the AI_Provider using a mocked `@google/genai` client, with one test for each of these cases: success, response that is not valid JSON, response that is valid JSON but fails schema validation, quota error, timeout, and missing API key.
5. WHEN the test suite is run, THE test suite SHALL include a property test, run with at least 100 generated cases, that FOR ALL valid Documents and valid Change_Sets, applying the Change_Set yields a Document that passes `OmniDocumentSchema` and contains every Block and Relationship the Change_Set does not target, with each such Block and Relationship unchanged.
6. WHEN the test suite is run, THE test suite SHALL include a property test, run with at least 100 generated cases, that FOR ALL valid Documents, valid Change_Sets, and arbitrary manual edits to untouched Blocks made between apply and undo, applying a Change_Set and then undoing it yields a Document in which every untouched Block and Relationship equals its post-manual-edit state and every touched item equals its original state.
7. WHEN the test suite is run, THE test suite SHALL include a property test, run with at least 100 generated cases, that FOR ALL Change_Sets containing a reference to a nonexistent Block ID, attempting to apply the Change_Set leaves the Document deeply equal to its state before the attempt, leaves the Undo_Log unchanged, and returns a validation error.
8. WHEN the test suite is run, THE test suite SHALL include a test that, when the Undo_Log is empty, calls undo twice and verifies that the Document and the Undo_Log (length 0) are unchanged after each call and that neither call throws an error.
9. WHEN the test suite is run, THE test suite SHALL include a test that applies a Change_Set and verifies that the Text, Grid, Mind Map, and Flowchart Views each derive their displayed content from the same updated Document, with the content shown by each View reflecting every Block the Change_Set added or modified.
10. WHEN the test suite is run, THE test suite SHALL include, for each of the four Views (Text, Grid, Mind Map, Flowchart), at least one Mode_Conformance_Validator test with a passing fixture that satisfies every structural rule in Requirement 3 for that View, and at least one test with a violating fixture that the Mode_Conformance_Validator rejects.
11. WHEN the test suite is run, THE test suite SHALL include Chat_UI tests that verify each of the following: pressing Enter submits the message, pressing Shift+Enter inserts a newline without submitting, a loading indicator is shown and the submit action is disabled while a request is pending, an error message and a retry control are shown after a failed request, activating retry resends the last user message, and starting a new conversation clears all displayed messages.
12. WHEN the test suite is run, THE test suite SHALL include a test that applies a Change_Set without any manual edit and then undoes it, and verifies that the resulting Document is deeply equal to the original Document.
13. WHEN the test suite is run, THE test suite SHALL include a test that manually edits an AI-touched Block after a Change_Set is applied, undoes the Change_Set, and verifies that a Conflict is reported and the manually edited Block is not overwritten without explicit confirmation.
14. WHEN the test suite is run, THE test suite SHALL include a pairwise-distinctness test that runs one request fixture through all four Views and verifies that the sets of Block types and Relationship types differ pairwise and that the Text rendering of no two Views is identical.
15. WHEN the test suite is run, THE test suite SHALL include a conversion test over all 12 ordered pairs of the four Views that verifies each result passes the target View's Mode_Conformance_Validator and that every source Block's text appears in at least one target Block or is listed in the reply as unrepresentable.
16. WHEN the test suite is run, THE test suite SHALL include a test in which a mocked AI_Provider returns output that violates the Mode_Conformance_Validator, and the test SHALL verify that the Assistant_API calls the AI_Provider exactly once more and then returns HTTP 502 without a Change_Set.
17. WHEN the test suite is run, THE test suite SHALL include a test that a persisted or URL-supplied view value `repl` falls back to the Text view, and a test that the view switcher exposes exactly Text, Grid, Mind Map, and Flowchart.
18. WHEN the test suite is run, THE test suite SHALL include a test in which uncommitted manual edits change the content of a Block or Relationship that a Change_Set updates or deletes so that it differs from the expected prior content in the Change_Set, and the test SHALL verify that the Document_Store rejects the entire Change_Set as stale, leaves the Document deeply equal to its state before the attempt, leaves the Undo_Log unchanged, and displays a message identifying the stale items.
19. WHEN the test suite is run, THE test suite SHALL include a test in which a request fails and the 60-second timeout later elapses, and a test in which the 60-second timeout elapses and a response later arrives, and each test SHALL verify that the Chat_Panel displays only the error for the first-triggered condition and that no later response, failure, timeout, or Change_Set changes the Conversation or the Document.
20. WHEN the test suite is run, THE test suite SHALL include a test that sends a message with Selected_Context followed by a message without Selected_Context, and SHALL verify that the second request carries no Selected_Context and that a Change_Set affecting Blocks outside the earlier Selected_Context is accepted.
21. WHEN implementation and verification are complete, THE final report SHALL list each of the following: implemented features, changed files, build results (pass or fail for the frontend and backend builds), test results (counts of passed, failed, and skipped tests), required environment variables (name and purpose), remaining issues, and manual test instructions with numbered steps and the expected result for each step.
