# Grid preservation audit (T7.7, design §10.1, NR9)

Written before the block-list Grid was replaced. It lists every capability of the old Grid
(`GridView.tsx`, `gridModel.ts`, `selectionHandlers.ts`, `TableEditor.tsx`, `DerivedTableEditor.tsx`,
`CellEditor.tsx`, `gridCommit.ts`, and their tests) and says whether it was ported or dropped, and why.
Ownership rules are unchanged (NR1, NR2): the Grid owns only table blocks. It never converts, removes or
edits a block of another owner.

## A. Old block-list Grid (`GridView.tsx`)

| # | Old capability | Decision | Where it lives now |
|---|----------------|----------|--------------------|
| 1 | One row per owned block (tables only, other owners hidden) | Ported | `listSheets` / `SheetTabs`: one tab per table block from `visibleBlocksForView(doc, "grid")`. Other owners' blocks are never drawn. |
| 2 | Row number column | Ported | Sheet index in the tab name ("Sheet n"), and per-sheet row numbers in the spreadsheet. |
| 3 | **Type** column (block type select, text-kind conversion) | **Dropped** | The Grid shows tables only, and a table cannot be converted to another kind (`TEXT_BLOCK_KINDS` conversion applied only to text kinds, which other views own). Showing it would invite conversions of blocks the Grid does not own. |
| 4 | **ID** column (short block id) | **Dropped** | Debug-only information. The id stays in the data attribute `data-block-id` and in the tab tooltip. |
| 5 | **Links** column (relationship count) | **Dropped** | Mind Map and Flowchart relationships are not Grid content. The count is still shown where it matters: the delete-sheet confirmation (`deleteWarning`) lists the connections that will be removed. |
| 6 | Content cell for text / list / heading blocks (edit as text, repair shape, join items) | **Dropped** | Those blocks belong to Text (and graph views). The Grid has no editor for them (`EditTarget` kind `"block"` removed from `gridCommit`). |
| 7 | Collapse / expand a table | Ported | Collapse toggle in the sheet bar. A collapsed sheet shows `Table · n row(s) × m column(s)`. UI state only. |
| 8 | Non-standard table: read-only raw view with the reason | Ported | `GridSheet` read-only panel with the reason and the raw content. Nothing is written. |
| 9 | Convert a convertible non-standard table after confirmation (`normalizeTable`, `window.confirm` listing changes) | Ported | "Convert to editable table…" in `GridSheet`. Flushes drafts first, asks, then `updateContentBlock`. Refused tables stay read-only with the reason. |
| 10 | Insert a table below the selected one / at the end | Ported | `+` in `SheetTabs` (`addSheet(afterBlockId)`), and "Add manually" in the empty state. |
| 11 | Move a table up / down (button, Alt+Shift+Up/Down), over the tables this view shows only | Ported | "Move sheet left/right" buttons and Alt+Shift+Left/Right on the sheet bar, using `moveTargetIndex(doc, "grid", id, delta)` (blocks of other views keep their order). |
| 12 | Delete a table with a warning (links, data) | Ported | `SheetTabs` delete with confirmation (`deleteSheet` / `deleteWarning`: connections, derived blocks, data). |
| 13 | Table toolbar (+ Row, + Column, per-row and per-column delete buttons, delete confirmation if data) | Ported | Spreadsheet toolbar and context menu: insert/delete rows and columns through `commitGridTableEdit`. Deleting populated rows/columns is a single undoable change. |
| 14 | Cell / header editing (CellEditor), commit moves (Enter, Tab, Shift+Tab), Escape cancels | Ported | `Spreadsheet` with `CellEditor` and `positionAfterCommit`. |
| 15 | Keyboard navigation between cells; Enter on a table opens it; Esc returns | Ported (changed) | Spreadsheet arrow / Tab / Enter / F2 / Escape keys (`sheetKeyAction`). There is no block row to return to: Escape collapses a range to the active cell. |
| 16 | One active draft; draft stays in the grid; rejection notice | Ported | `Spreadsheet` keeps one `ActiveEdit` and shows the error notice next to it. |
| 17 | Pending-edit registration (`grid:<doc>`), `clearPendingEdit`, flush callback that shows the reason | Ported | Same key and the same flush callback in `Spreadsheet`. `GridSheet` and `GridView` call `flushPendingEdits()` before every structural action (move, convert, delete, add, switch sheet). |
| 18 | `usePendingEditGuards` (unload / hide) | Ported | Still called in `GridView`. |
| 19 | View-switch draft safety (`prepareViewSwitch`) | Ported (unchanged) | `App` calls it before a switch; the registry key is the same. A draft in the active sheet blocks the switch when it cannot be committed. Switching sheet tab flushes first and stays on the sheet if the draft is rejected. |
| 20 | Draft only applies to the document it started in | Ported | `ActiveEdit.documentId` check. |
| 21 | Block selection (gutter click, Shift range, Ctrl/Cmd toggle, Escape clears) via `selectionHandlers` | Ported | Sheet bar acts as the gutter (`handleGridGutterClick`, `handleGridCellEscape`, plus `selectGridBlock` for the keyboard). The range runs over the tables the Grid shows. Selection never writes. |
| 22 | Selected rows get `.is-block-selected` | Ported | The sheet wrapper `div.grid-sheet[data-block-id]` gets `.is-block-selected`. |
| 23 | Selection acts as target scope for the active view (`grid`) | Ported (unchanged) | Handled by `selectionStore` and chat scope. The Grid only writes selected ids. |
| 24 | Click outside clears selection | Ported | Same `onClick` guard on `.grid-view`. |
| 25 | `ExtractButton`, `ExtractProposalPanel` for the Grid | Ported | Toolbar and panel kept. |
| 26 | `EmptyViewState` when the document has blocks but no tables (T4.10); "No tables yet" when the document is empty | Ported | Same two branches. `onAddManually` flushes drafts and calls `addManually("grid")`. |
| 27 | Hidden-blocks footer note | Ported | Same note: "n other block(s) kept in their own views." |
| 28 | `WelcomePanel` when no saved document is open; read-only while loading or unsaved | Ported | Same checks. |
| 29 | Keyboard help footer | Ported (rewritten) | The spreadsheet hint line. |
| 30 | Focus requests (`requestFocus`) | Ported | In `Spreadsheet`. |

