import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import "./grid.css";

import { isCanonicalTable, type CanonicalTable } from "../../core/document/tableUtils";
import { renderInlineText } from "../../core/format/inline";
import { useDocumentStore } from "../../store/documentStore";
import { clearPendingEdit, flushPendingEdits, setPendingEdit } from "../shared/pendingEdits";
import { CellEditor, type CommitMove } from "./CellEditor";
import { copyRectAsTsv, parseTsv } from "./clipboard";
import {
  clampRange,
  columnLetters,
  normalizeRange,
  rectContains,
  selectColumn,
  selectRow,
  type CellPos,
  type CellRange,
  type Rect,
} from "./rangeModel";
import { commitGridEdit, commitGridTableEdit, readTargetValue, type EditTarget } from "./gridCommit";
import { sheetTitle } from "./sheetActions";
import { clearRect, fillDownRect, menuSelection, positionAfterCommit, rangeAfterClick, sheetKeyAction } from "./spreadsheetModel";
import {
  applyCheckedPaste,
  csvFileName,
  deleteColumnsRange,
  deleteRowsRange,
  insertColumnsAt,
  insertRowsAt,
  planCheckedPaste,
  tableToCsv,
  widthsAfterDelete,
  widthsAfterInsert,
  withColumnWidth,
  type ColumnWidths,
} from "./spreadsheetStructure";

type MenuKind = "row" | "column" | "cell";
const DEFAULT_COLUMN_WIDTH = 120;
const ROW_NUMBER_WIDTH = 40;

