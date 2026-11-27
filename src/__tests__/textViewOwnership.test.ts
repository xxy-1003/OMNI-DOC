/**
 * T4.5 (verify): Text view ownership. Design §10.2, NR2.1, NR2.3.
 * Adds only what viewOwnership.test.ts and viewHelpers.test.ts do not cover:
 * exact selector options, store-level insert/move through the visible subset,
 * and the data behind the delete warning.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { TextView } from "../components/text/TextView";
import { moveTargetIndex, derivedBlocksOf, usageBySource, usageLabels } from "../core/views";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

const doc = (): OmniDocument => ({
  id: "doc-1",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "One" },
    { id: "c1", type: "concept", content: "Idea" },
    { id: "s1", type: "process", content: "Step" },
    { id: "p2", type: "paragraph", content: "Two" },
    {
      id: "c2",
      type: "concept",
      content: "From one",
      origin: { method: "ai", refs: [{ kind: "block", blockId: "p1", text: "x", aligned: "x" }] },
    },
    { id: "t1", type: "table", content: { columns: ["A"], rows: [["1"]] } },
  ],
  relationships: [],
  views: {},
});

// zustand reads getInitialState() while server rendering: copy the live state onto it.
const render = () => {
  Object.assign(useDocumentStore.getInitialState(), useDocumentStore.getState());
  Object.assign(useSelectionStore.getInitialState(), useSelectionStore.getState());
  return renderToStaticMarkup(createElement(TextView));
};
const ids = () => useDocumentStore.getState().document.blocks.map((b) => b.id);

beforeEach(() => {
  const d = doc();
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
});

describe("Text view ownership (T4.5)", () => {
  it("renders only Text-owned blocks plus the table preview", () => {
    const out = render();
    const shown = [...out.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]);
    expect(shown).toEqual(["p1", "p2", "t1"]);
    expect(out).toContain("text-table-preview");
  });

  it("block type selector offers exactly the Text kinds", () => {
    const out = render();
    const select = out.match(/<select[^>]*aria-label="Block type"[^>]*>([\s\S]*?)<\/select>/)![1];
    const labels = [...select.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThan(0);
    for (const banned of ["Concept", "Process", "Decision"]) expect(labels).not.toContain(banned);
    expect(labels).toEqual(expect.arrayContaining(["Paragraph", "Heading 1", "Bulleted list", "Numbered list"]));
  });

  it("shows a 'Used in' chip only on the source block", () => {
    const out = render().replace(/<[^>]*>/g, "\u0000");
    expect(out).toContain("Used in Mind Map (1)");
    expect(out.match(/Used in/g)).toHaveLength(1);
    expect(usageLabels(usageBySource(doc()).get("p1")!)).toEqual(["Mind Map (1)"]);
  });

  it("insert after a visible block lands next to it and keeps other views' order", async () => {
    await useDocumentStore.getState().insertContentBlock(1, { id: "new", type: "paragraph", content: "N" });
    expect(ids()).toEqual(["p1", "new", "c1", "s1", "p2", "c2", "t1"]);
    const d = useDocumentStore.getState().document;
    expect(d.blocks.filter((b) => b.type !== "paragraph").map((b) => b.id)).toEqual(["c1", "s1", "c2", "t1"]);
  });

  it("move maps through the visible subset (hidden blocks do not count as neighbours)", async () => {
    const d = useDocumentStore.getState().document;
    // p1 down: next visible block is p2 (index 3), not the hidden concept at index 1.
    expect(moveTargetIndex(d, "text", "p1", 1)).toBe(3);
    await useDocumentStore.getState().moveContentBlock("p1", 3);
    expect(ids().filter((id) => ["p1", "p2", "t1"].includes(id))).toEqual(["p2", "p1", "t1"]);
    expect(ids().filter((id) => ["c1", "s1", "c2"].includes(id))).toEqual(["c1", "s1", "c2"]);
    // table is a visible neighbour too
    const d2 = useDocumentStore.getState().document;
    const t = d2.blocks.findIndex((b) => b.id === "t1");
    expect(moveTargetIndex(d2, "text", "p1", 1)).toBe(t);
    // ends of the visible list
    expect(moveTargetIndex(d2, "text", "t1", 1)).toBeNull();
  });

  it("delete warning data: derived blocks of a source are counted, and deleting the source keeps them", async () => {
    const d = useDocumentStore.getState().document;
    expect(derivedBlocksOf("p1", d).map((b) => b.id)).toEqual(["c2"]);
    expect(derivedBlocksOf("p2", d)).toEqual([]);
    await useDocumentStore.getState().deleteContentBlock("p1");
    expect(ids()).toContain("c2");
    expect(ids()).not.toContain("p1");
  });
});
