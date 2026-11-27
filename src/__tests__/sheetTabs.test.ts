/**
 * T7.2: sheet tabs (design §10.1, NR9.1). Real store, node env (no DOM): the actions are tested
 * directly and the component through renderToStaticMarkup.
 * **Validates: Requirements NR9.1**
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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

import { OmniDocumentSchema, visibleBlocksForView } from "../core/document";
import { SheetTabs } from "../components/grid/SheetTabs";
import { addSheet, deleteSheet, deleteWarning, listSheets, renameSheet, sheetName } from "../components/grid/sheetActions";
import { clearPendingEdit, setPendingEdit } from "../components/shared/pendingEdits";
import { useDocumentStore } from "../store/documentStore";

const makeDoc = (): OmniDocument =>
  OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "p1", type: "paragraph", content: "Source" },
      {
        id: "t1",
        type: "table",
        content: {
          title: "Budget",
          caption: "keep",
          columns: ["A", "B"],
          rows: [["1", "2"], ["3", "4"]],
          rowKeys: ["r1", "r2"],
          origin: { method: "rule", refs: [] },
        },
      },
      { id: "c1", type: "concept", content: "Idea", origin: { method: "ai", refs: [{ kind: "block", blockId: "t1", text: "x", aligned: "x" }] } },
      { id: "t2", type: "table", content: { columns: ["X"], rows: [[""]] } },
    ],
    relationships: [{ id: "rel", sourceBlockId: "c1", targetBlockId: "t1", type: "related" }],
    views: {},
  });

const state = () => useDocumentStore.getState();
const blocks = () => state().document.blocks;
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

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

describe("sheet names", () => {
  it("uses content.title, else Sheet n by tab order, and lists only Grid-owned tables", () => {
    expect(listSheets(state().document).map((s) => [s.id, s.name])).toEqual([["t1", "Budget"], ["t2", "Sheet 2"]]);
    expect(sheetName(blocks()[3], 0)).toBe("Sheet 1");
  });

  it("a blank title counts as no title", () => {
    const doc = makeDoc();
    (doc.blocks[1].content as Record<string, unknown>).title = "   ";
    expect(listSheets(doc)[0].name).toBe("Sheet 1");
  });
});

describe("SheetTabs render", () => {
  it("shows one tab per sheet, marks the active one, and offers add and delete", () => {
    const html = renderToStaticMarkup(
      createElement(SheetTabs, { sheets: listSheets(state().document), activeId: "t2", onSelect: () => {} })
    );
    expect(html).toContain('role="tablist"');
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toContain("Budget");
    expect(html).toContain("Sheet 2");
    expect(html).toMatch(/aria-selected="true"[^>]*>Sheet 2/);
    expect(html).toContain('aria-label="Add sheet"');
    expect(html).toContain('aria-label="Delete Sheet 2"');
    expect(html).not.toContain('aria-label="Delete Budget"');
  });

  it("disables add and delete when read-only", () => {
    const html = renderToStaticMarkup(
      createElement(SheetTabs, { sheets: listSheets(state().document), activeId: "t1", readOnly: true, onSelect: () => {} })
    );
    expect(html).toMatch(/disabled=""[^>]*aria-label="Add sheet"/);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Delete Budget"/);
  });
});

describe("add sheet", () => {
  it("inserts an empty canonical table the Grid owns, after the active sheet, and saves", async () => {
    const r = addSheet("t1");
    expect(r.ok).toBe(true);
    const id = (r as { id: string }).id;
    expect(blocks().map((b) => b.id)).toEqual(["p1", "t1", id, "c1", "t2"]);
    expect(visibleBlocksForView(state().document, "grid").map((b) => b.id)).toContain(id);
    expect(listSheets(state().document).map((s) => s.name)).toEqual(["Budget", "Sheet 2", "Sheet 3"]);
    await flush();
    expect(mockSave).toHaveBeenCalled();
  });
});

describe("rename sheet", () => {
  it("sets content.title through the normal update path and keeps every other field", async () => {
    expect(renameSheet("t1", "  Q1   plan ").ok).toBe(true);
    const t = blocks()[1].content as Record<string, unknown>;
    expect(t.title).toBe("Q1 plan");
    expect(t.caption).toBe("keep");
    expect(t.rowKeys).toEqual(["r1", "r2"]);
    expect(t.origin).toEqual({ method: "rule", refs: [] });
    expect(t.rows).toEqual([["1", "2"], ["3", "4"]]);
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("a blank name removes the title so the tab falls back to Sheet n", () => {
    renameSheet("t1", "");
    expect("title" in (blocks()[1].content as object)).toBe(false);
    expect(listSheets(state().document)[0].name).toBe("Sheet 1");
  });

  it("an unchanged name writes nothing", async () => {
    renameSheet("t1", "Budget");
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("refuses a block the Grid does not own", () => {
    const r = renameSheet("p1", "Nope");
    expect(r.ok).toBe(false);
    expect(blocks()[0].content).toBe("Source");
  });

  it("commits a pending cell draft first and aborts if it cannot be saved", () => {
    const flushDraft = vi.fn(() => { throw new Error("draft rejected"); });
    setPendingEdit("grid:doc-1", flushDraft);
    const r = renameSheet("t1", "Other");
    expect(flushDraft).toHaveBeenCalled();
    expect(r).toEqual({ ok: false, reason: "draft rejected" });
    expect((blocks()[1].content as { title: string }).title).toBe("Budget");
  });
});

describe("delete sheet", () => {
  it("does nothing when the user declines, and asks every time", () => {
    const confirm = vi.fn(() => false);
    expect(deleteSheet("t2", confirm)).toEqual({ ok: true, deleted: false });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(blocks().some((b) => b.id === "t2")).toBe(true);
  });

  it("deletes after confirmation and saves", async () => {
    expect(deleteSheet("t2", () => true)).toEqual({ ok: true, deleted: true });
    expect(blocks().some((b) => b.id === "t2")).toBe(false);
    expect(blocks().map((b) => b.id)).toEqual(["p1", "t1", "c1"]);
    await flush();
    expect(mockSave).toHaveBeenCalled();
  });

  it("warns about connections, blocks made from the sheet, and data", () => {
    const message = deleteWarning(state().document, blocks()[1], "Budget");
    expect(message).toContain('Delete "Budget"?');
    expect(message).toContain("1 connection(s)");
    expect(message).toContain("1 block(s) in other views were made from it");
    expect(message).toContain("contains data");
    expect(deleteWarning(state().document, blocks()[3], "Sheet 2")).not.toContain("contains data");
  });

  it("the derived block and its connection are kept as the existing delete rules say", () => {
    deleteSheet("t1", () => true);
    expect(blocks().map((b) => b.id)).toEqual(["p1", "c1", "t2"]);
    expect(blocks().find((b) => b.id === "c1")?.origin?.refs[0]).toMatchObject({ blockId: "t1" });
    expect(state().document.relationships).toHaveLength(0);
  });

  it("only Grid-owned tables can be deleted", () => {
    const confirm = vi.fn(() => true);
    expect(deleteSheet("p1", confirm).ok).toBe(false);
    expect(deleteSheet("c1", confirm).ok).toBe(false);
    expect(deleteSheet("missing", confirm).ok).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(blocks()).toHaveLength(4);
  });
});
