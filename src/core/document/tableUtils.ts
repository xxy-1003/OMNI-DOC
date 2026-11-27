/**
 * Table content utilities (Person 2 — Grid editor).
 *
 * Canonical table content (stored in a `table` block's `content`):
 *
 *   { columns: string[], rows: string[][] }
 *
 * - `columns` are the headers, in order; there is at least one column.
 * - every row has exactly `columns.length` cells; an empty cell is "".
 * - any other keys on the content object (e.g. a caption added by AI) are
 *   preserved untouched by every operation in this module.
 * - `rowKeys` (optional) gives each row a stable identity so that a derived table can remember
 *   which source each row came from. It is kept in step by insertRow and deleteRow. When it does
 *   not line up with the rows (for example after an AI rewrite of the table), every row counts as
 *   unlinked and nothing is guessed: the keys are then left exactly as they are.
 *
 * The shared schema only requires table content to be an object, so tables
 * in other shapes can exist (AI output, older documents). They are never
 * rewritten implicitly: `normalizeTable` only *proposes* a canonical version
 * plus a description of what would change, and the UI applies it only after
 * explicit confirmation.
 */

export type CanonicalTable = {
  columns: string[];
  rows: string[][];
  [extra: string]: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** Strict check: content is already in the canonical, consistent shape. */
export function isCanonicalTable(content: unknown): content is CanonicalTable {
  if (!isRecord(content)) return false;
  const { columns, rows } = content;
  if (!isStringArray(columns) || columns.length === 0) return false;
  if (!Array.isArray(rows)) return false;
  return rows.every((row) => isStringArray(row) && row.length === columns.length);
}

/** The row keys, when there is exactly one per row. Otherwise null: the rows are unlinked. */
export function alignedRowKeys(table: { rows: unknown[]; rowKeys?: unknown }): string[] | null {
  const keys = table.rowKeys;
  if (!Array.isArray(keys) || keys.length !== table.rows.length) return null;
  return keys.every((k) => typeof k === "string" && k !== "") && new Set(keys).size === keys.length ? (keys as string[]) : null;
}

/** The key of one row, or null when the table has no aligned keys. */
export function rowKeyAt(table: { rows: unknown[]; rowKeys?: unknown }, index: number): string | null {
  return alignedRowKeys(table)?.[index] ?? null;
}

let rowKeyCounter = 0;

/**
 * A key that is unique across time, not only among the rows present now. A key that was used
 * and later deleted must never come back for a new row, or a stale origin.rowRefs entry would
 * link the new row to an old source. Keys are 'r' + random hex + a per-session counter.
 * Existing keys (r1, r2, ...) stay valid and are never changed.
 */
export function newRowKey(existing: readonly string[]): string {
  const used = new Set(existing);
  let key: string;
  do {
    rowKeyCounter += 1;
    let random: string;
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
      random = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    } else {
      random = Math.random().toString(16).slice(2, 10) + Date.now().toString(16);
    }
    key = `r${random}${rowKeyCounter.toString(36)}`;
  } while (used.has(key));
  return key;
}

export function createTable(columnCount = 3, rowCount = 2): CanonicalTable {
  const columns = Array.from({ length: Math.max(1, columnCount) }, (_, i) => `Column ${i + 1}`);
  const rows = Array.from({ length: Math.max(0, rowCount) }, () => columns.map(() => ""));
  return { columns, rows };
}

export function tableDimensions(table: CanonicalTable): { rows: number; columns: number } {
  return { rows: table.rows.length, columns: table.columns.length };
}

// ---------------------------------------------------------------------------
// Normalisation (proposal only — never applied without confirmation)
// ---------------------------------------------------------------------------

export type NormalizeResult =
  | { ok: true; table: CanonicalTable; changes: string[] }
  | { ok: false; reason: string };

type Scalar = string | number | boolean | null | undefined;

const isScalar = (value: unknown): value is Scalar =>
  value === null ||
  value === undefined ||
  ["string", "number", "boolean"].includes(typeof value);

