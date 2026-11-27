/**
 * T4.6 (verify): Mind Map and Flowchart show only the blocks they own, report hidden blocks and links,
 * offer only their own connection types, route node edits through the pending-edit registry, and the
 * Mind Map delete re-attaches children to the deleted node's parent.
 * Design 3.1, 10.3. Requirements NR2, NR10.3, NR10.4.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from "vitest";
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
import { reattachPlan } from "../core/views";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { useNodeEdit } from "../components/shared/useNodeEdit";
import { flushPendingEdits, hasPendingEdits } from "../components/shared/pendingEdits";

// zustand's server snapshot ignores state preset with setState(); use the live snapshot instead.
const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

function makeDoc(): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "h1", type: "heading", content: "SrcHeading", level: 1 },
      { id: "p1", type: "paragraph", content: "SrcParagraph" },
      { id: "c1", type: "concept", content: "ConceptOne" },
      { id: "c2", type: "concept", content: "ConceptTwo" },
      { id: "s1", type: "process", content: "StepOne" },
      { id: "s2", type: "decision", content: "StepTwo" },
    ],
    relationships: [
      { id: "r1", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" },
      { id: "r2", sourceBlockId: "s1", targetBlockId: "s2", type: "next" },
      { id: "r3", sourceBlockId: "p1", targetBlockId: "c1", type: "related" }, // joins two views
    ],
    views: {},
  });
}

const setDoc = (doc: OmniDocument) => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
  useSelectionStore.getState().clearSelection();
};
const renderMap = () => renderToStaticMarkup(createElement(MindMapView));
const renderFlow = () => renderToStaticMarkup(createElement(FlowchartView));
const options = (html: string) => [...html.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]);

describe("Mind Map and Flowchart render only owned blocks", () => {
  beforeEach(() => setDoc(makeDoc()));

  it("Mind Map draws concepts and no source or flowchart blocks", () => {
    const html = renderMap();
    expect(html).toContain("ConceptOne");
    expect(html).toContain("ConceptTwo");
    for (const other of ["SrcHeading", "SrcParagraph", "StepOne", "StepTwo"]) expect(html).not.toContain(other);
  });

  it("Flowchart draws process and decision nodes and no source or concept blocks", () => {
    const html = renderFlow();
    expect(html).toContain("StepOne");
    expect(html).toContain("StepTwo");
    for (const other of ["SrcHeading", "SrcParagraph", "ConceptOne", "ConceptTwo"]) expect(html).not.toContain(other);
  });

  it("shows hidden block and hidden link counts", () => {
    const map = renderMap();
    expect(map).toContain("4 other blocks");
    expect(map).toContain("1 link to other views hidden here.");
    const flow = renderFlow();
    expect(flow).toContain("4 other blocks");
    expect(flow).not.toContain("to other views hidden here.");
  });

  it("offers only the view's own connection types", () => {
    expect(options(renderMap())).toEqual(["parent-child", "related"]);
    expect(options(renderFlow())).toEqual(["next", "branch"]);
  });
});

describe("node edits go through the pending-edit registry", () => {
  beforeEach(() => {
    setDoc(makeDoc());
    flushPendingEdits();
  });

  it("holds the draft until flushed, then commits it to the block", () => {
    let api!: ReturnType<typeof useNodeEdit>;
    const Probe = () => {
      api = useNodeEdit("mindmap", "doc-1", () => undefined);
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    const block = useDocumentStore.getState().document.blocks.find((b) => b.id === "c1")!;
    api.startEdit(block);
    api.setEditDraft("Edited concept");
    expect(hasPendingEdits()).toBe(true);
    expect(useDocumentStore.getState().document.blocks.find((b) => b.id === "c1")!.content).toBe("ConceptOne");

    const { failures } = flushPendingEdits();
    expect(failures).toEqual([]);
    expect(hasPendingEdits()).toBe(false);
    expect(useDocumentStore.getState().document.blocks.find((b) => b.id === "c1")!.content).toBe("Edited concept");
  });
});

describe("Mind Map delete re-attaches children to the deleted node's parent", () => {
  it("the view's plan then delete leaves the children under the grandparent", async () => {
    const doc = OmniDocumentSchema.parse({
      ...makeDoc(),
      blocks: [
        { id: "root", type: "concept", content: "Root" },
        { id: "mid", type: "concept", content: "Mid" },
        { id: "a", type: "concept", content: "A" },
        { id: "b", type: "concept", content: "B" },
      ],
      relationships: [
        { id: "e1", sourceBlockId: "root", targetBlockId: "mid", type: "parent-child" },
        { id: "e2", sourceBlockId: "mid", targetBlockId: "a", type: "parent-child" },
        { id: "e3", sourceBlockId: "mid", targetBlockId: "b", type: "parent-child" },
      ],
    });
    setDoc(doc);
    const store = () => useDocumentStore.getState();

    // Same sequence as MindMapView.handleDeleteNode.
    for (const { parentId, childId } of reattachPlan(store().document, "mid")) {
      expect((await store().addRelationship(parentId, childId, "parent-child")).ok).toBe(true);
    }
    await store().deleteContentBlock("mid");

    const after = store().document;
    expect(after.blocks.map((b) => b.id)).toEqual(["root", "a", "b"]);
    const parentChild = after.relationships.filter((r) => r.type === "parent-child").map((r) => [r.sourceBlockId, r.targetBlockId]);
    expect(parentChild).toEqual(expect.arrayContaining([["root", "a"], ["root", "b"]]));
    expect(parentChild).toHaveLength(2);
  });
});
