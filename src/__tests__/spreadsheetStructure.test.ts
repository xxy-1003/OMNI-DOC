/**
 * T7.4 / T7.5: paste, cut, insert/delete rows and columns, column widths and CSV export
 * (design §10.1, NR9.3, NR9.5). Real store; one commit = one save = one undo step.
 * **Validates: Requirements NR9.3, NR9.5**
 */
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const mockSave = vi.fn(async (doc: OmniDocument): Promise<OmniDocument> => ({ ...doc }));
vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { OmniDocumentSchema } from "../core/document";
import { alignedRowKeys, type CanonicalTable } from "../core/document/tableUtils";
import { copyRectAsTsv, parseTsv } from "../components/grid/clipboard";
import { commitGridTableEdit } from "../components/grid/gridCommit";
import { clearRect } from "../components/grid/spreadsheetModel";
import {
  applyCheckedPaste,
  clampColumnWidth,
  csvFileName,
  deleteColumnsRange,
  deleteRowsRange,
  insertColumnsAt,
  insertRowsAt,
  MAX_COLUMN_WIDTH,
  MAX_PASTE_CELLS,
  MAX_SHEET_ROWS,
  MIN_COLUMN_WIDTH,
  planCheckedPaste,
  tableToCsv,
  widthsAfterDelete,
  widthsAfterInsert,
  withColumnWidth,
} from "../components/grid/spreadsheetStructure";
import { useDocumentStore } from "../store/documentStore";

const makeDoc = (): OmniDocument =>
  OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      {
        id: "t",
        type: "table",
        content: {
          title: "S",
          caption: "keep",
          columns: ["A", "B", "C"],
          rows: [["a1", "b1", "c1"], ["a2", "b2", "c2"], ["a3", "b3", "c3"]],
          rowKeys: ["k1", "k2", "k3"],
          origin: { method: "rule", refs: [] },
        },
      },
    ],
    relationships: [],
    views: {},
  });

const state = () => useDocumentStore.getState();
const table = () => state().document.blocks[0].content as CanonicalTable;
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
const shape = { rows: 3, columns: 3 };
const rect = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });

beforeEach(() => {
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null });
  mockSave.mockClear();
});