/**
 * Propose a canonical version of table content.
 *
 * Recognised shapes (keys not used for the table are kept as-is):
 *   { columns | headers: string[], rows | data: Scalar[][] }   (may be ragged)
 *   { rows | data: Record<string, Scalar>[] }                   (array of objects)
 *   { columns | headers: string[], rows | data: Record<string, Scalar>[] }
 *
 * `changes` lists every transformation in plain language so the user can
 * decide. Shapes that can't be converted without losing data (nested
 * objects/arrays in cells, unknown structure) are rejected.
 */
export function normalizeTable(content: unknown): NormalizeResult {
  if (isCanonicalTable(content)) return { ok: true, table: content, changes: [] };
  if (!isRecord(content)) {
    return { ok: false, reason: "Table content is not an object." };
  }

  const headerKey = "columns" in content ? "columns" : "headers" in content ? "headers" : null;
  const rowKey = "rows" in content ? "rows" : "data" in content ? "data" : null;

  if (!rowKey) {
    return { ok: false, reason: "No rows were found (expected a `rows` or `data` list)." };
  }

  const rawRows = content[rowKey];
  const rawHeaders = headerKey ? content[headerKey] : undefined;

  if (!Array.isArray(rawRows)) {
    return { ok: false, reason: `\`${rowKey}\` is not a list.` };
  }
  if (rawHeaders !== undefined && !(Array.isArray(rawHeaders) && rawHeaders.every(isScalar))) {
    return { ok: false, reason: `\`${headerKey}\` must be a list of plain values.` };
  }

  const changes: string[] = [];
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(content)) {
    if (key !== headerKey && key !== rowKey) extras[key] = value;
  }
  if (headerKey === "headers") changes.push("`headers` will be stored as `columns`.");
  if (rowKey === "data") changes.push("`data` will be stored as `rows`.");

  let converted = 0;
  let emptied = 0;
  const toText = (value: Scalar): string => {
    if (typeof value === "string") return value;
    if (value === null || value === undefined) {
      emptied += 1;
      return "";
    }
    converted += 1;
    return String(value);
  };

  let columns = (rawHeaders as Scalar[] | undefined)?.map(toText) ?? [];
  let rows: string[][];

  const objectRows = rawRows.length > 0 && rawRows.every(isRecord);
  if (objectRows) {
    // Array of objects: keys become columns (declared headers first).
    const keys = [...columns];
    for (const row of rawRows as Record<string, unknown>[]) {
      for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
    }
    for (const row of rawRows as Record<string, unknown>[]) {
      if (!Object.values(row).every(isScalar)) {
        return { ok: false, reason: "Some cells contain nested data that can't be shown as text." };
      }
    }
    if (keys.length > columns.length) {
      changes.push(`Row fields become columns: ${keys.slice(columns.length).join(", ")}.`);
    }
    columns = keys;
    rows = (rawRows as Record<string, Scalar>[]).map((row) =>
      columns.map((key) => (key in row ? toText(row[key]) : ""))
    );
  } else {
    if (!rawRows.every((row) => Array.isArray(row) && row.every(isScalar))) {
      return { ok: false, reason: "Rows must be lists of plain values or objects." };
    }
    rows = (rawRows as Scalar[][]).map((row) => row.map(toText));
  }

  // Ragged rows: pad, and add columns for overflowing cells — nothing dropped.
  const width = Math.max(columns.length, ...rows.map((row) => row.length), 1);
  if (columns.length < width) {
    const added = width - columns.length;
    for (let i = columns.length; i < width; i++) columns.push(`Column ${i + 1}`);
    changes.push(`${added} column header(s) will be added.`);
  }
  let padded = 0;
  rows = rows.map((row) => {
    if (row.length === width) return row;
    padded += 1;
    return [...row, ...Array(width - row.length).fill("")];
  });
  if (padded > 0) changes.push(`${padded} short row(s) will be padded with empty cells.`);
  if (converted > 0) changes.push(`${converted} number/true-false value(s) will be stored as text.`);
  if (emptied > 0) changes.push(`${emptied} empty (null) value(s) will become empty cells.`);
  if (Object.keys(extras).length > 0) {
    changes.push(`Other fields are kept unchanged: ${Object.keys(extras).join(", ")}.`);
  }

  return { ok: true, table: { ...extras, columns, rows }, changes };
}

