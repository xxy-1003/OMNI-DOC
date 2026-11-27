/**
 * T7.3: spreadsheet (design §10.1, NR9.2, NR9.3, NR9.5). Real store, node env: the key model and
 * the commit path are tested directly, the component through renderToStaticMarkup.
 * **Validates: Requirements NR9.2, NR9.3, NR9.5**
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import type { CanonicalTable } from "../core/document/tableUtils";
import { commitGridTableEdit } from "../components/grid/gridCommit";
import { cellRange, normalizeRange, type CellRange } from "../components/grid/rangeModel";
import { Spreadsheet } from "../components/grid/Spreadsheet";
import {
  clearRect,
  fillDownRect,
  positionAfterCommit,
  rangeAfterClick,
  sheetKeyAction,
  tabTarget,
} from "../components/grid/spreadsheetModel";
import { clearPendingEdit } from "../components/shared/pendingEdits";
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
      { id: "odd", type: "table", content: { headers: ["X"], data: [[1]] } },
    ],
    relationships: [],
    views: {},
  });

const state = () => useDocumentStore.getState();
const table = () => state().document.blocks[0].content as CanonicalTable;
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
const size = { rows: 3, columns: 3 };
const shape = { rows: 3, columns: 3 };
const range = (r1: number, c1: number, r2: number, c2: number): CellRange => ({
  anchor: { row: r1, column: c1 },
  focus: { row: r2, column: c2 },
});

const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUse = reactApi.useSyncExternalStore;
beforeAll(() => { reactApi.useSyncExternalStore = (sub, get) => originalUse(sub, get, get); });
afterAll(() => { reactApi.useSyncExternalStore = originalUse; });

beforeEach(() => {
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null });
  mockSave.mockClear();
});
afterEach(() => clearPendingEdit("grid:doc-1"));

describe("Spreadsheet render", () => {
  const html = () => renderToStaticMarkup(createElement(Spreadsheet, { blockId: "t" }));

  it("shows column letters, row numbers and a frozen header row", () => {
    const h = html();
    expect(h).toMatch(/<tr class="sheet__letters">.*>A<.*>B<.*>C</s);
    expect(h).toMatch(/<th scope="row" class="sheet__row-number">3<\/th>/);
    expect(h).toContain('class="sheet__header"');
    expect(h).toContain("a2");
    expect(h).toContain('data-sheet-header="t:2"');
  });

  it("makes exactly one cell tabbable and selects nothing before the user does", () => {
    const h = html();
    expect(h.match(/<td[^>]*tabindex="0"/g)).toHaveLength(1);
    expect(h).not.toContain("sheet__cell--selected");
  });

  it("shows a non-standard table read-only without touching it", () => {
    const h = renderToStaticMarkup(createElement(Spreadsheet, { blockId: "odd" }));
    expect(h).toContain("read-only");
    expect(h).not.toContain("data-sheet-cell");
  });
});

describe("range selection", () => {
  it("click selects one cell; shift+click extends from the anchor", () => {
    const first = rangeAfterClick(null, { row: 1, column: 1 }, false);
    expect(first).toEqual(cellRange({ row: 1, column: 1 }));
    const extended = rangeAfterClick(first, { row: 2, column: 2 }, true);
    expect(normalizeRange(extended)).toEqual({ top: 1, left: 1, bottom: 2, right: 2 });
    expect(rangeAfterClick(extended, { row: 0, column: 0 }, false)).toEqual(cellRange({ row: 0, column: 0 }));
  });

  it("shift+arrow extends the focus and keeps the anchor; arrows move one cell and clamp", () => {
    const start = cellRange({ row: 1, column: 1 });
    const a = sheetKeyAction({ key: "ArrowDown", shiftKey: true }, start, size);
    expect(a).toEqual({ type: "select", range: range(1, 1, 2, 1) });
    const b = sheetKeyAction({ key: "ArrowRight", shiftKey: true }, (a as { range: CellRange }).range, size);
    expect(b).toEqual({ type: "select", range: range(1, 1, 2, 2) });
    expect(sheetKeyAction({ key: "ArrowUp" }, cellRange({ row: 0, column: 0 }), size)).toEqual({
      type: "select",
      range: cellRange({ row: 0, column: 0 }),
    });
  });

  it("Ctrl+A selects every cell", () => {
    expect(sheetKeyAction({ key: "a", ctrlKey: true }, cellRange({ row: 0, column: 0 }), size)).toEqual({
      type: "select",
      range: range(0, 0, 2, 2),
    });
  });

  it("selecting writes nothing: no store change, no save", async () => {
    const before = state().document;
    let r = cellRange({ row: 0, column: 0 });
    for (const key of ["ArrowDown", "ArrowRight", "Tab"]) {
      const action = sheetKeyAction({ key }, r, size);
      if (action?.type === "select") r = action.range;
    }
    expect(normalizeRange(rangeAfterClick(r, { row: 2, column: 2 }, true)).bottom).toBe(2);
    await flush();
    expect(state().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("keyboard navigation", () => {
  it("Tab and Shift+Tab walk cells in reading order and let focus leave at the ends", () => {
    expect(tabTarget({ row: 0, column: 2 }, false, size)).toEqual({ row: 1, column: 0 });
    expect(tabTarget({ row: 1, column: 0 }, true, size)).toEqual({ row: 0, column: 2 });
    expect(tabTarget({ row: 2, column: 2 }, false, size)).toBeNull();
    expect(tabTarget({ row: 0, column: 0 }, true, size)).toBeNull();
    expect(sheetKeyAction({ key: "Tab" }, cellRange({ row: 2, column: 2 }), size)).toBeNull();
  });

  it("Enter and F2 start editing; Delete clears; Ctrl+D fills down; Escape collapses", () => {
    const r = cellRange({ row: 1, column: 1 });
    expect(sheetKeyAction({ key: "Enter" }, r, size)).toEqual({ type: "edit" });
    expect(sheetKeyAction({ key: "F2" }, r, size)).toEqual({ type: "edit" });
    expect(sheetKeyAction({ key: "Delete" }, r, size)).toEqual({ type: "clear" });
    expect(sheetKeyAction({ key: "d", ctrlKey: true }, r, size)).toEqual({ type: "fillDown" });
    expect(sheetKeyAction({ key: "d", metaKey: true }, r, size)).toEqual({ type: "fillDown" });
    expect(sheetKeyAction({ key: "Escape" }, r, size)).toEqual({ type: "exit" });
    expect(sheetKeyAction({ key: "x" }, r, size)).toBeNull();
  });

  it("after an edit, Enter moves down, Tab moves right, and the sheet edge stays put", () => {
    expect(positionAfterCommit({ row: 0, column: 0 }, "down", size)).toEqual({ row: 1, column: 0 });
    expect(positionAfterCommit({ row: 2, column: 0 }, "down", size)).toEqual({ row: 2, column: 0 });
    expect(positionAfterCommit({ row: 0, column: 0 }, "next", size)).toEqual({ row: 0, column: 1 });
    expect(positionAfterCommit({ row: 2, column: 2 }, "next", size)).toEqual({ row: 2, column: 2 });
    expect(positionAfterCommit({ row: 1, column: 1 }, "stay", size)).toEqual({ row: 1, column: 1 });
  });

  it("an empty sheet has no keyboard actions", () => {
    expect(sheetKeyAction({ key: "Enter" }, cellRange({ row: 0, column: 0 }), { rows: 0, columns: 3 })).toBeNull();
  });
});

describe("clear and fill down (pure)", () => {
  const t = (): CanonicalTable => table();

  it("clearRect empties only the selected cells and keeps other fields", () => {
    const next = clearRect(t(), normalizeRange(range(0, 1, 1, 2)))!;
    expect(next.rows).toEqual([["a1", "", ""], ["a2", "", ""], ["a3", "b3", "c3"]]);
    expect(next.rowKeys).toEqual(["k1", "k2", "k3"]);
    expect(next.caption).toBe("keep");
    expect(next.columns).toEqual(["A", "B", "C"]);
  });

  it("clearRect returns null when the cells are already empty", () => {
    const empty = { ...t(), rows: [["", "", ""]], rowKeys: ["k1"] };
    expect(clearRect(empty, normalizeRange(range(0, 0, 0, 2)))).toBeNull();
  });

  it("fillDown copies the top row of the range into the rows below, in the selected columns", () => {
    const next = fillDownRect(t(), normalizeRange(range(0, 0, 2, 1)))!;
    expect(next.rows).toEqual([["a1", "b1", "c1"], ["a1", "b1", "c2"], ["a1", "b1", "c3"]]);
    expect(next.rowKeys).toEqual(["k1", "k2", "k3"]);
  });

  it("fillDown on one row copies the row above; on the first row it does nothing", () => {
    expect(fillDownRect(t(), normalizeRange(range(1, 0, 1, 2)))!.rows[1]).toEqual(["a1", "b1", "c1"]);
    expect(fillDownRect(t(), normalizeRange(range(0, 0, 0, 2)))).toBeNull();
  });
});

describe("commit path", () => {
  it("clear goes through the store as one write: keeps rowKeys, origin, caption and block id", async () => {
    commitGridTableEdit("doc-1", "t", shape, (latest) => clearRect(latest, normalizeRange(range(1, 0, 2, 1))));
    const c = state().document.blocks[0];
    expect(c.id).toBe("t");
    expect((c.content as CanonicalTable).rows).toEqual([["a1", "b1", "c1"], ["", "", "c2"], ["", "", "c3"]]);
    expect(c.content).toMatchObject({ rowKeys: ["k1", "k2", "k3"], origin: { method: "rule", refs: [] }, caption: "keep", title: "S" });
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("fill down is one write with the row keys unchanged", async () => {
    commitGridTableEdit("doc-1", "t", shape, (latest) => fillDownRect(latest, normalizeRange(range(0, 2, 2, 2))));
    expect(table().rows.map((r) => r[2])).toEqual(["c1", "c1", "c1"]);
    expect(table().rowKeys).toEqual(["k1", "k2", "k3"]);
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("builds on the LATEST table, not a snapshot", () => {
    useDocumentStore.setState((s) => ({
      document: {
        ...s.document,
        blocks: s.document.blocks.map((b) =>
          b.id === "t" ? { ...b, content: { ...(b.content as object), rows: [["a1", "NEW", "c1"], ["a2", "b2", "c2"], ["a3", "b3", "c3"]] } } : b
        ),
      },
    }));
    commitGridTableEdit("doc-1", "t", shape, (latest) => clearRect(latest, normalizeRange(range(2, 0, 2, 0))));
    expect(table().rows[0][1]).toBe("NEW");
    expect(table().rows[2][0]).toBe("");
  });

  it("nothing to change writes nothing", async () => {
    expect(commitGridTableEdit("doc-1", "t", shape, (l) => fillDownRect(l, normalizeRange(range(0, 0, 0, 2))))).toBe("unchanged");
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("rejects when the table size changed since the selection, and writes nothing", () => {
    expect(() => commitGridTableEdit("doc-1", "t", { rows: 2, columns: 3 }, (l) => clearRect(l, normalizeRange(range(0, 0, 1, 1))))).toThrow(/changed/);
    expect(table().rows[0]).toEqual(["a1", "b1", "c1"]);
    expect(state().error).toMatch(/changed/);
  });

  it("rejects a non-standard table and a loading document; skips another document", () => {
    expect(() => commitGridTableEdit("doc-1", "odd", shape, () => null)).toThrow(/standard format/);
    expect(commitGridTableEdit("other", "t", shape, () => clearRect(table(), normalizeRange(range(0, 0, 0, 0))))).toBe("skipped");
    useDocumentStore.setState({ isLoading: true });
    expect(() =>
      commitGridTableEdit("doc-1", "t", shape, (l) => clearRect(l, normalizeRange(range(0, 0, 0, 0))))
    ).toThrow(/loading/);
    expect(table().rows[0][0]).toBe("a1");
  });
});
