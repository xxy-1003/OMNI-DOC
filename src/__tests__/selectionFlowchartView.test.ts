/**
 * Flowchart view block selection (headless: renderToStaticMarkup + exported handlers).
 * Requirements 2.7, 4.16.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import type { OmniDocument } from "@shared/document";

import { OmniDocumentSchema, deleteRelationship } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import {
  selectFlowchartNode,
  toggleFlowchartEdge,
  flowchartKeyAction,
} from "../components/flowchart/selectionHandlers";

const ids = ["a", "b", "c", "d"];
const none = { shift: false, ctrlOrMeta: false };
const sel = () => useSelectionStore.getState().selectedBlockIds;

function makeDoc(): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: ids.map((b) => ({ id: b, type: "process", content: `step ${b}` })),
    relationships: [
      { id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "next" },
      { id: "r2", sourceBlockId: "b", targetBlockId: "c", type: "next" },
    ],
    views: {},
  });
}

/** Returns the opening tag of the node group for block `id`. */
function nodeTag(html: string, id: string): string {
  const blockIndex = ids.indexOf(id);
  const tags = html.match(/<g class="graph-node [^>]*>/g) ?? [];
  const tag = tags[blockIndex];
  if (!tag) throw new Error(`node ${id} not rendered`);
  return tag;
}

// zustand reads getInitialState() as the server snapshot, so during
// renderToStaticMarkup it would ignore state preset with setState(). Use the
// live snapshot as the server snapshot so the render reflects the preset store.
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

const render = () => renderToStaticMarkup(createElement(FlowchartView));

describe("Flowchart view selection", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
    useSelectionStore.getState().clearSelection();
  });

  it("renders selected nodes with .is-block-selected and aria-selected=true", () => {
    useSelectionStore.getState().setSelection(["b", "c"]);
    const html = render();
    for (const id of ["b", "c"]) {
      const tag = nodeTag(html, id);
      expect(tag).toContain("is-block-selected");
      expect(tag).toContain('aria-selected="true"');
    }
    for (const id of ["a", "d"]) {
      const tag = nodeTag(html, id);
      expect(tag).not.toContain("is-block-selected");
      expect(tag).toContain('aria-selected="false"');
    }
  });

  it("renders no selected node when nothing is selected", () => {
    const html = render();
    expect(html).toContain("graph-node");
    expect(html).not.toContain("is-block-selected");
  });

  it("plain click selects only the clicked node", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    selectFlowchartNode("c", ids, none);
    expect(sel()).toEqual(["c"]);
  });

  it("Shift click selects the range in document order", () => {
    selectFlowchartNode("a", ids, none);
    selectFlowchartNode("c", ids, { shift: true, ctrlOrMeta: false });
    expect([...sel()].sort()).toEqual(["a", "b", "c"]);
  });

  it("Ctrl/Cmd click toggles a node", () => {
    selectFlowchartNode("a", ids, none);
    selectFlowchartNode("c", ids, { shift: false, ctrlOrMeta: true });
    expect(sel()).toEqual(["a", "c"]);
    selectFlowchartNode("a", ids, { shift: false, ctrlOrMeta: true });
    expect(sel()).toEqual(["c"]);
  });

  it("Escape maps to the escape action (which clears selection)", () => {
    expect(flowchartKeyAction("Escape", null)).toEqual({ type: "escape" });
    expect(flowchartKeyAction("Escape", "r1")).toEqual({ type: "escape" });
  });

  it("edge selection does not select a Block", () => {
    useSelectionStore.getState().setSelection(["a"]);
    const edge = toggleFlowchartEdge(null, "r1");
    expect(edge).toBe("r1");
    expect(sel()).toEqual(["a"]);
    useSelectionStore.getState().clearSelection();
    toggleFlowchartEdge(null, "r2");
    expect(sel()).toEqual([]);
    const html = render();
    expect(html).toContain("graph-node");
    expect(html).not.toContain("is-block-selected");
  });

  it("clicking the selected edge again deselects it", () => {
    expect(toggleFlowchartEdge("r1", "r1")).toBeNull();
    expect(toggleFlowchartEdge("r1", "r2")).toBe("r2");
  });

  it("Delete/Backspace on a selected edge targets only that edge", () => {
    useSelectionStore.getState().setSelection(["a"]);
    for (const key of ["Delete", "Backspace"]) {
      expect(flowchartKeyAction(key, "r1")).toEqual({ type: "delete-edge", edgeId: "r1" });
    }
    const before = useDocumentStore.getState().document;
    const after = deleteRelationship(before, "r1");
    expect(after.blocks).toEqual(before.blocks);
    expect(after.relationships.map((r) => r.id)).toEqual(["r2"]);
    expect(sel()).toEqual(["a"]);
  });

  it("Delete/Backspace with no selected edge does nothing, even with selected Blocks", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    expect(flowchartKeyAction("Delete", null)).toBeNull();
    expect(flowchartKeyAction("Backspace", null)).toBeNull();
    expect(flowchartKeyAction("Enter", "r1")).toBeNull();
    expect(useDocumentStore.getState().document.blocks).toHaveLength(4);
    expect(sel()).toEqual(["a", "b"]);
  });
});