// ---------------------------------------------------------------------------
// Validated operations (pure; every result is canonical)
// ---------------------------------------------------------------------------

export class TableOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TableOperationError";
  }
}

function assertCanonical(table: CanonicalTable): void {
  if (!isCanonicalTable(table)) {
    throw new TableOperationError("The table is not in the standard format.");
  }
}

function assertIndex(index: number, size: number, label: string): void {
  if (!Number.isInteger(index) || index < 0 || index >= size) {
    throw new TableOperationError(`${label} ${index} does not exist.`);
  }
}

function assertInsertIndex(index: number, size: number, label: string): void {
  if (!Number.isInteger(index) || index < 0 || index > size) {
    throw new TableOperationError(`Can't insert a ${label} at position ${index}.`);
  }
}

export function setCell(table: CanonicalTable, row: number, column: number, value: string): CanonicalTable {
  assertCanonical(table);
  assertIndex(row, table.rows.length, "Row");
  assertIndex(column, table.columns.length, "Column");
  return {
    ...table,
    rows: table.rows.map((cells, r) =>
      r === row ? cells.map((cell, c) => (c === column ? value : cell)) : cells
    ),
  };
}

export function setHeader(table: CanonicalTable, column: number, value: string): CanonicalTable {
  assertCanonical(table);
  assertIndex(column, table.columns.length, "Column");
  return { ...table, columns: table.columns.map((name, c) => (c === column ? value : name)) };
}

export function insertRow(table: CanonicalTable, index: number): CanonicalTable {
  assertCanonical(table);
  assertInsertIndex(index, table.rows.length, "row");
  const rows = [...table.rows];
  rows.splice(index, 0, table.columns.map(() => ""));
  const keys = alignedRowKeys(table);
  if (!keys) return { ...table, rows };
  const rowKeys = [...keys];
  rowKeys.splice(index, 0, newRowKey(keys));
  return { ...table, rows, rowKeys };
}

export function deleteRow(table: CanonicalTable, index: number): CanonicalTable {
  assertCanonical(table);
  assertIndex(index, table.rows.length, "Row");
  const keys = alignedRowKeys(table);
  return {
    ...table,
    rows: table.rows.filter((_, r) => r !== index),
    ...(keys ? { rowKeys: keys.filter((_, r) => r !== index) } : {}),
  };
}

export function insertColumn(table: CanonicalTable, index: number, name?: string): CanonicalTable {
  assertCanonical(table);
  assertInsertIndex(index, table.columns.length, "column");
  const header = name ?? nextColumnName(table.columns);
  const columns = [...table.columns];
  columns.splice(index, 0, header);
  return {
    ...table,
    columns,
    rows: table.rows.map((cells) => {
      const next = [...cells];
      next.splice(index, 0, "");
      return next;
    }),
  };
}

export function deleteColumn(table: CanonicalTable, index: number): CanonicalTable {
  assertCanonical(table);
  assertIndex(index, table.columns.length, "Column");
  if (table.columns.length === 1) {
    throw new TableOperationError("A table needs at least one column. Delete the table block instead.");
  }
  return {
    ...table,
    columns: table.columns.filter((_, c) => c !== index),
    rows: table.rows.map((cells) => cells.filter((_, c) => c !== index)),
  };
}

/** True if any cell in the column contains non-whitespace text. */
export function columnHasData(table: CanonicalTable, index: number): boolean {
  return table.rows.some((cells) => (cells[index] ?? "").trim() !== "");
}

/** True if any cell in the row contains non-whitespace text. */
export function rowHasData(table: CanonicalTable, index: number): boolean {
  return (table.rows[index] ?? []).some((cell) => cell.trim() !== "");
}

/** True if the table has any non-empty cell. */
export function tableHasData(table: CanonicalTable): boolean {
  return table.rows.some((_, r) => rowHasData(table, r));
}

function nextColumnName(existing: string[]): string {
  let n = existing.length + 1;
  while (existing.includes(`Column ${n}`)) n += 1;
  return `Column ${n}`;
}
