/**
 * Person 2 — Grid editor: pure model tests.
 *
 * Covers: canonical table detection, normalisation without data loss,
 * invalid row/column operations, preservation of extra table fields, and
 * the block ↔ Grid cell mapping (lossless list round trip, read-only cases).
 */
import { describe, it, expect } from "vitest";

import type { ContentBlock } from "../core/document";
import {
  TableOperationError,
  columnHasData,
  createTable,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  isCanonicalTable,
  normalizeTable,
  rowHasData,
  setCell,
  setHeader,
  tableHasData,
  type CanonicalTable,
} from "../core/document/tableUtils";
import { blockEditText, gridContentKind, parseBlockEditText } from "../components/grid/gridModel";
import { moveInTable } from "../components/grid/tableNavigation";

const t = (): CanonicalTable => ({
  columns: ["Mode", "Owner"],
  rows: [
    ["Text", "P2"],
    ["Grid", ""],
  ],
});

// ---------------------------------------------------------------------------
// Canonical detection
// ---------------------------------------------------------------------------

describe("isCanonicalTable", () => {
  it("accepts the standard shape (with or without rows, with extra keys)", () => {
    expect(isCanonicalTable(t())).toBe(true);
    expect(isCanonicalTable({ columns: ["A"], rows: [] })).toBe(true);
    expect(isCanonicalTable({ ...t(), caption: "x" })).toBe(true);
  });

  it.each([
    ["ragged row", { columns: ["A", "B"], rows: [["1"]] }],
    ["non-string cell", { columns: ["A"], rows: [[1]] }],
    ["no columns", { columns: [], rows: [] }],
    ["headers/data", { headers: ["A"], data: [["1"]] }],
    ["array", [["A"]]],
    ["string", "A,B"],
    ["null", null],
  ])("rejects %s", (_label, content) => {
    expect(isCanonicalTable(content)).toBe(false);
  });

  it("createTable produces a canonical, empty table", () => {
    const table = createTable();
    expect(isCanonicalTable(table)).toBe(true);
    expect(table).toEqual({ columns: ["Column 1", "Column 2", "Column 3"], rows: [["", "", ""], ["", "", ""]] });
    expect(tableHasData(table)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

describe("normalizeTable (proposal only, no data loss)", () => {
  it("returns canonical tables unchanged with no changes listed", () => {
    const table = t();
    const result = normalizeTable(table);
    expect(result).toEqual({ ok: true, table, changes: [] });
  });

  it("headers/data with numbers and null: every value kept as text", () => {
    const result = normalizeTable({ headers: ["A", "B"], data: [[1, null], [true, "x"]] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.table).toEqual({ columns: ["A", "B"], rows: [["1", ""], ["true", "x"]] });
    expect(result.changes.join(" ")).toMatch(/headers.*columns/);
    expect(result.changes.join(" ")).toMatch(/data.*rows/);
    expect(result.changes.join(" ")).toMatch(/2 number\/true-false/);
    expect(result.changes.join(" ")).toMatch(/1 empty \(null\)/);
  });

  it("ragged rows: short rows padded, long rows get new columns (nothing dropped)", () => {
    const result = normalizeTable({ columns: ["A"], rows: [["1", "2", "3"], []] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.table.columns).toEqual(["A", "Column 2", "Column 3"]);
    expect(result.table.rows).toEqual([["1", "2", "3"], ["", "", ""]]);
    expect(isCanonicalTable(result.table)).toBe(true);
  });

  it("array of objects: keys become columns, missing fields empty", () => {
    const result = normalizeTable({ rows: [{ name: "a", n: 1 }, { name: "b", extra: "z" }] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.table.columns).toEqual(["name", "n", "extra"]);
    expect(result.table.rows).toEqual([["a", "1", ""], ["b", "", "z"]]);
  });

  it("keeps unrelated fields", () => {
    const result = normalizeTable({ caption: "Q3", headers: ["A"], data: [["1"]] });
    expect(result.ok && result.table).toEqual({ caption: "Q3", columns: ["A"], rows: [["1"]] });
  });

  it.each([
    ["nested object cells", { columns: ["A"], rows: [[{ deep: 1 }]] }],
    ["nested values in object rows", { rows: [{ a: { deep: 1 } }] }],
    ["no rows", { columns: ["A"] }],
    ["rows not a list", { rows: "1,2" }],
    ["headers with objects", { headers: [{}], rows: [] }],
    ["not an object", ["a"]],
  ])("refuses %s (can't convert without losing data)", (_label, content) => {
    expect(normalizeTable(content).ok).toBe(false);
  });

  it("never mutates the input", () => {
    const input = { headers: ["A"], data: [[1]] };
    const copy = structuredClone(input);
    normalizeTable(input);
    expect(input).toEqual(copy);
  });
});

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

describe("table operations", () => {
  it("setCell / setHeader change exactly one value", () => {
    expect(setCell(t(), 1, 1, "P3").rows).toEqual([["Text", "P2"], ["Grid", "P3"]]);
    expect(setHeader(t(), 0, "View").columns).toEqual(["View", "Owner"]);
  });

  it("insertRow / deleteRow keep every row consistent", () => {
    const inserted = insertRow(t(), 1);
    expect(inserted.rows).toEqual([["Text", "P2"], ["", ""], ["Grid", ""]]);
    expect(isCanonicalTable(inserted)).toBe(true);
    expect(deleteRow(inserted, 1).rows).toEqual(t().rows);
    expect(insertRow(t(), 2).rows[2]).toEqual(["", ""]); // at the end
  });

  it("insertColumn / deleteColumn keep every row consistent", () => {
    const inserted = insertColumn(t(), 1);
    expect(inserted.columns).toEqual(["Mode", "Column 3", "Owner"]);
    expect(inserted.rows).toEqual([["Text", "", "P2"], ["Grid", "", ""]]);
    expect(isCanonicalTable(inserted)).toBe(true);
    expect(deleteColumn(inserted, 1)).toEqual(t());
  });

  it("new column names don't collide", () => {
    const table = { columns: ["Column 3", "B"], rows: [] };
    expect(insertColumn(table, 2).columns).toEqual(["Column 3", "B", "Column 4"]);
  });

  it("operations preserve extra fields", () => {
    const table = { ...t(), caption: "keep" };
    for (const next of [
      setCell(table, 0, 0, "x"),
      setHeader(table, 0, "x"),
      insertRow(table, 0),
      deleteRow(table, 0),
      insertColumn(table, 0),
      deleteColumn(table, 0),
    ]) {
      expect(next.caption).toBe("keep");
    }
  });

  it.each([
    ["setCell row out of range", () => setCell(t(), 2, 0, "x")],
    ["setCell column out of range", () => setCell(t(), 0, 2, "x")],
    ["setCell negative", () => setCell(t(), -1, 0, "x")],
    ["setCell fractional", () => setCell(t(), 0.5, 0, "x")],
    ["setHeader out of range", () => setHeader(t(), 5, "x")],
    ["insertRow past end", () => insertRow(t(), 3)],
    ["insertRow negative", () => insertRow(t(), -1)],
    ["deleteRow out of range", () => deleteRow(t(), 2)],
    ["deleteRow on empty table", () => deleteRow({ columns: ["A"], rows: [] }, 0)],
    ["insertColumn past end", () => insertColumn(t(), 3)],
    ["deleteColumn out of range", () => deleteColumn(t(), 2)],
    ["deleteColumn last column", () => deleteColumn({ columns: ["A"], rows: [["1"]] }, 0)],
    ["operation on malformed table", () => setCell({ columns: ["A", "B"], rows: [["1"]] }, 0, 0, "x")],
  ])("rejects %s without changing the table", (_label, op) => {
    const before = JSON.stringify(t());
    expect(op).toThrow(TableOperationError);
    expect(JSON.stringify(t())).toBe(before);
  });

  it("never mutates the input table", () => {
    const table = t();
    const copy = structuredClone(table);
    setCell(table, 0, 0, "x");
    insertRow(table, 0);
    deleteColumn(table, 1);
    expect(table).toEqual(copy);
  });

  it("detects populated rows and columns (whitespace counts as empty)", () => {
    const table = { columns: ["A", "B", "C"], rows: [["x", "  ", ""], ["", "", ""]] };
    expect(columnHasData(table, 0)).toBe(true);
    expect(columnHasData(table, 1)).toBe(false);
    expect(columnHasData(table, 2)).toBe(false);
    expect(rowHasData(table, 0)).toBe(true);
    expect(rowHasData(table, 1)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Keyboard navigation inside a table
// ---------------------------------------------------------------------------

describe("moveInTable", () => {
  const table = t(); // header row -1, rows 0..1, columns 0..1
  it("moves with arrows and stops at the edges", () => {
    expect(moveInTable(table, { row: -1, column: 0 }, "down")).toEqual({ row: 0, column: 0 });
    expect(moveInTable(table, { row: -1, column: 0 }, "up")).toBeNull();
    expect(moveInTable(table, { row: 1, column: 1 }, "down")).toBeNull();
    expect(moveInTable(table, { row: 0, column: 1 }, "right")).toBeNull();
    expect(moveInTable(table, { row: 0, column: 1 }, "left")).toEqual({ row: 0, column: 0 });
  });

  it("Tab order wraps across rows; null at the ends (no keyboard trap)", () => {
    expect(moveInTable(table, { row: -1, column: 1 }, "next")).toEqual({ row: 0, column: 0 });
    expect(moveInTable(table, { row: 0, column: 0 }, "prev")).toEqual({ row: -1, column: 1 });
    expect(moveInTable(table, { row: 1, column: 1 }, "next")).toBeNull();
    expect(moveInTable(table, { row: -1, column: 0 }, "prev")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Block ↔ Grid mapping
// ---------------------------------------------------------------------------

describe("Grid content mapping", () => {
  const b = (type: ContentBlock["type"], content: ContentBlock["content"], extra: Partial<ContentBlock> = {}) =>
    ({ id: "x", type, content, ...extra }) as ContentBlock;

  it("classifies blocks", () => {
    expect(gridContentKind(b("paragraph", "p"))).toBe("text");
    expect(gridContentKind(b("decision", "d"))).toBe("text");
    expect(gridContentKind(b("list", ["a"]))).toBe("list");
    expect(gridContentKind(b("table", t()))).toBe("table");
    expect(gridContentKind(b("table", { headers: ["A"], data: [[1]] }))).toBe("table-convertible");
    expect(gridContentKind(b("table", { anything: true }))).toBe("readonly");
    expect(gridContentKind(b("list", "a\nb"))).toBe("readonly"); // mismatched shape
    expect(gridContentKind(b("paragraph", ["a"]))).toBe("readonly");
    expect(gridContentKind(b("list", ["multi\nline"]))).toBe("readonly");
  });

  it("list round trip keeps blank and whitespace-only items", () => {
    const items = ["first", "", "  ", "last **bold**"];
    const block = b("list", items);
    const text = blockEditText(block)!;
    expect(text).toBe("first\n\n  \nlast **bold**");
    expect(parseBlockEditText(block, text)).toEqual(items);
  });

  it("text round trip is exact; headings stay on one line", () => {
    const para = b("paragraph", "line 1\nline 2");
    expect(parseBlockEditText(para, blockEditText(para)!)).toBe("line 1\nline 2");
    expect(parseBlockEditText(b("heading", "", { level: 2 }), "a\nb")).toBe("a b");
  });

  it("read-only content has no edit text and can't be parsed", () => {
    expect(blockEditText(b("table", t()))).toBeNull();
    expect(blockEditText(b("list", "a\nb"))).toBeNull();
    expect(() => parseBlockEditText(b("table", t()), "x")).toThrow();
  });
});