/** Download text as a CSV file. The document is not touched. */
function downloadCsv(fileName: string, csv: string): void {
  // The byte-order mark lets Excel read UTF-8.
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = fileName;
  window.document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

type ActiveEdit = { documentId: string; target: EditTarget; original: string; value: string };

const cellSelector = (blockId: string, pos: CellPos) =>
  `[data-sheet-cell="${CSS.escape(`${blockId}:${pos.row}:${pos.column}`)}"]`;
const headerSelector = (blockId: string, column: number) =>
  `[data-sheet-header="${CSS.escape(`${blockId}:${column}`)}"]`;

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

interface SpreadsheetProps {
  blockId: string;
  /** Extra read-only reason, for example while the document is not saved. */
  readOnly?: boolean;
  /** Extra content in a row's number cell (a derived sheet's link indicator). Display only. */
  rowHead?: (row: number) => ReactNode;
}

/**
 * One sheet: column letters, row numbers, a frozen header row, range selection and keyboard
 * editing. Every write goes through gridCommit (latest canonical table, store validation, save
 * queue) and the pending-edit registry key `grid:<document>`, as the block-list Grid does.
 * Selecting never writes. Insert/delete rows, paste and the derived banner are separate tasks.
 */
export function Spreadsheet({ blockId, readOnly: readOnlyProp = false, rowHead }: SpreadsheetProps) {
  const document = useDocumentStore((s) => s.document);
  const isLoading = useDocumentStore((s) => s.isLoading);
  const readOnly = readOnlyProp || isLoading;
  const block = document.blocks.find((b) => b.id === blockId);
  const table = block && block.type === "table" && isCanonicalTable(block.content) ? block.content : null;

  const [range, setRange] = useState<CellRange | null>(null);
  const [edit, setEdit] = useState<ActiveEdit | null>(null);
  const editRef = useRef<ActiveEdit | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ selector: string; nonce: number } | null>(null);
  const nonce = useRef(0);
  const [widths, setWidths] = useState<ColumnWidths>({});
  const [menu, setMenu] = useState<{ x: number; y: number; kind: MenuKind } | null>(null);

  const activeEdit = edit && edit.documentId === document.id && edit.target.blockId === blockId ? edit : null;
  const size = { rows: table?.rows.length ?? 0, columns: table?.columns.length ?? 0 };
  const shownRange = range ? clampRange(range, size) : null;
  const rect = shownRange ? normalizeRange(shownRange) : null;

  const requestFocus = useCallback((selector: string) => {
    nonce.current += 1;
    setFocusRequest({ selector, nonce: nonce.current });
  }, []);

  useEffect(() => {
    if (!focusRequest) return;
    window.document.querySelector<HTMLElement>(focusRequest.selector)?.focus();
  }, [focusRequest]);

  const pendingKey = (documentId: string) => `grid:${documentId}`;

  const commitOrThrow = useCallback(() => {
    const current = editRef.current;
    if (!current) return;
    commitGridEdit(current.documentId, current.target, current.original, current.value);
    if (editRef.current === current) {
      editRef.current = null;
      setEdit(null);
    }
    clearPendingEdit(pendingKey(current.documentId));
  }, []);

  const commitEdit = useCallback((): boolean => {
    try {
      commitOrThrow();
      return true;
    } catch (error) {
      setNotice(errorMessage(error, "Your edit could not be saved."));
      return false;
    }
  }, [commitOrThrow]);

  const flushForRegistry = useCallback(() => {
    try {
      commitOrThrow();
    } catch (error) {
      setNotice(errorMessage(error, "Your edit could not be saved."));
      throw error;
    }
  }, [commitOrThrow]);

  const cancelEdit = useCallback(() => {
    const current = editRef.current;
    if (current) clearPendingEdit(pendingKey(current.documentId));
    editRef.current = null;
    setEdit(null);
  }, []);

  const startEdit = (target: EditTarget): boolean => {
    if (readOnly) return false;
    const current = editRef.current;
    if (current && JSON.stringify(current.target) === JSON.stringify(target)) return true;
    if (current && !commitEdit()) return false;
    const original = readTargetValue(document.id, target);
    if (original === null) {
      setNotice("This cell can't be edited here.");
      return false;
    }
    const next: ActiveEdit = { documentId: document.id, target, original, value: original };
    editRef.current = next;
    setEdit(next);
    setPendingEdit(pendingKey(document.id), flushForRegistry);
    setNotice(null);
    return true;
  };

  const changeEdit = (value: string) => {
    const current = editRef.current;
    if (!current) return;
    const next = { ...current, value };
    editRef.current = next;
    setEdit(next);
  };

  const bodyTarget = (pos: CellPos): EditTarget => ({
    kind: "cell",
    blockId,
    row: pos.row,
    column: pos.column,
    rows: size.rows,
    columns: size.columns,
  });

  const select = (next: CellRange, focus = true) => {
    // Selecting only moves the highlight. It never writes.
    setRange(next);
    if (focus) requestFocus(cellSelector(blockId, next.focus));
  };

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  /**
   * Apply ONE change to the whole table through the commit path (one save, one undo step), after
   * any draft is committed. `build` returns null for "nothing to change", which writes nothing.
   * Returns true when the commit call succeeded (including "unchanged").
   */
  const applyEdit = (build: (latest: CanonicalTable) => CanonicalTable | null): boolean => {
    if (readOnly) return false;
    const { failures } = flushPendingEdits();
    if (failures.length > 0) {
      setNotice(errorMessage(failures[0], "Your edit could not be saved."));
      return false;
    }
    try {
      commitGridTableEdit(document.id, blockId, size, build);
      setNotice(null);
      return true;
    } catch (error) {
      setNotice(errorMessage(error, "The change could not be applied."));
      return false;
    }
  };

  const applyRange = (build: (latest: CanonicalTable, rect: Rect) => CanonicalTable | null) => {
    if (!rect) return;
    applyEdit((latest) => build(latest, rect));
  };

  // ---- Copy, cut, paste (tab-separated text) ----
  const inEditor = (e: ClipboardEvent<HTMLElement>) => (e.target as HTMLElement).closest("textarea, input") !== null;

  const onCopy = (e: ClipboardEvent<HTMLElement>) => {
    if (inEditor(e) || !table || !rect) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", copyRectAsTsv(table, rect));
  };

  const onCut = (e: ClipboardEvent<HTMLElement>) => {
    if (inEditor(e) || !table || !rect || readOnly) return;
    e.preventDefault();
    // Cut = copy, then clear. If clearing fails the clipboard still holds the copy.
    e.clipboardData.setData("text/plain", copyRectAsTsv(table, rect));
    applyRange(clearRect);
  };

  const onPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (inEditor(e) || !table || readOnly) return;
    const text = e.clipboardData.getData("text/plain");
    if (text === "") return;
    e.preventDefault();
    try {
      const plan = planCheckedPaste(size, rect ? { row: rect.top, column: rect.left } : { row: 0, column: 0 }, parseTsv(text), rect ?? undefined);
      if (applyEdit((latest) => applyCheckedPaste(latest, plan)) && plan.area) {
        setRange({
          anchor: { row: plan.area.top, column: plan.area.left },
          focus: { row: plan.area.bottom, column: plan.area.right },
        });
      }
    } catch (error) {
      setNotice(errorMessage(error, "The paste could not be applied."));
    }
  };

  // ---- Insert and delete rows and columns ----
  const insertRows = (index: number) => {
    const column = shownRange?.focus.column ?? 0;
    if (applyEdit((latest) => insertRowsAt(latest, index))) select({ anchor: { row: index, column }, focus: { row: index, column } }, false);
  };
  const deleteRows = () => {
    if (!rect) return;
    applyEdit((latest) => deleteRowsRange(latest, rect.top, rect.bottom));
  };
  const insertColumns = (index: number) => {
    if (applyEdit((latest) => insertColumnsAt(latest, index))) setWidths((w) => widthsAfterInsert(w, index, 1));
  };
  const deleteColumns = () => {
    if (!rect) return;
    if (applyEdit((latest) => deleteColumnsRange(latest, rect.left, rect.right))) {
      setWidths((w) => widthsAfterDelete(w, rect.left, rect.right));
    }
  };
  const insertRowAbove = () => insertRows(rect ? rect.top : size.rows);
  const insertRowBelow = () => insertRows(rect ? rect.bottom + 1 : size.rows);
  const insertColumnLeft = () => insertColumns(rect ? rect.left : size.columns);
  const insertColumnRight = () => insertColumns(rect ? rect.right + 1 : size.columns);

  const exportCsv = () => {
    if (!table || !block) return;
    downloadCsv(csvFileName(sheetTitle(block)), tableToCsv(table));
  };

  const openMenu = (e: MouseEvent<HTMLElement>, kind: MenuKind, pos: CellPos) => {
    if (readOnly) return;
    e.preventDefault();
    const next = menuSelection(kind, pos, rect, size);
    if (next) setRange(next);
    setMenu({ x: e.clientX, y: e.clientY, kind });
  };

  const startResize = (e: PointerEvent<HTMLElement>, column: number) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = widths[column] ?? e.currentTarget.parentElement?.getBoundingClientRect().width ?? DEFAULT_COLUMN_WIDTH;
    const move = (ev: globalThis.PointerEvent) => setWidths((w) => withColumnWidth(w, column, startWidth + ev.clientX - startX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const hasWidths = Object.keys(widths).length > 0;
  const widthOf = (c: number) => widths[c] ?? DEFAULT_COLUMN_WIDTH;

  const onCellKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || !shownRange || !table) return;
    const action = sheetKeyAction(e, shownRange, size);
    if (!action) return;
    e.preventDefault();
    switch (action.type) {
      case "select":
        select(action.range);
        break;
      case "edit":
        startEdit(bodyTarget(shownRange.focus));
        break;
      case "clear":
        applyRange(clearRect);
        break;
      case "fillDown":
        applyRange(fillDownRect);
        break;
      case "exit":
        // Escape collapses a range to its active cell.
        select({ anchor: shownRange.focus, focus: shownRange.focus });
        break;
    }
  };

  const onCellClick = (e: MouseEvent<HTMLElement>, pos: CellPos) => {
    if ((e.target as HTMLElement).closest("textarea")) return;
    select(rangeAfterClick(shownRange, pos, e.shiftKey));
  };

  const onEditorCommit = (move: CommitMove, pos: CellPos) => {
    if (!commitEdit() || move === "stay") return;
    const latest = useDocumentStore.getState().document.blocks.find((b) => b.id === blockId);
    const latestTable = latest && isCanonicalTable(latest.content) ? latest.content : table;
    const next = positionAfterCommit(
      pos,
      move,
      { rows: latestTable?.rows.length ?? 0, columns: latestTable?.columns.length ?? 0 }
    );
    select({ anchor: next, focus: next });
  };

  if (!block || block.type !== "table") return null;
  if (!table) {
    return (
      <div className="sheet sheet--readonly">
        <p className="sheet__notice" role="status">
          This table is not in the standard format, so it is shown read-only and nothing is changed.
        </p>
      </div>
    );
  }

  const activeCell = shownRange?.focus ?? { row: 0, column: 0 };
  const isEditingCell = (pos: CellPos) =>
    activeEdit?.target.kind === "cell" && activeEdit.target.row === pos.row && activeEdit.target.column === pos.column;
  const isEditingHeader = (column: number) =>
    activeEdit?.target.kind === "header" && activeEdit.target.column === column;

  const headerKeyDown = (e: KeyboardEvent<HTMLElement>, column: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit({ kind: "header", blockId, column, rows: size.rows, columns: size.columns });
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = column + (e.key === "ArrowLeft" ? -1 : 1);
      if (next >= 0 && next < size.columns) requestFocus(headerSelector(blockId, next));
    } else if (e.key === "ArrowDown" && size.rows > 0) {
      e.preventDefault();
      select({ anchor: { row: 0, column }, focus: { row: 0, column } });
    }
  };

  return (
    <div className="sheet" data-sheet={blockId} onCopy={onCopy} onCut={onCut} onPaste={onPaste}>
      <div className="graph-toolbar sheet__toolbar" role="toolbar" aria-label="Sheet tools">
        <div className="sheet__tools" role="group" aria-label="Rows">
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly} onClick={insertRowAbove}>
            Insert row above
          </button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly} onClick={insertRowBelow}>
            Insert row below
          </button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly || !rect} onClick={deleteRows}>
            Delete row(s)
          </button>
        </div>
        <div className="sheet__tools" role="group" aria-label="Columns">
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly} onClick={insertColumnLeft}>
            Insert column left
          </button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly} onClick={insertColumnRight}>
            Insert column right
          </button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly || !rect} onClick={deleteColumns}>
            Delete column(s)
          </button>
        </div>
        <button type="button" className="btn btn--ghost btn--sm sheet__export" onClick={exportCsv}>
          Export CSV
        </button>
      </div>
      {notice && (
        <p className="sheet__notice sheet__notice--error" role="alert">
          {notice}
        </p>
      )}
      {menu && (
        <div className="sheet__menu" role="menu" style={{ left: menu.x, top: menu.y }} onKeyDown={(e) => e.key === "Escape" && setMenu(null)}>
          {(menu.kind === "row" || menu.kind === "cell") && (
            <>
              <button type="button" role="menuitem" onClick={insertRowAbove}>Insert row above</button>
              <button type="button" role="menuitem" onClick={insertRowBelow}>Insert row below</button>
              <button type="button" role="menuitem" onClick={deleteRows}>Delete row(s)</button>
            </>
          )}
          {(menu.kind === "column" || menu.kind === "cell") && (
            <>
              <button type="button" role="menuitem" onClick={insertColumnLeft}>Insert column left</button>
              <button type="button" role="menuitem" onClick={insertColumnRight}>Insert column right</button>
              <button type="button" role="menuitem" onClick={deleteColumns}>Delete column(s)</button>
            </>
          )}
        </div>
      )}
      <div className="sheet__scroll">
        <table
          className="sheet__table"
          role="grid"
          aria-label="Sheet"
          aria-readonly={readOnly}
          aria-multiselectable="true"
          style={
            hasWidths
              ? {
                  tableLayout: "fixed",
                  width: ROW_NUMBER_WIDTH + table.columns.reduce((sum, _, c) => sum + widthOf(c), 0),
                }
              : undefined
          }
        >
          {hasWidths && (
            <colgroup>
              <col style={{ width: ROW_NUMBER_WIDTH }} />
              {table.columns.map((_, c) => (
                <col key={c} style={{ width: widthOf(c) }} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr className="sheet__letters">
              <th className="sheet__corner" aria-hidden="true" />
              {table.columns.map((_, c) => (
                <th
                  key={c}
                  scope="col"
                  className="sheet__letter"
                  onContextMenu={(e) => openMenu(e, "column", { row: 0, column: c })}
                  onClick={() => {
                    const next = selectColumn(c, size);
                    if (next) setRange(next);
                  }}
                >
                  {columnLetters(c)}
                  <span
                    className="sheet__resize"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize column ${columnLetters(c)}`}
                    onPointerDown={(e) => startResize(e, c)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={() => setWidths((w) => withColumnWidth(w, c, null))}
                  />
                </th>
              ))}
            </tr>
            <tr className="sheet__header">
              <th className="sheet__corner" aria-hidden="true" />
              {table.columns.map((name, c) => (
                <th
                  key={c}
                  scope="col"
                  role="columnheader"
                  className={`sheet__cell sheet__cell--header${isEditingHeader(c) ? " sheet__cell--editing" : ""}`}
                  data-sheet-header={`${blockId}:${c}`}
                  tabIndex={shownRange === null && c === 0 ? 0 : -1}
                  onKeyDown={(e) => headerKeyDown(e, c)}
                  onDoubleClick={() =>
                    startEdit({ kind: "header", blockId, column: c, rows: size.rows, columns: size.columns })
                  }
                >
                  {isEditingHeader(c) && activeEdit ? (
                    <CellEditor
                      value={activeEdit.value}
                      label={`Column ${columnLetters(c)} header`}
                      singleLine
                      readOnly={readOnly}
                      onChange={changeEdit}
                      onCommit={(move) => {
                        if (!commitEdit()) return;
                        if (move === "down" && size.rows > 0) select({ anchor: { row: 0, column: c }, focus: { row: 0, column: c } });
                        else requestFocus(headerSelector(blockId, c));
                      }}
                      onCancel={() => {
                        cancelEdit();
                        requestFocus(headerSelector(blockId, c));
                      }}
                    />
                  ) : (
                    <span className={`grid-table__value${name === "" ? " grid-table__value--empty" : ""}`}>
                      {name === "" ? "(no header)" : renderInlineText(name)}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.length === 0 && (
              <tr>
                <td className="sheet__empty" colSpan={table.columns.length + 1}>
                  No rows yet.
                </td>
              </tr>
            )}
            {table.rows.map((cells, r) => (
              <tr key={r}>
                <th
                  scope="row"
                  className="sheet__row-number"
                  onContextMenu={(e) => openMenu(e, "row", { row: r, column: 0 })}
                  onClick={() => {
                    const next = selectRow(r, size);
                    if (next) setRange(next);
                  }}
                >
                  {r + 1}
                  {rowHead ? (
                    <span className="sheet__row-head" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
                      {rowHead(r)}
                    </span>
                  ) : null}
                </th>
                {cells.map((value, c) => {
                  const pos = { row: r, column: c };
                  const inRange = rect !== null && rectContains(rect, pos);
                  const isActive = shownRange !== null && shownRange.focus.row === r && shownRange.focus.column === c;
                  const editing = isEditingCell(pos);
                  return (
                    <td
                      key={c}
                      role="gridcell"
                      data-sheet-cell={`${blockId}:${r}:${c}`}
                      aria-selected={inRange}
                      tabIndex={shownRange === null ? (r === 0 && c === 0 ? 0 : -1) : activeCell.row === r && activeCell.column === c ? 0 : -1}
                      className={`sheet__cell${inRange ? " sheet__cell--selected" : ""}${isActive ? " sheet__cell--active" : ""}${editing ? " sheet__cell--editing" : ""}`}
                      onKeyDown={onCellKeyDown}
                      onFocus={(e) => {
                        if (e.target === e.currentTarget && range === null) setRange({ anchor: pos, focus: pos });
                      }}
                      onClick={(e) => onCellClick(e, pos)}
                      onContextMenu={(e) => openMenu(e, "cell", pos)}
                      onDoubleClick={() => startEdit(bodyTarget(pos))}
                    >
                      {editing && activeEdit ? (
                        <CellEditor
                          value={activeEdit.value}
                          label={`${columnLetters(c)}${r + 1}`}
                          readOnly={readOnly}
                          onChange={changeEdit}
                          onCommit={(move) => onEditorCommit(move, pos)}
                          onCancel={() => {
                            cancelEdit();
                            requestFocus(cellSelector(blockId, pos));
                          }}
                        />
                      ) : (
                        <span className={`grid-table__value${value === "" ? " grid-table__value--empty" : ""}`}>{renderInlineText(value)}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="graph-hint-footer sheet__hint">
        Click or Shift+click / Shift+arrows: select · Enter / F2 / double-click: edit · Delete: clear · Ctrl+D: fill down · Ctrl+C / X / V: copy, cut, paste ·
        Tab / Enter: move · Esc: cancel
      </p>
    </div>
  );
}
