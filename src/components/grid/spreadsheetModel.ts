/**
 * Spreadsheet interaction model (T7.3, design §10.1, NR9.2, NR9.3). Pure: no React, no store.
 *
 * Positions are BODY cells (row 0 = first data row), as in rangeModel. This file maps a key press
 * to an action and builds the next table for "clear" and "fill down". Nothing here writes: the
 * component applies the result through gridCommit, so ownership, row keys, freshness and undo
 * behave exactly as for a single cell edit. Every table function keeps unknown fields and
 * `rowKeys` (it only replaces `rows`).
 */
import type { CanonicalTable } from "../../core/document/tableUtils";
import {
  cellRange,
  clampRect,
  extendByArrow,
  rectContains,
  selectAll,
  selectColumn,
  selectRow,
  step,
  type CellPos,
  type CellRange,
  type Direction,
  type GridSize,
  type Rect,
} from "./rangeModel";

export type SheetKeyInput = { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean };

export type SheetKeyAction =
  | { type: "select"; range: CellRange }
  | { type: "edit" }
  | { type: "clear" }
  | { type: "fillDown" }
  | { type: "exit" };

const ARROWS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** Next / previous cell in reading order. Null at the ends, so Tab can leave the sheet. */
export function tabTarget(pos: CellPos, backwards: boolean, size: GridSize): CellPos | null {
  if (size.rows <= 0 || size.columns <= 0) return null;
  if (backwards) {
    if (pos.column > 0) return { row: pos.row, column: pos.column - 1 };
    return pos.row > 0 ? { row: pos.row - 1, column: size.columns - 1 } : null;
  }
  if (pos.column < size.columns - 1) return { row: pos.row, column: pos.column + 1 };
  return pos.row < size.rows - 1 ? { row: pos.row + 1, column: 0 } : null;
}

/** Where the selection goes after an edit is committed with the given move. */
export function positionAfterCommit(pos: CellPos, move: "down" | "next" | "prev" | "stay", size: GridSize): CellPos {
  if (move === "stay") return pos;
  if (move === "down") return step(pos, "down", size);
  return tabTarget(pos, move === "prev", size) ?? pos;
}

/**
 * The action for a key pressed on a focused sheet cell (not in the editor). Null means "not ours":
 * the browser keeps the key (for example Tab leaving the sheet).
 */
export function sheetKeyAction(input: SheetKeyInput, range: CellRange, size: GridSize): SheetKeyAction | null {
  if (size.rows <= 0 || size.columns <= 0) return null;
  const mod = !!(input.ctrlKey || input.metaKey);
  const arrow = ARROWS[input.key];
  if (arrow && !mod && !input.altKey) {
    return {
      type: "select",
      range: input.shiftKey ? extendByArrow(range, arrow, size) : cellRange(step(range.focus, arrow, size)),
    };
  }
  if (input.key === "Tab" && !mod) {
    const next = tabTarget(range.focus, !!input.shiftKey, size);
    return next ? { type: "select", range: cellRange(next) } : null;
  }
  if ((input.key === "Enter" || input.key === "F2") && !mod) return { type: "edit" };
  if (input.key === "Delete" || input.key === "Backspace") return { type: "clear" };
  if (mod && input.key.toLowerCase() === "d") return { type: "fillDown" };
  if (mod && input.key.toLowerCase() === "a") {
    const all = selectAll(size);
    return all ? { type: "select", range: all } : null;
  }
  if (input.key === "Escape") return { type: "exit" };
  return null;
}

/** Click and shift+click: a click selects one cell, shift+click extends from the anchor. */
export function rangeAfterClick(current: CellRange | null, pos: CellPos, shift: boolean): CellRange {
  if (shift && current) return { anchor: { ...current.anchor }, focus: { ...pos } };
  return cellRange(pos);
}

/**
 * Right-click on a row number, a column letter or a cell. Returns the selection to switch to, or
 * null to keep the current one. The current selection is kept only when it is what the click
 * targets: a row menu keeps a selection made of whole rows that includes the clicked row, a column
 * menu keeps whole columns that include the clicked column, a cell menu keeps any rectangle that
 * contains the cell. Otherwise the clicked row / column / cell is selected first, so "Delete
 * column(s)" on column B never deletes the columns of an unrelated row selection.
 */
export function menuSelection(
  kind: "row" | "column" | "cell",
  pos: CellPos,
  current: Rect | null,
  size: GridSize
): CellRange | null {
  if (current) {
    if (kind === "cell" && rectContains(current, pos)) return null;
    if (kind === "row" && current.left === 0 && current.right === size.columns - 1 && pos.row >= current.top && pos.row <= current.bottom) return null;
    if (kind === "column" && current.top === 0 && current.bottom === size.rows - 1 && pos.column >= current.left && pos.column <= current.right) return null;
  }
  if (kind === "row") return selectRow(pos.row, size);
  if (kind === "column") return selectColumn(pos.column, size);
  return cellRange(pos);
}

const bodyRect = (table: CanonicalTable, rect: Rect): Rect | null =>
  clampRect(rect, { rows: table.rows.length, columns: table.columns.length });

/** Empty every cell in the rect. Null when nothing would change. */
export function clearRect(table: CanonicalTable, rect: Rect): CanonicalTable | null {
  const r = bodyRect(table, rect);
  if (!r) return null;
  let changed = false;
  const rows = table.rows.map((cells, row) => {
    if (row < r.top || row > r.bottom) return cells;
    return cells.map((cell, column) => {
      if (column < r.left || column > r.right || cell === "") return cell;
      changed = true;
      return "";
    });
  });
  return changed ? { ...table, rows } : null;
}

/**
 * Ctrl+D. With several rows selected, the top row is copied into the rows below it, inside the
 * selected columns. With one row selected, the row above it is copied (nothing on the first row).
 * Null when nothing would change.
 */
export function fillDownRect(table: CanonicalTable, rect: Rect): CanonicalTable | null {
  const r = bodyRect(table, rect);
  if (!r) return null;
  const single = r.top === r.bottom;
  const sourceRow = single ? r.top - 1 : r.top;
  if (sourceRow < 0) return null;
  const source = table.rows[sourceRow];
  let changed = false;
  const rows = table.rows.map((cells, row) => {
    const inFill = single ? row === r.top : row > r.top && row <= r.bottom;
    if (!inFill) return cells;
    return cells.map((cell, column) => {
      if (column < r.left || column > r.right || cell === source[column]) return cell;
      changed = true;
      return source[column];
    });
  });
  return changed ? { ...table, rows } : null;
}
