/**
 * Block selection: pure gesture model and selection store.
 * Requirements 1.15, 2.7, 2.8.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";

import { applySelectionGesture, pruneSelection } from "../components/shared/selectionModel";
import { useSelectionStore } from "../store/selectionStore";
import { useDocumentStore } from "../store/documentStore";
import { OmniDocumentSchema } from "../core/document";

const ids = ["a", "b", "c", "d", "e"];
const none = { shift: false, ctrlOrMeta: false };

describe("applySelectionGesture", () => {
  it("plain click selects only the clicked block", () => {
    expect(applySelectionGesture(["a", "b"], "c", ids, none)).toEqual(["c"]);
  });

  it("Shift click selects the range from the anchor, in either direction", () => {
    const fwd = applySelectionGesture(["b"], "d", ids, { shift: true, ctrlOrMeta: false });
    expect([...fwd].sort()).toEqual(["b", "c", "d"]);
    expect(fwd[fwd.length - 1]).toBe("b");
    const back = applySelectionGesture(["d"], "b", ids, { shift: true, ctrlOrMeta: false });
    expect([...back].sort()).toEqual(["b", "c", "d"]);
  });

  it("Shift click without a usable anchor selects only the clicked block", () => {
    expect(applySelectionGesture([], "c", ids, { shift: true, ctrlOrMeta: false })).toEqual(["c"]);
    expect(applySelectionGesture(["gone"], "c", ids, { shift: true, ctrlOrMeta: false })).toEqual(["c"]);
  });

  it("Ctrl/Cmd click toggles a block on and off", () => {
    const mod = { shift: false, ctrlOrMeta: true };
    expect(applySelectionGesture(["a"], "c", ids, mod)).toEqual(["a", "c"]);
    expect(applySelectionGesture(["a", "c"], "a", ids, mod)).toEqual(["c"]);
  });
});

describe("pruneSelection", () => {
  it("drops missing ids and preserves order", () => {
    expect(pruneSelection(["c", "x", "a"], ["a", "b", "c"])).toEqual(["c", "a"]);
    expect(pruneSelection([], ["a"])).toEqual([]);
  });
});

function makeDoc(id: string, blockIds: string[]): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: blockIds.map((b) => ({ id: b, type: "paragraph", content: b })),
    relationships: [],
    views: {},
  });
}

const sel = () => useSelectionStore.getState().selectedBlockIds;

describe("selectionStore", () => {
  beforeEach(() => {
    const doc = makeDoc("doc-1", ids);
    useDocumentStore.setState({ document: doc, documents: [doc] });
    useSelectionStore.getState().clearSelection();
  });

  it("setSelection dedupes, keeping first-occurrence order", () => {
    useSelectionStore.getState().setSelection(["b", "a", "b", "c", "a"]);
    expect(sel()).toEqual(["b", "a", "c"]);
  });

  it("clearSelection empties the selection", () => {
    useSelectionStore.getState().setSelection(["a"]);
    useSelectionStore.getState().clearSelection();
    expect(sel()).toEqual([]);
  });

  it("clears the selection when document.id changes", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    useDocumentStore.setState({ document: makeDoc("doc-2", ids) });
    expect(sel()).toEqual([]);
  });

  it("prunes deleted blocks from the selection", () => {
    useSelectionStore.getState().setSelection(["a", "b", "c"]);
    useDocumentStore.setState({ document: makeDoc("doc-1", ["a", "c", "d", "e"]) });
    expect(sel()).toEqual(["a", "c"]);
  });

  it("keeps the selection when the document changes but block ids stay the same (view switch)", () => {
    useSelectionStore.getState().setSelection(["b", "d"]);
    const base = useDocumentStore.getState().document;
    useDocumentStore.setState({
      document: { ...base, views: { mindMap: { nodePositions: { a: { x: 1, y: 2 } } } } },
    });
    expect(sel()).toEqual(["b", "d"]);
  });
});
