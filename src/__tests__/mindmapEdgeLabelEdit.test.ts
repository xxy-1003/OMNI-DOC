/**
 * Mind Map label editor for Related links: rename a labelled link, and label a new unlabelled one.
 * The editor reuses the Flowchart hook (useEdgeLabelEdit), so commits go through the pending-edit
 * registry and documentStore.updateRelationship, the normal save path.
 */
import React, { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const saved: OmniDocument[] = [];
vi.mock("../services/api", () => ({
  saveDocument: async (d: OmniDocument) => {
    saved.push(d);
    return d;
  },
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
import { useSelectionStore } from "../store/selectionStore";
import { MindMapView } from "../components/mindmap/MindMapView";
import { useEdgeLabelEdit } from "../components/flowchart/useEdgeLabelEdit";
import { isMindMapLabelEditable, labelEditorBox, LABEL_EDIT_W } from "../components/mindmap/mindmapEdgeLabels";
import { flushPendingEdits, hasPendingEdits } from "../components/shared/pendingEdits";
import type { RoutedEdge } from "../components/mindmap/edgeRouting";

const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const original = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => original(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = original;
});

const cast = () =>
  OmniDocumentSchema.parse({
    id: "doc-mm",
    title: "Cast",
    schemaVersion: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    blocks: [
      { id: "root", type: "concept", content: "Characters" },
      { id: "maya", type: "concept", content: "Maya Chen" },
      { id: "leo", type: "concept", content: "Leo Tan" },
      { id: "nora", type: "concept", content: "Nora Chen" },
      { id: "vale", type: "concept", content: "Dr. Vale" },
    ],
    relationships: [
      { id: "pc1", sourceBlockId: "root", targetBlockId: "maya", type: "parent-child" },
      { id: "pc2", sourceBlockId: "root", targetBlockId: "leo", type: "parent-child" },
      { id: "pc3", sourceBlockId: "root", targetBlockId: "nora", type: "parent-child" },
      { id: "pc4", sourceBlockId: "root", targetBlockId: "vale", type: "parent-child" },
      { id: "friend", sourceBlockId: "leo", targetBlockId: "maya", type: "related", label: "friend of" },
      { id: "imprisons", sourceBlockId: "vale", targetBlockId: "nora", type: "related", label: "imprisons" },
    ],
    views: {},
  });

const seed = (doc: OmniDocument) => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, error: null });
  useSelectionStore.getState().clearSelection();
};
const render = () => renderToStaticMarkup(createElement(MindMapView));
const rel = (id: string) => useDocumentStore.getState().document.relationships.find((r) => r.id === id)!;
const labelText = (html: string, id: string) => new RegExp(`data-edge-label="${id}"[^>]*>([^<]*)<`).exec(html)?.[1];
const editor = () => {
  let api!: ReturnType<typeof useEdgeLabelEdit>;
  const Probe = () => {
    api = useEdgeLabelEdit("doc-mm", () => undefined);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  return api;
};

beforeEach(() => {
  saved.length = 0;
  seed(cast());
  flushPendingEdits();
});

describe("Mind Map Related link labels", () => {
  it("only Related links are label-editable", () => {
    expect(isMindMapLabelEditable({ type: "related" })).toBe(true);
    expect(isMindMapLabelEditable({ type: "parent-child" })).toBe(false);
  });

  it("renames a labelled link through the store and saves it", async () => {
    expect(labelText(render(), "friend")).toBe("friend of");
    const api = editor();
    api.startEdit("friend", rel("friend").label);
    api.setEditDraft("close friends");
    expect(hasPendingEdits()).toBe(true);
    expect(rel("friend").label).toBe("friend of");
    expect(flushPendingEdits().failures).toEqual([]);
    expect(rel("friend")).toMatchObject({ sourceBlockId: "leo", targetBlockId: "maya", type: "related", label: "close friends" });
    expect(labelText(render(), "friend")).toBe("close friends");
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(saved.at(-1)?.relationships.find((r) => r.id === "friend")?.label).toBe("close friends");
  });

  it("labels a new unlabelled link and keeps the reverse link and its label", async () => {
    const added = await useDocumentStore.getState().addRelationship("nora", "vale", "related");
    expect(added.ok).toBe(true);
    const id = (added as { relationshipId: string }).relationshipId;
    const before = render();
    expect(before).toContain(`data-edge-id="${id}"`);
    expect(labelText(before, id)).toBeUndefined();

    const api = editor();
    api.startEdit(id, rel(id).label);
    api.setEditDraft("discovers his crimes");
    expect(flushPendingEdits().failures).toEqual([]);
    expect(rel(id)).toMatchObject({ sourceBlockId: "nora", targetBlockId: "vale", label: "discovers his crimes" });
    expect(rel("imprisons")).toMatchObject({ sourceBlockId: "vale", targetBlockId: "nora", label: "imprisons" });
    const after = render();
    expect(labelText(after, id)).toBe("discovers his crimes");
    expect(labelText(after, "imprisons")).toBe("imprisons");
    await new Promise((r) => setTimeout(r, 0));
    expect(saved.at(-1)?.relationships.find((r) => r.id === id)?.label).toBe("discovers his crimes");
  });

  it("an empty draft removes the label, and the unchanged label writes nothing", () => {
    const api = editor();
    api.startEdit("friend", "friend of");
    api.setEditDraft("friend of");
    const docBefore = useDocumentStore.getState().document;
    flushPendingEdits();
    expect(useDocumentStore.getState().document).toBe(docBefore);
    api.startEdit("friend", "friend of");
    api.setEditDraft("   ");
    flushPendingEdits();
    expect(rel("friend").label).toBeUndefined();
  });

  it("places the editor on the label, beside a bracket lane, or at the midpoint", () => {
    const withLabel = { id: "a", kind: "bracket", path: "", segments: [], label: { x: 300, y: 120, anchor: "start", box: { x: 300, y: 112, width: 60, height: 16 } } } as unknown as RoutedEdge;
    expect(labelEditorBox(withLabel, { x: 0, y: 0 })).toEqual({ x: 300, y: 108, width: LABEL_EDIT_W, height: 24 });
    const bare = { id: "b", kind: "bracket", path: "", segments: [], laneX: 410, span: { top: 200, bottom: 300 } } as unknown as RoutedEdge;
    expect(labelEditorBox(bare, { x: 0, y: 0 })).toEqual({ x: 416, y: 238, width: LABEL_EDIT_W, height: 24 });
    expect(labelEditorBox(undefined, { x: 500, y: 100 })).toEqual({ x: 500 - LABEL_EDIT_W / 2, y: 88, width: LABEL_EDIT_W, height: 24 });
  });

  it("the Mind Map wires double-click and the toolbar button to the shared editor, for Related links only", () => {
    const src = readFileSync("src/components/mindmap/MindMapView.tsx", "utf8");
    expect(src).toContain('from "../flowchart/useEdgeLabelEdit"');
    expect(src).toMatch(/onDoubleClick=\{\(e\) => \{\s*e\.stopPropagation\(\);\s*if \(!isLabelEditable\) return;/);
    expect(src).toContain('selectedEdge.label ? "Edit label" : "Add label"');
    expect(src).toContain('aria-label="Link label"');
    expect(src).toContain("onBlur={edgeEdit.commitEdit}");
  });
});
