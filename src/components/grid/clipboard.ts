/**
 * Spreadsheet clipboard (T7.1, design §10.1, NR9.3, NR3.5). Pure: no React, no store.
 *
 * Format: tab-separated text as written by Excel and Google Sheets. A cell holding a tab, a line
 * break or a double quote is wrapped in double quotes, with inner quotes doubled. Rows end with a
 * line break and the final row also does (Excel and Sheets both add it), so one trailing line
 * break is never read as an extra empty row.
 *
 * Paste growth reuses `insertRow` / `insertColumn` from tableUtils, so `rowKeys` stay aligned, new
 * rows get fresh keys, and unknown fields on the table (caption, origin, rowRefs, ...) are kept.
 */
import {
  insertColumn,
  insertRow,
  isCanonicalTable,
  setCell,
  TableOperationError,
  type CanonicalTable,
} from "../../core/document/tableUtils";
import { rangeSize, type CellPos, type GridSize, type Rect } from "./rangeModel";

// ---------------------------------------------------------------------------
// TSV
// ---------------------------------------------------------------------------

/**
 * Parse tab-separated text into rows of cells. Rows may be ragged. Accepts LF, CRLF and CR line
 * ends. A quote only opens a quoted cell at the start of a cell. Quoted cells may contain tabs
 * and line breaks (kept exactly as written). An unterminated quote takes the rest of the text.
 * Always returns at least one row (empty text is one empty cell).
 */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let rowStarted = false;
  let atFieldStart = true;
  let i = 0;
  const n = text.length;

  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    rowStarted = false;
  };

  while (i < n) {
    const ch = text[i];
    if (ch === '"' && atFieldStart) {
      // Opening quote at the start of a cell.
      rowStarted = true;
      atFieldStart = false;
      i += 1;
      for (;;) {
        if (i >= n) break;
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        field += text[i];
        i += 1;
      }
      continue;
    }
    if (ch === "\t") {
      rowStarted = true;
      endField();
      atFieldStart = true;
      i += 1;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      i += 1;
      endRow();
      atFieldStart = true;
    } else {
      rowStarted = true;
      atFieldStart = false;
      field += ch;
      i += 1;
    }
  }
  if (rowStarted || rows.length === 0) endRow();
  return rows;
}

function quoteCell(value: string): string {
  return /[\t\r\n"]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Serialize rows as tab-separated text, one line break after every row (including the last), as
 * Excel and Sheets do. `eol` defaults to "\n".
 */
export function serializeTsv(rows: readonly (readonly string[])[], eol = "\n"): string {
  return rows.map((cells) => cells.map(quoteCell).join("\t") + eol).join("");
}

/** The cells of a rect as a matrix of strings (for copy and cut). Rect must lie inside the table. */
export function rectToMatrix(table: CanonicalTable, rect: Rect): string[][] {
  const out: string[][] = [];
  for (let r = rect.top; r <= rect.bottom; r++) {
    const cells: string[] = [];
    for (let c = rect.left; c <= rect.right; c++) cells.push(table.rows[r]?.[c] ?? "");
    out.push(cells);
  }
  return out;
}

/** Copy: the rect as clipboard text. */
export function copyRectAsTsv(table: CanonicalTable, rect: Rect, eol = "\n"): string {
  return serializeTsv(rectToMatrix(table, rect), eol);
}

// ---------------------------------------------------------------------------
// Paste: growth plan and application
// ---------------------------------------------------------------------------

export type CellWrite = { row: number; column: number; value: string };

export type PastePlan = {
  /** Rows to append at the end of the table (each through insertRow). */
  addRows: number;
  /** Columns to append at the end of the table (each through insertColumn). */
  addColumns: number;
  /** The table size after growth. */
  size: GridSize;
  /** Every cell to write, in row-major order, in post-growth coordinates. */
  writes: CellWrite[];
  /** The area the paste covers, in post-growth coordinates. Null when nothing is pasted. */
  area: Rect | null;
};

export type PlanPasteOptions = {
  /**
   * The current selection. When the pasted data is a single cell and the selection is larger,
   * the value fills the whole selection (spreadsheet behaviour). Otherwise the paste starts at
   * the anchor and the selection size is ignored.
   */
  selection?: Rect;
};

/**
 * Work out what a paste does, without changing anything. Cells the data does not provide (short
 * rows in ragged data) are left as they are. Never shrinks. Throws when the anchor is not a
 * valid starting cell.
 */
export function planPaste(
  size: GridSize,
  anchor: CellPos,
  data: readonly (readonly string[])[],
  options: PlanPasteOptions = {}
): PastePlan {
  if (!Number.isInteger(anchor.row) || !Number.isInteger(anchor.column) || anchor.row < 0 || anchor.column < 0) {
    throw new TableOperationError("The paste position is not a valid cell.");
  }
  if (size.columns < 1 || anchor.column >= size.columns || anchor.row > size.rows) {
    throw new TableOperationError("The paste position is outside the table.");
  }

  const dataRows = data.length;
  const dataWidth = data.reduce((max, cells) => Math.max(max, cells.length), 0);
  if (dataRows === 0 || dataWidth === 0) {
    return { addRows: 0, addColumns: 0, size: { ...size }, writes: [], area: null };
  }

  const writes: CellWrite[] = [];
  let top = anchor.row;
  let left = anchor.column;
  let bottom: number;
  let right: number;

  const sel = options.selection;
  if (sel && dataRows === 1 && dataWidth === 1 && data[0].length === 1 && rangeSize(sel).rows * rangeSize(sel).columns > 1) {
    ({ top, left, bottom, right } = sel);
    for (let r = top; r <= bottom; r++) {
      for (let c = left; c <= right; c++) writes.push({ row: r, column: c, value: data[0][0] });
    }
  } else {
    bottom = top + dataRows - 1;
    right = left + dataWidth - 1;
    for (let r = 0; r < dataRows; r++) {
      for (let c = 0; c < data[r].length; c++) {
        writes.push({ row: top + r, column: left + c, value: data[r][c] });
      }
    }
  }

  const rows = Math.max(size.rows, bottom + 1);
  const columns = Math.max(size.columns, right + 1);
  return {
    addRows: rows - size.rows,
    addColumns: columns - size.columns,
    size: { rows, columns },
    writes,
    area: { top, left, bottom, right },
  };
}

/**
 * Apply a plan to a canonical table. Columns grow first (named "Column n"), then rows (through
 * insertRow, so rowKeys stay aligned and new rows get fresh keys), then the cells are written.
 * Every other field on the table is preserved. Throws when the table is not canonical or the
 * plan does not fit it.
 */
export function applyPastePlan(table: CanonicalTable, plan: PastePlan): CanonicalTable {
  if (!isCanonicalTable(table)) throw new TableOperationError("The table is not in the standard format.");
  let next = table;
  for (let i = 0; i < plan.addColumns; i++) next = insertColumn(next, next.columns.length);
  for (let i = 0; i < plan.addRows; i++) next = insertRow(next, next.rows.length);
  for (const { row, column, value } of plan.writes) {
    if (next.rows[row]?.[column] !== value) next = setCell(next, row, column, value);
  }
  return next;
}

/** Plan and apply a paste of parsed data at an anchor. */
export function pasteIntoTable(
  table: CanonicalTable,
  anchor: CellPos,
  data: readonly (readonly string[])[],
  options: PlanPasteOptions = {}
): { table: CanonicalTable; plan: PastePlan } {
  const plan = planPaste({ rows: table.rows.length, columns: table.columns.length }, anchor, data, options);
  return { table: applyPastePlan(table, plan), plan };
}
