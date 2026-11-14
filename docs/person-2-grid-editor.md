# Person 2 — Grid Editor: design and compatibility

Branch: `person-2-text-grid`. No schema changes; no new store actions.

## 1. What the Grid shows

Each canonical block is one Grid row, in canonical order:

| Column  | Meaning |
|---------|---------|
| #       | Position (1-based) |
| Type    | Block type selector (same kinds and conversion rules as the Text view) |
| Content | Editable cell, inline table editor, or read-only view |
| Links   | Number of relationships (Mind Map / Flowchart), read-only |
| ID      | Short block ID; full ID on hover |
| Actions | Move up/down, insert paragraph below, delete |

Content representation (round trip is lossless):

| Block content                              | Grid representation |
|--------------------------------------------|---------------------|
| heading / paragraph / concept / process / decision (string) | Text cell (headings single-line) |
| list (`string[]`)                          | Text cell, one item per line — blank items kept |
| list with an item containing a line break  | Read-only (edit in the Text view) |
| table, canonical `{ columns, rows }`       | Inline table editor |
| table, other recognised shape              | Read-only + "Convert to editable table…" (confirmation lists every change) |
| table, unrecognised / nested data          | Read-only, never converted |
| content not matching its type              | Read-only + existing repair action (with confirmation) |

Formatting markers (`**bold**`, `*italic*`, `` `code` ``) are rendered in
display mode and edited as raw markers, exactly like the Text view.

## 2. Table format

`src/core/document/tableUtils.ts`:

- canonical: `{ columns: string[], rows: string[][] }`, ≥ 1 column, every
  row exactly `columns.length` cells; other keys (e.g. `caption`) are kept by
  every operation;
- `normalizeTable` only *proposes* a conversion (headers/data, ragged rows,
  array of objects, numbers/null → text) and lists the changes; it never
  drops values and refuses nested data;
- `setCell`, `setHeader`, `insertRow`, `deleteRow`, `insertColumn`,
  `deleteColumn` validate indices, never mutate the input, and refuse to
  delete the last column.

The Text view's table preview uses the same `isCanonicalTable`.

## 3. Synchronisation and drafts

- The Grid reads `useDocumentStore().document` and writes only through the
  existing actions (`updateContentBlock`, `insertContentBlock`,
  `moveContentBlock`, `deleteContentBlock`) — same validation, save queue
  and stale-response protection as every other view.
- One cell is edited at a time. The draft (the text being typed) lives in
  GridView state and is registered in the shared pending-edit registry
  (`grid:<documentId>`), so it is committed before view switches, document
  lifecycle actions (open/create/AI/list refresh), structural actions in
  either view, tab hide and unload.
- Commits (`gridCommit.ts`) read the **latest** canonical block at commit
  time and apply only the edited value. An untouched cell writes nothing. A
  table cell edit is rejected (draft kept, error shown) if the table's
  rows/columns changed since editing started or the table is no longer
  canonical, so a value can never land in the wrong cell.
- Row/column and block operations commit pending drafts first and abort if
  any is rejected.
- Enter / Tab / leaving the cell commits; Escape discards.
- A Grid edit is also rejected if the value it started from was changed by
  something else in the meantime (compare-before-write), so an old draft can
  never be saved over newer content of the same block or cell.

### Rejected drafts (recovery)

- While a document is loading, the cell editor is read-only (the draft stays
  visible), matching the Text view.
- A rejected draft stays in the editor with the reason shown in the Grid
  banner (also for rejections triggered from outside, e.g. a view switch).
  Retry: Enter / Tab / leave the cell. Discard: Escape.
- Switching views is blocked while a rejected draft is on screen
  (`prepareViewSwitch` in `App.tsx`), so a draft is never hidden.
- The pending-edit registry never replaces a draft silently: an older draft
  under the same key is committed first; if that fails it is kept under its
  own key and retried on every flush. Such a draft is no longer on screen, so
  on the next view switch the user is asked to discard it explicitly or stay.
- Every rejected draft also blocks document lifecycle actions (open, create,
  AI, list refresh) until it is committed or discarded.

### Overwrite risks that remain

- **Another browser tab (or another person):** not solved. Each tab has its
  own copy of the document and the server saves whole documents, so the last
  save wins and can overwrite newer content from another tab.
- **Text view drafts** commit the whole block text without a
  compare-before-write check. In one tab this can't overwrite newer content
  from another view (only one view is mounted, and view switches and
  lifecycle actions commit or block on drafts first), but the check exists
  only in the Grid.

## 4. Keyboard

| Where            | Key | Action |
|------------------|-----|--------|
| Block grid       | Arrows | Move between Type / Content cells and rows |
|                  | Enter / F2 / click | Edit content (or open the type list on a Type cell; enter the table on a table row) |
|                  | Alt+Shift+Up/Down | Move the block |
| Editing a cell   | Enter | Save and move down |
|                  | Shift+Enter | Line break (new list item in lists) |
|                  | Tab / Shift+Tab | Save and move sideways |
|                  | Esc | Discard the draft |
| Table editor     | Arrows | Move (header row included) |
|                  | Tab / Shift+Tab | Next / previous cell, wrapping rows; leaves the table at the ends |
|                  | Enter / F2 / click | Edit cell or header |
|                  | Esc | Back to the block row |

Typing a character on a selected cell does **not** start editing (it would
replace document text by accident); use Enter, F2 or click.

## 5. Confirmations

- delete a block that has relationships, or a table that contains data;
- delete a table column or row that contains data (empty ones are removed
  directly; the last column can't be deleted);
- convert a non-standard table (the dialog lists every change);
- repair a block whose content doesn't match its type.
