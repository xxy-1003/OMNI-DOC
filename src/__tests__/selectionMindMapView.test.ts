/**
 * Mind Map view: Block selection rendering and gesture handlers.
 * Requirements 2.7, 4.16.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OmniDocument } from "@shared/document";

import { MindMapView } from "../components/mindmap/MindMapView";
import {
  isNodeClick,
  selectNodeFromGesture,
  clearSelectionOnEscape,
} from "../components/mindmap/selectionHandlers";
import { useSelectionStore } from "../store/selectionStore";
import { useDocumentStore } from "../store/documentStore";
import { OmniDocumentSchema } from "../core/document";

const none = { shift: false, ctrlOrMeta: false };

function makeDoc(): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "a", type: "concept", content: "Alpha" },
      { id: "b", type: "concept", content: "Beta" },
      { id: "c", type: "concept", content: "Gamma" },
    ],
    relationships: [],
    views: {},
  });
}

const sel = () => useSelectionStore.getState().selectedBlockIds;
// zustand renders from getInitialState() on the server, so copy the preset
// state into that object before rendering.
const render = () => {
  Object.assign(useDocumentStore.getInitialState(), useDocumentStore.getState());
  Object.assign(useSelectionStore.getInitialState(), useSelectionStore.getState());
  return renderToStaticMarkup(createElement(MindMapView));
};
const selectedCount = (html: string) => (html.match(/is-block-selected/g) ?? []).length;

describe("Mind Map view selection", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc] });
    useSelectionStore.getState().clearSelection();
  });

  it("renders no selected nodes when nothing is selected", () => {
    const html = render();
    expect(html).toContain("Alpha");
    expect(selectedCount(html)).toBe(0);
  });

  it("renders .is-block-selected only on selected nodes", () => {
    useSelectionStore.getState().setSelection(["a", "c"]);
    const html = render();
    expect(selectedCount(html)).toBe(2);
    expect(html).toContain("Alpha");
    expect(html).toContain("Gamma");
    // the unselected node's <g> has no selected class
    const betaGroup = html.split("<g ").find((g) => g.includes(">Beta<"));
    expect(betaGroup).toBeDefined();
    expect(betaGroup!.split(">")[0]).not.toContain("is-block-selected");
  });

  it("plain click selects one node, Ctrl/Cmd toggles, Shift selects a range", () => {
    selectNodeFromGesture("a", none);
    expect(sel()).toEqual(["a"]);
    selectNodeFromGesture("c", { shift: false, ctrlOrMeta: true });
    expect(sel()).toEqual(["a", "c"]);
    selectNodeFromGesture("a", { shift: false, ctrlOrMeta: true });
    expect(sel()).toEqual(["c"]);
    selectNodeFromGesture("a", { shift: true, ctrlOrMeta: false });
    expect([...sel()].sort()).toEqual(["a", "b", "c"]);
  });

  it("a release past the drag threshold is not a click and leaves the selection unchanged", () => {
    useSelectionStore.getState().setSelection(["b"]);
    const moved = Math.hypot(10, 10);
    // Same decision the pointer-up handler makes.
    if (isNodeClick(moved)) selectNodeFromGesture("a", none);
    expect(isNodeClick(moved)).toBe(false);
    expect(sel()).toEqual(["b"]);
    expect(isNodeClick(0)).toBe(true);
    expect(isNodeClick(3.9)).toBe(true);
  });

  it("Escape clears the selection; other keys do not", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    expect(clearSelectionOnEscape("Enter")).toBe(false);
    expect(sel()).toEqual(["a", "b"]);
    expect(clearSelectionOnEscape("Escape")).toBe(true);
    expect(sel()).toEqual([]);
  });

  it("selection does not alter document content or edge/edit state in the markup", () => {
    const before = useDocumentStore.getState().document;
    const unselected = render();
    selectNodeFromGesture("b", none);
    const html = render();
    expect(selectedCount(html)).toBe(1);
    expect(useDocumentStore.getState().document).toBe(before);
    // Only the selected class differs; no edit input or selected edge appears.
    expect(html.replace(/ is-block-selected/g, "")).toBe(unselected);
    expect(html).not.toContain("graph-node__edit-input");
    expect(html).not.toContain("graph-edge--selected");
  });
});
