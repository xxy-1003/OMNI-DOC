# Person 2 — Text Editor: schema changes and compatibility

Branch: `person-2-text-grid` (based on `person3-visual-command`).
Status: Text editor implemented. Grid editor not started (still the placeholder).

## 1. Schema changes (for Person 1's review)

File: `shared/document/schema.ts` — two **optional** fields on `ContentBlockSchema`:

| Field     | Type          | Used by        | Meaning                    | Absent means |
|-----------|---------------|----------------|----------------------------|--------------|
| `level`   | `1 \| 2 \| 3` | `heading`      | Heading level              | level 1      |
| `ordered` | `boolean`     | `list`         | `true` = numbered list     | bulleted     |

Why they must be in the schema: `z.object` strips unknown keys, and every
document operation re-parses the document, so any field outside the schema
would be silently dropped.

Backward compatibility (verified by `src/__tests__/textEditorModel.test.ts`):

- Documents without the fields parse unchanged; no keys are added on output.
- The fields round-trip through JSON and survive all existing operations
  (`addBlock`, `updateBlock`, `deleteBlock`, `setNodePosition`, …).
- Invalid values (`level: 4`, `level: "2"`, `ordered: "yes"`, …) are rejected.
- Clearing a field (`level: undefined`) removes it from serialized JSON.
- The server needs no change for these fields — it already imports the shared
  schema. (The server *was* changed later for a different reason: atomic
  JSON writes, see section 6.)
- AI generation is unaffected; generated documents simply omit the fields.

`src/core/document/schema.ts` now re-exports the shared schema instead of
holding a duplicate copy. Its content is **byte-identical** to the same file
in Person 1's later commit `b73fd66`, so that file will merge cleanly when
`b73fd66` is integrated. (Nothing else from `b73fd66` was taken.)

## 2. New document operations / store actions

`src/core/document/operations.ts` (existing functions unchanged):

- `insertBlockAt(document, index, { id?, type, content, level?, ordered? })`
  → `{ document, blockId }`. Index is clamped; duplicate IDs are rejected.
- `moveBlock(document, blockId, toIndex)` → document. Only the order changes;
  returns the same object if nothing moves; throws for unknown IDs.

`src/store/documentStore.ts` (existing actions unchanged; same save queue):

- `insertContentBlock(index, input)` → `Promise<string>` (the block ID).
- `moveContentBlock(blockId, toIndex)` → `Promise<void>` (no save if no-op).

## 3. Persistence of in-progress edits

The Text view keeps the text being typed as a temporary draft in component
state and commits it to the canonical store **synchronously on blur** (blur
fires before the click handler of whatever took focus), after 600 ms idle, or
when flushed. `src/components/shared/pendingEdits.ts` holds "commit now"
callbacks (not document state). Pending drafts are flushed:

- before the store reloads or replaces the document — `openDocument`,
  `createDocument`, `generateAIDocument`, `editAIDocument`, `loadDocuments`
  (sidebar open, Refresh List) — via the lifecycle hook below,
- in `App.tsx` before switching view mode,
- before every structural Text action (split, merge, move, convert, delete…),
- on `visibilitychange` (hidden) and `beforeunload` (which also warns while a
  save is in flight or a draft could not be committed).

Commits write synchronously into the store, so persistence is owned by the
store's save queue and does not depend on React unmount. Stale drafts (other
document opened, block deleted) are skipped; only drafts with unsaved typing
are ever committed, and a committed draft is dropped immediately, so a block
never displays (or later overwrites with) text older than the canonical
content.

### Lifecycle hook (store layer)

`src/store/documentLifecycle.ts` has no imports. The store calls
`runBeforeDocumentChange()` as the first statement of the five actions above —
before `isLoading` changes and before the current document ID is captured for
`drainQueue`. The component layer registers `flushPendingEditsOrThrow` there
while `pendingEdits.ts` is evaluated (the module that owns the registry, so a
draft can never exist without the hook being registered). Dependencies point
downwards only: `components → store`, never `store → components`.

Failure safety:

- every pending draft is attempted; successful ones are committed;
- a draft that can't be committed throws after setting the store's `error`
  (existing SaveStatus mechanism), stays registered and stays visible;
- if any draft or hook fails, the lifecycle action is aborted: `isLoading`
  is not set, the current document stays open, nothing is fetched;
- if a flushed draft's *save* fails, the existing `drainQueue` check aborts
  the action and keeps the unsaved copy for Retry.

For this hook, the change to `documentStore.ts` is limited to: one import, a
local `runLifecycleHooks()` helper, and one guard line at the start of each of
the five actions. A later, separate change to the same five actions keeps a
failed-save status visible (see section 6).

## 4. Compatibility across views

| Block type                          | Text view                                             | Mind Map / Flowchart            | REPL                         |
|-------------------------------------|-------------------------------------------------------|---------------------------------|------------------------------|
| heading (string, `level`)           | Editable, H1–H3                                       | Node, inline-editable           | add / update                 |
| paragraph (string)                  | Editable                                              | Node, inline-editable           | add / update                 |
| concept / process / decision (string)| Editable, with type badge (type preserved)           | Node, inline-editable           | add / update                 |
| list (`string[]`, `ordered`)        | Editable bulleted / numbered list                     | Node, read-only label           | read-only (by design)        |
| table (object)                      | Read-only preview; Grid view will edit it              | Node, read-only label           | read-only (by design)        |
| content not matching its type       | Read-only raw view; optional repair with confirmation | Node (label from Person 3 util) | read-only                    |

