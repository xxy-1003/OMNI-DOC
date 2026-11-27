/**
 * Spreadsheet paste, structure and export model (T7.4, T7.5, design §10.1, NR9.3, NR9.5).
 * Pure: no React, no store, no DOM. Nothing here writes. The component applies each result through
 * commitGridTableEdit, so every change is one save and one undo step.
 *
 * Every table function builds on tableUtils (insertRow, deleteRow, insertColumn, deleteColumn), so
 * `rowKeys` stay aligned, new rows get fresh keys, and unknown fields (caption, origin, rowRefs,
 * ...) are kept. A derived table (origin present) keeps its rowKeys and rowRefs: an inserted row
 * has no rowRef, so it counts as unlinked; a deleted row leaves its rowRef entry unused. Changing
 * the column count is allowed, and derivedRows.ts then reports the mapping as broken. Nothing is
 * refreshed here.
 */
import {
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  TableOperationError,
  type CanonicalTable,
} from "../../core/document/tableUtils";
import { applyPastePlan, planPaste, type PastePlan } from "./clipboard";
import type { CellPos, GridSize, Rect } from "./rangeModel";

/** Largest paste, in cells of pasted data. Larger input is refused before anything is written. */
export const MAX_PASTE_CELLS = 10_000;
/** Largest sheet a paste or an insert may produce. */
export const MAX_SHEET_ROWS = 1_000;
export const MAX_SHEET_COLUMNS = 100;

// ---------------------------------------------------------------------------
// Paste
// ---------------------------------------------------------------------------

/**
 * Plan a paste and enforce the caps. Throws a TableOperationError with a message for the user when
 * the data or the resulting sheet is too large. Nothing is changed either way.
 */
export function planCheckedPaste(
  size: GridSize,
  anchor: CellPos,
  data: readonly (readonly string[])[],
  selection?: Rect
): PastePlan {
  const cells = data.reduce((sum, row) => sum + row.length, 0);
  if (cells > MAX_PASTE_CELLS) {
    throw new TableOperationError(
      `That paste has ${cells} cells. The most that can be pasted at once is ${MAX_PASTE_CELLS}, so nothing was pasted.`
    );
  }
  const plan = planPaste(size, anchor, data, { selection });
  if (plan.size.rows > MAX_SHEET_ROWS || plan.size.columns > MAX_SHEET_COLUMNS) {
    throw new TableOperationError(
      `That paste would make the sheet larger than ${MAX_SHEET_ROWS} rows by ${MAX_SHEET_COLUMNS} columns, so nothing was pasted.`
    );
  }
  return plan;
}

/** The table after the plan, or null when nothing would change (so no write happens). */
export function applyCheckedPaste(table: CanonicalTable, plan: PastePlan): CanonicalTable | null {
  if (plan.writes.length === 0) return null;
  const next = applyPastePlan(table, plan);
  return next === table ? null : next;
}

// ---------------------------------------------------------------------------
// Insert and delete rows and columns
// ---------------------------------------------------------------------------

function assertRowsFit(table: CanonicalTable, add: number): void {
  if (table.rows.length + add > MAX_SHEET_ROWS) {
    throw new TableOperationError(`A sheet can have at most ${MAX_SHEET_ROWS} rows.`);
  }
}

function assertColumnsFit(table: CanonicalTable, add: number): void {
  if (table.columns.length + add > MAX_SHEET_COLUMNS) {
    throw new TableOperationError(`A sheet can have at most ${MAX_SHEET_COLUMNS} columns.`);
  }
}

/** Insert `count` empty rows before `index` (index = rows.length appends). */
export function insertRowsAt(table: CanonicalTable, index: number, count = 1): CanonicalTable {
  assertRowsFit(table, count);
  let next = table;
  for (let i = 0; i < count; i++) next = insertRow(next, index);
  return next;
}

/** Delete rows top..bottom (inclusive). Deleting every row is allowed: a sheet may have no rows. */
export function deleteRowsRange(table: CanonicalTable, top: number, bottom: number): CanonicalTable {
  if (top < 0 || bottom < top || bottom >= table.rows.length) {
    throw new TableOperationError("Those rows do not exist.");
  }
  let next = table;
  for (let r = bottom; r >= top; r--) next = deleteRow(next, r);
  return next;
}

/** Insert `count` columns before `index` (index = columns.length appends). */
export function insertColumnsAt(table: CanonicalTable, index: number, count = 1): CanonicalTable {
  assertColumnsFit(table, count);
  let next = table;
  for (let i = 0; i < count; i++) next = insertColumn(next, index);
  return next;
}

/** Delete columns left..right (inclusive). A sheet always keeps at least one column. */
export function deleteColumnsRange(table: CanonicalTable, left: number, right: number): CanonicalTable {
  if (left < 0 || right < left || right >= table.columns.length) {
    throw new TableOperationError("Those columns do not exist.");
  }
  if (right - left + 1 >= table.columns.length) {
    throw new TableOperationError("A sheet needs at least one column. Delete the sheet instead.");
  }
  let next = table;
  for (let c = right; c >= left; c--) next = deleteColumn(next, c);
  return next;
}

// ---------------------------------------------------------------------------
// Column widths (UI state only, never written to the document)
// ---------------------------------------------------------------------------

export type ColumnWidths = Record<number, number>;

export const MIN_COLUMN_WIDTH = 48;
export const MAX_COLUMN_WIDTH = 640;

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) return MIN_COLUMN_WIDTH;
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
}

/** Set one width (clamped). A null width resets the column to its default. */
export function withColumnWidth(widths: ColumnWidths, column: number, width: number | null): ColumnWidths {
  const next = { ...widths };
  if (width === null) delete next[column];
  else next[column] = clampColumnWidth(width);
  return next;
}

/** Widths after `count` columns were inserted at `index`: later columns keep their widths. */
export function widthsAfterInsert(widths: ColumnWidths, index: number, count: number): ColumnWidths {
  const next: ColumnWidths = {};
  for (const [key, w] of Object.entries(widths)) {
    const c = Number(key);
    next[c >= index ? c + count : c] = w;
  }
  return next;
}

/** Widths after columns left..right were deleted. */
export function widthsAfterDelete(widths: ColumnWidths, left: number, right: number): ColumnWidths {
  const removed = right - left + 1;
  const next: ColumnWidths = {};
  for (const [key, w] of Object.entries(widths)) {
    const c = Number(key);
    if (c < left) next[c] = w;
    else if (c > right) next[c - removed] = w;
  }
  return next;
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

const csvCell = (value: string): string => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/**
 * The sheet as CSV (RFC 4180): the header row, then the rows, each ended by CRLF. A cell with a
 * comma, quote or line break is quoted with inner quotes doubled. Pure: the document is not read
 * or changed.
 */
export function tableToCsv(table: CanonicalTable): string {
  return [table.columns, ...table.rows].map((cells) => cells.map(csvCell).join(",") + "\r\n").join("");
}

/** A safe download file name for a sheet. */
export function csvFileName(title: string | null | undefined): string {
  const base = Array.from(title ?? "", (ch) => (ch.charCodeAt(0) < 32 ? " " : ch))
    .join("")
    .replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${base || "sheet"}.csv`;
}
