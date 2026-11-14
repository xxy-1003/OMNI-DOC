/**
 * Person 2 — Grid editor: commits against the real store.
 *
 * Covers: Grid cell edits update canonical content through the existing
 * store action and save queue; edits apply to the LATEST canonical state;
 * untouched cells never overwrite newer values; edits that would land in the
 * wrong place are rejected with the draft kept; failed edits leave the
 * document unchanged; Grid drafts are committed before view/document changes
 * via the shared pending-edit registry; IDs, order, relationships and
 * metadata are preserved.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OmniDocument } from "@shared/document";

const calls: string[] = [];
const mockSave = vi.fn(async (doc: OmniDocument): Promise<OmniDocument> => {
  calls.push(`save:${doc.id}`);
  return { ...doc };
});
const mockGet = vi.fn(async (id: string): Promise<OmniDocument> => {
  calls.push(`get:${id}`);
  return makeDoc(id);
});

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGet(id),
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { OmniDocumentSchema } from "../core/document";
import { setCell } from "../core/document/tableUtils";
import { commitGridEdit, readTargetValue, type EditTarget } from "../components/grid/gridCommit";
import { clearPendingEdit, hasPendingEdits, setPendingEdit } from "../components/shared/pendingEdits";

function makeDoc(id = "doc-1"): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "h", type: "heading", content: "Title", level: 2 },
      { id: "p", type: "paragraph", content: "Para" },
      { id: "l", type: "list", content: ["a", "", "c"], ordered: true },
      { id: "t", type: "table", content: { caption: "keep", columns: ["A", "B"], rows: [["1", "2"], ["3", "4"]] } },
      { id: "odd", type: "table", content: { headers: ["X"], data: [[1]] } },
    ],
    relationships: [{ id: "r", sourceBlockId: "h", targetBlockId: "t", type: "related" }],
    views: { mindMap: { nodePositions: { t: { x: 1, y: 2 } } } },
  });
}

const state = () => useDocumentStore.getState();
const block = (id: string) => state().document.blocks.find((b) => b.id === id)!;
const cell = (row: number, column: number): EditTarget => ({ kind: "cell", blockId: "t", row, column, rows: 2, columns: 2 });
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

beforeEach(() => {
  calls.length = 0;
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc, makeDoc("doc-2")], isLoading: false, isSaving: false, error: null });
  mockSave.mockClear();
  mockSave.mockImplementation(async (doc) => { calls.push(`save:${doc.id}`); return { ...doc }; });
});

afterEach(() => {
  clearPendingEdit("grid:doc-1");
  vi.restoreAllMocks();
});

describe("Grid block edits", () => {
  it("editing a paragraph updates canonical content and saves", async () => {
    expect(commitGridEdit("doc-1", { kind: "block", blockId: "p" }, "Para", "Edited in Grid")).toBe("committed");
    expect(block("p").content).toBe("Edited in Grid");
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][0].blocks.find((b) => b.id === "p")!.content).toBe("Edited in Grid");
  });

  it("editing a list keeps blank items and the ordered flag", () => {
    const original = readTargetValue("doc-1", { kind: "block", blockId: "l" })!;
    expect(original).toBe("a\n\nc");
    commitGridEdit("doc-1", { kind: "block", blockId: "l" }, original, "a\n\nc\nd");
    expect(block("l")).toEqual({ id: "l", type: "list", content: ["a", "", "c", "d"], ordered: true });
  });

  it("heading edits keep the level and stay single-line", () => {
    commitGridEdit("doc-1", { kind: "block", blockId: "h" }, "Title", "New\ntitle");
    expect(block("h")).toEqual({ id: "h", type: "heading", content: "New title", level: 2 });
  });

  it("an unchanged draft never overwrites a newer canonical value", async () => {
    // Someone else changed the paragraph after the Grid edit started.
    await state().updateContentBlock("p", { content: "Newer" });
    mockSave.mockClear();
    expect(commitGridEdit("doc-1", { kind: "block", blockId: "p" }, "Para", "Para")).toBe("unchanged");
    expect(block("p").content).toBe("Newer");
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("skips drafts for a deleted block or another document", () => {
    const before = state().document;
    expect(commitGridEdit("doc-1", { kind: "block", blockId: "gone" }, "", "x")).toBe("skipped");
    expect(commitGridEdit("doc-2", { kind: "block", blockId: "p" }, "Para", "x")).toBe("skipped");
    expect(state().document).toBe(before);
  });

  it("rejects (draft kept) when the block can no longer be edited as text", async () => {
    await state().updateContentBlock("p", { type: "table", content: { columns: ["A"], rows: [] } });
    const before = state().document;
    expect(() => commitGridEdit("doc-1", { kind: "block", blockId: "p" }, "Para", "x")).toThrow(/kept/);
    expect(state().document).toBe(before);
    expect(state().error).toMatch(/kept/);
  });

  it("rejects while a document is loading and leaves the document unchanged", () => {
    useDocumentStore.setState({ isLoading: true });
    const before = state().document;
    expect(() => commitGridEdit("doc-1", { kind: "block", blockId: "p" }, "Para", "x")).toThrow(/loading/);
    expect(state().document).toBe(before);
  });
});

describe("Grid table edits", () => {
  it("editing a cell changes only that cell and keeps other fields", () => {
    expect(readTargetValue("doc-1", cell(1, 0))).toBe("3");
    commitGridEdit("doc-1", cell(1, 0), "3", "three");
    expect(block("t").content).toEqual({ caption: "keep", columns: ["A", "B"], rows: [["1", "2"], ["three", "4"]] });
  });

  it("editing a header changes only that header", () => {
    commitGridEdit("doc-1", { kind: "header", blockId: "t", column: 1, rows: 2, columns: 2 }, "B", "Beta");
    expect((block("t").content as { columns: string[] }).columns).toEqual(["A", "Beta"]);
  });

  it("applies to the latest table: a concurrent edit to another cell is kept", async () => {
    // Another cell changed after this edit started (e.g. a previous commit).
    const latest = setCell(block("t").content as never, 0, 1, "two");
    await state().updateContentBlock("t", { content: latest });
    commitGridEdit("doc-1", cell(1, 1), "4", "four");
    expect((block("t").content as { rows: string[][] }).rows).toEqual([["1", "two"], ["3", "four"]]);
  });

  it("rejects (draft kept) if rows/columns changed since editing started", async () => {
    await state().updateContentBlock("t", { content: { columns: ["A", "B"], rows: [["1", "2"]] } });
    const before = state().document;
    expect(() => commitGridEdit("doc-1", cell(1, 0), "3", "x")).toThrow(/rows or columns changed/);
    expect(state().document).toBe(before);
  });

  it("rejects (draft kept) if the table is no longer standard", async () => {
    await state().updateContentBlock("t", { content: { headers: ["A"], data: [] } });
    expect(() => commitGridEdit("doc-1", cell(0, 0), "1", "x")).toThrow(/standard format/);
  });

  it("can't read or edit a non-standard table's cells", () => {
    expect(readTargetValue("doc-1", { kind: "cell", blockId: "odd", row: 0, column: 0, rows: 1, columns: 1 })).toBeNull();
  });

  it("table edits preserve IDs, order, relationships, positions and other blocks", () => {
    const before = state().document;
    commitGridEdit("doc-1", cell(0, 0), "1", "one");
    const after = state().document;
    expect(after.blocks.map((b) => b.id)).toEqual(before.blocks.map((b) => b.id));
    for (const b of before.blocks) if (b.id !== "t") expect(after.blocks.find((x) => x.id === b.id)).toEqual(b);
    expect(after.relationships).toEqual(before.relationships);
    expect(after.views).toEqual(before.views);
    expect(OmniDocumentSchema.safeParse(after).success).toBe(true);
  });
});

describe("Grid drafts and the shared pending-edit registry", () => {
  /** Register a Grid draft the way GridView does. */
  function registerGridDraft(target: EditTarget, original: string, value: string) {
    setPendingEdit("grid:doc-1", () => {
      commitGridEdit("doc-1", target, original, value);
    });
  }

  it("a pending Grid cell draft is saved before another document is opened", async () => {
    registerGridDraft(cell(0, 1), "2", "draft");
    await state().openDocument("doc-2");
    expect(calls).toEqual(["save:doc-1", "get:doc-2"]);
    expect((mockSave.mock.calls[0][0].blocks[3].content as { rows: string[][] }).rows[0][1]).toBe("draft");
    expect(hasPendingEdits()).toBe(false);
  });

  it("a rejected Grid draft aborts document switching and stays registered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Draft for a cell whose table shape has since changed → rejected.
    registerGridDraft({ ...cell(0, 0), rows: 9 }, "1", "x");
    await state().openDocument("doc-2");
    expect(calls).not.toContain("get:doc-2");
    expect(state().document.id).toBe("doc-1");
    expect(state().error).toMatch(/rows or columns changed/);
    expect(hasPendingEdits()).toBe(true);
  });
});