## B. `TableEditor.tsx` and `DerivedTableEditor.tsx`

| # | Capability | Decision | Where |
|---|------------|----------|-------|
| 31 | Inline editable table with header cells, row heads | Ported | `Spreadsheet` (column letters, row numbers, frozen header). `TableEditor.tsx` is retired. |
| 32 | Derived table: row status badge, "edited" mark | Ported | `DerivedTableEditor` passes a row indicator (from `derivedTableInfo`) to the spreadsheet row number cell. |
| 33 | "Update row" for a changed row, through `runUpdateFromText` with `rowKey` and `gridDraftPending`; Proposal reviewed in `UpdateConfirmView` (second confirmation when edited, stale / regenerate) | Ported | `DerivedTableEditor` (same store paths: `runUpdateFromText`, `applyProposal`, `discardProposal`, `regenerateUpdate`). `gridDraftPending` now comes from `hasPendingGridDraft(doc.id)`. |
| 34 | "Mapping broken" alert, no row status, no row action | Ported | Same text, same rule (`derivedTableInfo(...).mappingBroken`). |
| 35 | No automatic refresh of any row | Ported | Rendering only reads. All actions are buttons. |

## C. `gridModel.ts`

| # | Item | Decision |
|---|------|----------|
| 36 | `gridContentKind` | Retired. Replaced by `isCanonicalTable` / `normalizeTable` where the Grid decides what to show. |
| 37 | `blockEditText`, `parseBlockEditText`, `isSingleLine` | Retired with the block edit target. |
| 38 | `shortId` | Retired with the ID column. |
| 39 | `gridModel.test.ts` | The table utility and `moveInTable` tests are kept (they test `tableUtils` and `tableNavigation`, not `gridModel`). The "Grid content mapping" block is removed. `gridCommit.test.ts` block-edit cases are removed with the block edit target. |

## D. Other modules

| Module | Decision |
|--------|----------|
| `CellEditor.tsx` | Kept, used by `Spreadsheet`. |
| `gridCommit.ts` | Kept (cell, header and table edits). The `block` edit target is removed. |
| `selectionHandlers.ts` | Kept, one helper added. |
| `tableNavigation.ts` | Kept (used by tests only after `TableEditor` is retired). Not part of this task to remove. |
| `GridIcon.tsx`, `sheetActions.ts`, `SheetTabs.tsx`, `Spreadsheet.tsx`, `spreadsheetModel.ts`, `spreadsheetStructure.ts`, `rangeModel.ts`, `clipboard.ts` | Kept. |

## E. What must not change (checked by `src/__tests__/gridPreservation.test.ts`)

- Opening the Grid on any stored table (standard, non-standard, derived, with unknown fields) changes no
  block, table or other document field, makes no store write and no save request.
- Blocks of other owners are never shown or edited in the Grid.
- Conversion of a non-standard table happens only after the user confirms.
