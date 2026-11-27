/**
 * T6.4: node edits register under `node:<doc>:<block>` and the pure helpers report which blocks
 * have a pending draft, so a later planUpdate can exclude them. Design 8.3. Requirement NR4.5.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (d: OmniDocument) => d,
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

import { OmniDocumentSchema } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useNodeEdit } from "../components/shared/useNodeEdit";
import {
  clearPendingEdit,
  flushPendingEdits,
  hasPendingDraft,
  hasPendingEdits,
  hasPendingGridDraft,
  listPendingDraftBlockIds,
  nodeDraftKey,
  setPendingEdit,
} from "../components/shared/pendingEdits";

function makeDoc(): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "c1", type: "concept", content: "ConceptOne" },
      { id: "c2", type: "concept", content: "ConceptTwo" },
      { id: "s1", type: "process", content: "StepOne" },
    ],
    relationships: [],
    views: {},
  });
}

function probe(view: "mindmap" | "flowchart") {
  let api!: ReturnType<typeof useNodeEdit>;
  const Probe = () => {
    api = useNodeEdit(view, "doc-1", () => undefined);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  return api;
}

const block = (id: string) => useDocumentStore.getState().document.blocks.find((b) => b.id === id)!;

beforeEach(() => {
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
  flushPendingEdits();
});

describe.each(["mindmap", "flowchart"] as const)("%s node drafts", (view) => {
  const id = view === "mindmap" ? "c1" : "s1";

  it("registers under node:<doc>:<block> while editing", () => {
    const api = probe(view);
    expect(hasPendingDraft("doc-1", id)).toBe(false);
    api.startEdit(block(id));
    api.setEditDraft("Edited");
    expect(nodeDraftKey("doc-1", id)).toBe(`node:doc-1:${id}`);
    expect(hasPendingDraft("doc-1", id)).toBe(true);
    expect(listPendingDraftBlockIds("doc-1")).toEqual([id]);
    expect(hasPendingDraft("doc-1", "c2")).toBe(false); // unrelated block
    expect(hasPendingDraft("doc-2", id)).toBe(false); // other document
  });

  it("is no longer pending after commit", () => {
    const api = probe(view);
    api.startEdit(block(id));
    api.setEditDraft("Edited");
    expect(api.commitEdit()).toBe(true);
    expect(hasPendingDraft("doc-1", id)).toBe(false);
    expect(block(id).content).toBe("Edited");
  });

  it("is no longer pending after cancel", () => {
    const api = probe(view);
    api.startEdit(block(id));
    api.setEditDraft("Edited");
    api.cancelEdit();
    expect(hasPendingDraft("doc-1", id)).toBe(false);
    expect(hasPendingEdits()).toBe(false);
  });

  it("flushPendingEdits commits and clears the draft", () => {
    const api = probe(view);
    api.startEdit(block(id));
    api.setEditDraft("Flushed");
    expect(flushPendingEdits().failures).toEqual([]);
    expect(hasPendingDraft("doc-1", id)).toBe(false);
    expect(block(id).content).toBe("Flushed");
  });
});

describe("other registered draft keys", () => {
  it("lists text block drafts and ignores per-document grid drafts", () => {
    setPendingEdit("text:doc-1:t1", () => undefined);
    setPendingEdit("grid:doc-1", () => undefined);
    expect(hasPendingDraft("doc-1", "t1")).toBe(true);
    expect(listPendingDraftBlockIds("doc-1")).toEqual(["t1"]);
    clearPendingEdit("text:doc-1:t1");
    clearPendingEdit("grid:doc-1");
    expect(hasPendingDraft("doc-1", "t1")).toBe(false);
  });

  it("hasPendingGridDraft is true only for the document's own grid:<doc> key", () => {
    expect(hasPendingGridDraft("doc-1")).toBe(false);
    setPendingEdit("grid:doc-1", () => undefined);
    setPendingEdit("node:doc-2:c1", () => undefined);
    expect(hasPendingGridDraft("doc-1")).toBe(true);
    expect(hasPendingGridDraft("doc-2")).toBe(false);
    expect(hasPendingGridDraft("doc")).toBe(false);
    clearPendingEdit("grid:doc-1");
    clearPendingEdit("node:doc-2:c1");
    expect(hasPendingGridDraft("doc-1")).toBe(false);
  });

  it("counts a kept older draft", () => {
    let fail = true;
    const older = () => {
      if (fail) throw new Error("no");
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    setPendingEdit("node:doc-1:c1", older);
    setPendingEdit("node:doc-1:c1", () => undefined); // older one fails, is kept as #preserved
    clearPendingEdit("node:doc-1:c1");
    expect(hasPendingDraft("doc-1", "c1")).toBe(true);
    fail = false;
    flushPendingEdits();
    spy.mockRestore();
    expect(hasPendingDraft("doc-1", "c1")).toBe(false);
  });
});