describe("paste", () => {
  it("grows rows and columns in ONE write, keeps rowKeys aligned and unknown fields", async () => {
    const plan = planCheckedPaste(shape, { row: 2, column: 2 }, parseTsv("x\ty\nz\tw\n"));
    expect(plan).toMatchObject({ addRows: 1, addColumns: 1 });
    expect(commitGridTableEdit("doc-1", "t", shape, (t) => applyCheckedPaste(t, plan))).toBe("committed");
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(table().columns).toHaveLength(4);
    expect(table().rows).toHaveLength(4);
    expect(table().rows[2]).toEqual(["a3", "b3", "x", "y"]);
    expect(table().rows[3]).toEqual(["", "", "z", "w"]);
    const keys = alignedRowKeys(table());
    expect(keys).toHaveLength(4);
    expect(keys?.slice(0, 3)).toEqual(["k1", "k2", "k3"]);
    expect(new Set(keys).size).toBe(4);
    expect(table().caption).toBe("keep");
    expect(table().origin).toEqual({ method: "rule", refs: [] });
    expect(state().document.blocks[0].id).toBe("t");
  });

  it("a single value fills the whole selection", () => {
    const plan = planCheckedPaste(shape, { row: 0, column: 0 }, [["z"]], rect(0, 0, 1, 1));
    const next = applyCheckedPaste(table(), plan)!;
    expect(next.rows.slice(0, 2).map((r) => r.slice(0, 2))).toEqual([["z", "z"], ["z", "z"]]);
    expect(next.rows[2]).toEqual(["a3", "b3", "c3"]);
  });

  it("pasting what is already there writes nothing", async () => {
    const plan = planCheckedPaste(shape, { row: 0, column: 0 }, [["a1", "b1"]]);
    expect(applyCheckedPaste(table(), plan)).toBeNull();
    expect(commitGridTableEdit("doc-1", "t", shape, (t) => applyCheckedPaste(t, plan))).toBe("unchanged");
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("rejects oversize data with a message and writes nothing", async () => {
    const wide = [Array.from({ length: MAX_PASTE_CELLS + 1 }, () => "x")];
    expect(() => planCheckedPaste(shape, { row: 0, column: 0 }, wide)).toThrow(/nothing was pasted/);
    const tall = Array.from({ length: MAX_SHEET_ROWS + 1 }, () => ["x"]);
    expect(() => planCheckedPaste(shape, { row: 0, column: 0 }, tall)).toThrow(/larger than/);
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
    expect(table().rows).toHaveLength(3);
  });

  it("round trips copy then paste", () => {
    const tsv = copyRectAsTsv(table(), rect(0, 0, 1, 2));
    const plan = planCheckedPaste(shape, { row: 2, column: 0 }, parseTsv(tsv));
    const next = applyCheckedPaste(table(), plan)!;
    expect(next.rows.slice(2, 4)).toEqual([["a1", "b1", "c1"], ["a2", "b2", "c2"]]);
  });
});

describe("cut and copy", () => {
  it("cut = copy text then one clear write", async () => {
    const text = copyRectAsTsv(table(), rect(0, 0, 1, 1));
    expect(text).toBe("a1\tb1\na2\tb2\n");
    commitGridTableEdit("doc-1", "t", shape, (t) => clearRect(t, rect(0, 0, 1, 1)));
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(table().rows.slice(0, 2).map((r) => r.slice(0, 2))).toEqual([["", ""], ["", ""]]);
    expect(table().rowKeys).toEqual(["k1", "k2", "k3"]);
  });

  it("copy does not change the document or save", async () => {
    const before = JSON.stringify(state().document);
    copyRectAsTsv(table(), rect(0, 0, 2, 2));
    await flush();
    expect(JSON.stringify(state().document)).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("insert and delete", () => {
  it("inserts a row in the middle through the commit path, with a fresh aligned key", async () => {
    commitGridTableEdit("doc-1", "t", shape, (t) => insertRowsAt(t, 1));
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(table().rows[1]).toEqual(["", "", ""]);
    const keys = alignedRowKeys(table())!;
    expect(keys[0]).toBe("k1");
    expect(keys[2]).toBe("k2");
    expect(keys[3]).toBe("k3");
    expect(table().caption).toBe("keep");
  });

  it("deletes selected rows with their keys; deleting every row is allowed", () => {
    const next = deleteRowsRange(table(), 0, 1);
    expect(next.rows).toEqual([["a3", "b3", "c3"]]);
    expect(next.rowKeys).toEqual(["k3"]);
    const none = deleteRowsRange(table(), 0, 2);
    expect(none.rows).toEqual([]);
    expect(none.rowKeys).toEqual([]);
    expect(none.columns).toEqual(["A", "B", "C"]);
  });

  it("inserts and deletes columns, keeping rowKeys and origin", () => {
    const wider = insertColumnsAt(table(), 1);
    expect(wider.columns).toHaveLength(4);
    expect(wider.rows[0]).toEqual(["a1", "", "b1", "c1"]);
    expect(wider.rowKeys).toEqual(["k1", "k2", "k3"]);
    const narrower = deleteColumnsRange(wider, 1, 2);
    expect(narrower.rows[0]).toEqual(["a1", "c1"]);
    expect(narrower.origin).toEqual({ method: "rule", refs: [] });
    expect(narrower.rowKeys).toEqual(["k1", "k2", "k3"]);
  });

  it("refuses to delete the last column and bad ranges, leaving the table unchanged", async () => {
    expect(() => deleteColumnsRange(table(), 0, 2)).toThrow(/at least one column/);
    expect(() => deleteRowsRange(table(), 2, 5)).toThrow(/do not exist/);
    expect(() =>
      commitGridTableEdit("doc-1", "t", shape, (t) => deleteColumnsRange(t, 0, 2))
    ).toThrow(/at least one column/);
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
    expect(table().columns).toEqual(["A", "B", "C"]);
  });

  it("property: insert then delete a row restores rows; keys stay aligned", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3 }), (index) => {
        const grown = insertRowsAt(table(), index);
        expect(alignedRowKeys(grown)).toHaveLength(4);
        const back = deleteRowsRange(grown, index, index);
        expect(back.rows).toEqual(table().rows);
        expect(back.rowKeys).toEqual(["k1", "k2", "k3"]);
      })
    );
  });
});

describe("column widths (UI state only)", () => {
  it("clamps, resets and shifts widths without touching the document", async () => {
    const before = JSON.stringify(state().document);
    expect(clampColumnWidth(1)).toBe(MIN_COLUMN_WIDTH);
    expect(clampColumnWidth(99999)).toBe(MAX_COLUMN_WIDTH);
    expect(clampColumnWidth(Number.NaN)).toBe(MIN_COLUMN_WIDTH);
    let w = withColumnWidth({}, 1, 200);
    expect(w).toEqual({ 1: 200 });
    expect(widthsAfterInsert(w, 1, 1)).toEqual({ 2: 200 });
    expect(widthsAfterDelete({ 0: 80, 1: 200, 2: 150 }, 1, 1)).toEqual({ 0: 80, 1: 150 });
    w = withColumnWidth(w, 1, null);
    expect(w).toEqual({});
    await flush();
    expect(JSON.stringify(state().document)).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

/** Minimal RFC 4180 reader for the round-trip check. */
function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; }
    else field += ch;
  }
  return rows;
}

describe("CSV export", () => {
  it("quotes commas, quotes and line breaks, and ends rows with CRLF", () => {
    const t: CanonicalTable = { columns: ["a,b", 'q"'], rows: [["x\ny", "plain"], ["", " "]] };
    expect(tableToCsv(t)).toBe('"a,b","q"""\r\n"x\ny",plain\r\n, \r\n');
  });

  it("round trips any grid of text", () => {
    const cell = fc.string({ unit: fc.constantFrom("a", "b", ",", '"', "\n", "\r", " ", "é"), maxLength: 6 });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }).chain((cols) =>
          fc.record({
            columns: fc.array(cell, { minLength: cols, maxLength: cols }),
            rows: fc.array(fc.array(cell, { minLength: cols, maxLength: cols }), { maxLength: 4 }),
          })
        ),
        (t) => {
          expect(readCsv(tableToCsv(t))).toEqual([t.columns, ...t.rows]);
        }
      )
    );
  });

  it("does not change the document", async () => {
    const before = JSON.stringify(state().document);
    tableToCsv(table());
    await flush();
    expect(JSON.stringify(state().document)).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("builds a safe file name", () => {
    expect(csvFileName('My: "sheet"/1')).toBe("My sheet 1.csv");
    expect(csvFileName(null)).toBe("sheet.csv");
  });
});