Type conversion rules (`src/core/document/blockConversion.ts`), always keeping
the block ID, relationships and saved node positions:

- between heading / paragraph / concept / process / decision: text unchanged;
- text → list: one item per line (whitespace-only lines ignored);
- list → text: items joined with newlines;
- bulleted ↔ numbered: only `ordered` changes;
- tables and malformed content: conversion refused (no data loss).

Inline formatting is stored as Markdown-style markers in the string
(`**bold**`, `*italic*`, `` `code` ``). The Text view renders them; other views
show the raw markers.

## 5. Keyboard behaviour

| Key                         | Behaviour |
|-----------------------------|-----------|
| Enter (text block)          | Split at caret; the current block keeps its ID. At the start of a non-empty block, inserts an empty paragraph above. Heading → continues with a paragraph; other types continue with the same type. |
| Shift+Enter                 | Line break (not in headings). |
| Enter (list item)           | Split the item / new item. |
| Enter (empty list item)     | Exit the list: last item → paragraph after the list; middle item → list, paragraph, list; only item → the list becomes a paragraph (same ID). |
| Backspace (empty block)     | Non-paragraph → paragraph (same ID); empty paragraph → deleted (not if it has connections — use ✕); never deletes the only block. |
| Backspace (start of block)  | Merge into the previous text/list block (not if the block has connections). |
| Backspace (empty list item) | Remove the item; if it was the only item, the list becomes a paragraph (same ID). |
| ↑ / ↓ at the edge           | Move to the previous / next editable block or list item. |
| Alt+Shift+↑ / ↓             | Move block. |
| Ctrl/Cmd + B / I / E        | Bold / italic / code. |

Deleting a block that has relationships asks for confirmation, because
`deleteBlock` cascades to its relationships.

## 6. Changes to Person 1's files (for review)

All changes to Person 1's code on `person-2-text-grid`, by commit:

| Commit | File | Change |
|--------|------|--------|
| `c7c4f60` | `shared/document/schema.ts` | Optional `level` / `ordered` block fields (section 1) |
| `c7c4f60` | `src/core/document/schema.ts` | Re-export of the shared schema (identical to `b73fd66`) |
| `c7c4f60` | `src/core/document/operations.ts` | Added `insertBlockAt`, `moveBlock`; existing functions unchanged |
| `c7c4f60` | `src/store/documentStore.ts` | Added `insertContentBlock`, `moveContentBlock` |
| `d0fa935` | `src/store/documentStore.ts` | Lifecycle hook guard in five actions (section 3) |
| `c8a1b12` | `src/store/documentStore.ts` | `failedSaveError()` — keep a failed-save status visible |
| `75df8bd` | `server/src/index.ts`, `server/src/routes/ai.ts` | Document writes use `writeJsonAtomic` |

### `failedSaveError()` in `documentStore.ts` (`c8a1b12`)

- **Problem:** `openDocument`, `createDocument`, `generateAIDocument`,
  `editAIDocument` and `loadDocuments` all began with
  `set({ isLoading: true, error: null })`. `loadDocuments` (run whenever the
  Documents sidebar opens, and by Refresh List) does not wait for pending
  saves, so after a failed save the error was cleared for good and SaveStatus
  showed "Saved" — without Retry — while the edit was still unsaved.
- **Change:** those five calls now use `error: failedSaveError()`. It returns
  the save failure's message only if the current document has a failed save
  that is still unsaved (the store's private `failures` and `unsaved` maps);
  otherwise `null`, exactly as before. No other line changed (+15 / −5).
- **Behaviour kept:** unrelated errors are still cleared when an action
  starts; a successful save or Retry still clears the error; the other four
  actions were already re-setting the error via `drainQueue`.
- **Tests:** `src/__tests__/saveStatus.test.ts` (11 tests).

### `writeJsonAtomic` in the server (`75df8bd`)

- **Problem:** documents were saved with `writeFile`, which truncates the file
  before writing it. `GET /api/documents` reading the file at that moment got
  partial JSON, logged `Unexpected end of JSON input` and skipped the
  document, so the open document disappeared from the list and the Text /
  Grid views showed "no saved document". Measured: the document was missing
  in 126 of 200 concurrent save + list requests.
- **Change:** new `server/src/writeJsonAtomic.ts`; the four document writes
  (`POST /api/documents`, `PUT /api/documents/:id`, `POST /api/ai/generate`,
  `POST /api/ai/edit`) call it instead of `writeFile`. Nothing else in
  `index.ts` / `routes/ai.ts` changed.
- **How:** write to `.<name>.<uuid>.tmp` in the same directory, `fsync`, then
  rename over the target. On a write or rename error the previous file is
  left untouched and the temporary file is removed. Temporary names don't end
  in `.json`, so the list ignores them.
- **Windows:** Node's rename uses `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`,
  which replaces an existing file; transient `EPERM` / `EACCES` / `EBUSY`
  (antivirus, indexing) are retried for about one second. Verified with
  simulated errors only — not on a Windows machine. Microsoft does not
  document that replacement as atomic.
- **Limits:** this only prevents partial-file reads. It does not resolve
  concurrent writers (two saves still end as last-rename-wins), and a crash
  mid-write can leave a `.tmp` file behind (ignored by the list, not deleted).
- **Tests:** `src/__tests__/writeJsonAtomic.test.ts` (10 tests). After the
  change: 0 of 500 concurrent save + list requests missed the document.

