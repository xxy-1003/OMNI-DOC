/**
 * Person 2 — Text editor: store integration and pending-save behaviour.
 *
 * Verifies that the new store actions use the existing save queue, and that
 * editor drafts flushed via the pending-edit registry are committed into the
 * canonical document synchronously (so persistence does not depend on the
 * editor component staying mounted).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { OmniDocumentSchema } from "../core/document";
import {
  clearPendingEdit,
  flushPendingEdits,
  hasPendingEdits,
  setPendingEdit,
} from "../components/shared/pendingEdits";
import { commitBlockContent, sameContent } from "../components/text/draftCommit";

async function flushMicrotasks(rounds = 15): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function makeDoc(id = "doc-1"): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "a", type: "paragraph", content: "A" },
      { id: "b", type: "list", content: ["x"] },
      { id: "c", type: "heading", content: "C", level: 2 },
    ],
    relationships: [{ id: "r", sourceBlockId: "a", targetBlockId: "c", type: "related" }],
    views: { mindMap: { nodePositions: { a: { x: 1, y: 1 } } } },
  });
}

function seed(doc = makeDoc()) {
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isLoading: false,
    isSaving: false,
    error: null,
  });
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => ({ ...d }));
  flushPendingEdits();
}

const state = () => useDocumentStore.getState();
const ids = () => state().document.blocks.map((b) => b.id);

describe("store: insertContentBlock / moveContentBlock", () => {
  beforeEach(() => seed());

  it("inserts synchronously, saves through the queue and resolves with the ID", async () => {
    const promise = state().insertContentBlock(1, { id: "new", type: "paragraph", content: "" });
    // Canonical document already contains the block before the save resolves
    expect(ids()).toEqual(["a", "new", "b", "c"]);
    await expect(promise).resolves.toBe("new");
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][0].blocks.map((b) => b.id)).toEqual(["a", "new", "b", "c"]);
  });

  it("rejects a duplicate ID and leaves the document unchanged", async () => {
    const before = state().document;
    await expect(
      state().insertContentBlock(0, { id: "a", type: "paragraph", content: "" })
    ).rejects.toThrow(/already exists/);
    expect(state().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("moves a block, keeping relationships and positions", async () => {
    await state().moveContentBlock("a", 2);
    expect(ids()).toEqual(["b", "c", "a"]);
    expect(state().document.relationships).toEqual(makeDoc().relationships);
    expect(state().document.views).toEqual(makeDoc().views);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("does not save when a move doesn't change the order", async () => {
    await state().moveContentBlock("b", 1);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("rejects moving an unknown block", async () => {
    await expect(state().moveContentBlock("zzz", 0)).rejects.toThrow(/not found/);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("refuses edits while a document is loading", async () => {
    useDocumentStore.setState({ isLoading: true });
    await expect(
      state().insertContentBlock(0, { type: "paragraph", content: "" })
    ).rejects.toThrow(/loading/);
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  it("a split (update + insert) produces one coalesced follow-up save", async () => {
    let release!: () => void;
    mockSave.mockImplementationOnce(
      (d) => new Promise((resolve) => { release = () => resolve({ ...d }); })
    );
    const p1 = state().updateContentBlock("a", { content: "A1" });
    const p2 = state().insertContentBlock(1, { id: "a2", type: "paragraph", content: "A2" });
    const p3 = state().insertContentBlock(2, { id: "a3", type: "paragraph", content: "A3" });
    release();
    await Promise.all([p1, p2, p3]);
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.calls[1][0].blocks.map((b) => b.id)).toEqual(["a", "a2", "a3", "b", "c"]);
  });
});

describe("draft commits and pending edits", () => {
  beforeEach(() => seed());

  it("commitBlockContent writes into the canonical document synchronously", async () => {
    expect(commitBlockContent("doc-1", "a", "typed")).toBe("committed");
    expect(state().document.blocks[0].content).toBe("typed");
    await flushMicrotasks();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][0].blocks[0].content).toBe("typed");
  });

  it("commits list drafts and preserves the block's other fields", () => {
    expect(commitBlockContent("doc-1", "c", "C2")).toBe("committed");
    expect(state().document.blocks[2]).toEqual({ id: "c", type: "heading", content: "C2", level: 2 });
    expect(commitBlockContent("doc-1", "b", ["x", "y"])).toBe("committed");
    expect(state().document.blocks[1].content).toEqual(["x", "y"]);
  });

  it("does not save unchanged drafts", async () => {
    expect(commitBlockContent("doc-1", "a", "A")).toBe("unchanged");
    expect(commitBlockContent("doc-1", "b", ["x"])).toBe("unchanged");
    await flushMicrotasks();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("skips stale drafts from another document or a deleted block", async () => {
    expect(commitBlockContent("other-doc", "a", "stale")).toBe("skipped");
    expect(commitBlockContent("doc-1", "deleted", "stale")).toBe("skipped");
    expect(state().document).toEqual(makeDoc());
    await flushMicrotasks();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("refuses commits while loading: throws and surfaces the error", () => {
    useDocumentStore.setState({ isLoading: true });
    expect(() => commitBlockContent("doc-1", "a", "x")).toThrow(/loading/);
    expect(state().error).toMatch(/loading/);
    expect(state().document.blocks[0].content).toBe("A");
  });

  it("flushPendingEdits commits every registered draft before returning", async () => {
    setPendingEdit("text:doc-1:a", () => commitBlockContent("doc-1", "a", "draft A"));
    setPendingEdit("text:doc-1:b", () => commitBlockContent("doc-1", "b", ["draft"]));
    expect(hasPendingEdits()).toBe(true);

    expect(flushPendingEdits()).toEqual({ flushed: 2, failures: [], failedKeys: [] });

    // Canonical document has both drafts immediately — no React needed.
    expect(state().document.blocks[0].content).toBe("draft A");
    expect(state().document.blocks[1].content).toEqual(["draft"]);
    expect(hasPendingEdits()).toBe(false);

    await flushMicrotasks();
    const lastSaved = mockSave.mock.calls.at(-1)![0];
    expect(lastSaved.blocks[0].content).toBe("draft A");
    expect(lastSaved.blocks[1].content).toEqual(["draft"]);
  });

  it("a failing flush does not prevent the others, and the failed draft stays registered", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = new Error("boom");
    setPendingEdit("bad", () => { throw boom; });
    setPendingEdit("good", () => commitBlockContent("doc-1", "a", "ok"));
    expect(flushPendingEdits()).toEqual({ flushed: 2, failures: [boom], failedKeys: ["bad"] });
    expect(state().document.blocks[0].content).toBe("ok");
    expect(hasPendingEdits()).toBe(true); // "bad" kept for retry
    expect(spy).toHaveBeenCalled();
    clearPendingEdit("bad");
    expect(hasPendingEdits()).toBe(false);
    spy.mockRestore();
  });

  it("re-registering a key commits the older draft first (never dropped); clearing removes it", () => {
    const first = vi.fn();
    const second = vi.fn();
    setPendingEdit("k", first);
    setPendingEdit("k", second);
    expect(first).toHaveBeenCalledTimes(1); // committed, not silently replaced
    flushPendingEdits();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    const third = vi.fn();
    setPendingEdit("k", third);
    clearPendingEdit("k");
    expect(flushPendingEdits().flushed).toBe(0);
    expect(third).not.toHaveBeenCalled();
  });

  it("a committed draft survives a failed save (retryable from the store)", async () => {
    mockSave.mockReset();
    mockSave.mockRejectedValue(new Error("network down"));
    commitBlockContent("doc-1", "a", "keep me");
    await flushMicrotasks();
    expect(state().document.blocks[0].content).toBe("keep me");
    expect(state().error).toBe("network down");
  });

  it("sameContent compares strings, arrays and objects", () => {
    expect(sameContent("a", "a")).toBe(true);
    expect(sameContent(["a"], ["a"])).toBe(true);
    expect(sameContent(["a"], ["a", ""])).toBe(false);
    expect(sameContent("a", ["a"])).toBe(false);
    expect(sameContent({ x: 1 }, { x: 1 })).toBe(true);
  });
});
