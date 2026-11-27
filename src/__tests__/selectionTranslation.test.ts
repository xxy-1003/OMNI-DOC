/**
 * T4.8: selection translation and highlighting of linked blocks across views (design 8.5, NR4.11).
 * Links come from origin.refs only, never from relationships.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import type { OmniDocument } from "@shared/document";

import { OmniDocumentSchema } from "../core/document";
import { linkedBlockIds, translateSelection } from "../core/views";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { TextView } from "../components/text/TextView";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";

const ref = (blockId: string) => ({ kind: "block" as const, blockId, text: "x", aligned: "x" });
const origin = (...ids: string[]) => ({ method: "ai" as const, refs: ids.map(ref) });

function makeDoc(): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "p1", type: "paragraph", content: "Source one" },
      { id: "p2", type: "paragraph", content: "Source two" },
      { id: "p3", type: "paragraph", content: "Unrelated source" },
      { id: "m1", type: "concept", content: "MapNodeOne", origin: origin("p1") },
      { id: "m2", type: "concept", content: "MapNodeTwo", origin: origin("p1") },
      { id: "m3", type: "concept", content: "MapNodeLinkedByRelOnly" },
      { id: "m4", type: "concept", content: "MapNodeNoSource", origin: origin("ghost") },
      { id: "f1", type: "process", content: "StepOne", origin: origin("p1") },
      { id: "f2", type: "process", content: "StepTwo", origin: origin("p2") },
    ],
    // A relationship must never create a highlight.
    relationships: [{ id: "r1", sourceBlockId: "m3", targetBlockId: "m1", type: "related" }],
    views: {},
  });
}

describe("translateSelection (pure)", () => {
  const doc = makeDoc();

  it("maps a source block to its derived nodes in the target view, via origin.refs", () => {
    expect(translateSelection(["p1"], "text", "mindmap", doc)).toEqual(["m1", "m2"]);
    expect(translateSelection(["p1"], "text", "flowchart", doc)).toEqual(["f1"]);
  });

  it("maps a derived node back to its source", () => {
    expect(translateSelection(["m2"], "mindmap", "text", doc)).toEqual(["p1"]);
    expect(translateSelection(["f2"], "flowchart", "text", doc)).toEqual(["p2"]);
  });

  it("selects nothing for a derived block whose source cannot be resolved", () => {
    expect(translateSelection(["m4"], "mindmap", "text", doc)).toEqual([]);
  });

  it("selects nothing for an unrelated block or a relationship-only neighbour", () => {
    expect(translateSelection(["p3"], "text", "mindmap", doc)).toEqual([]);
    expect(translateSelection(["m3"], "mindmap", "text", doc)).toEqual([]);
    expect(translateSelection(["m1"], "mindmap", "flowchart", doc)).toEqual([]);
  });

  it("linkedBlockIds follows origin.refs in both directions and ignores relationships", () => {
    expect([...linkedBlockIds(["p1"], doc)].sort()).toEqual(["f1", "m1", "m2"]);
    expect([...linkedBlockIds(["m1"], doc)]).toEqual(["p1"]);
    expect(linkedBlockIds(["m4"], doc).size).toBe(0);
    expect(linkedBlockIds(["p3"], doc).size).toBe(0);
    expect(linkedBlockIds(["m3"], doc).size).toBe(0);
  });
});

describe("linked-block highlighting in the rendered views", () => {
  // zustand renders from getInitialState() on the server; copy the preset state into it.
  const render = (view: Parameters<typeof createElement>[0]) => {
    Object.assign(useDocumentStore.getInitialState(), useDocumentStore.getState());
    Object.assign(useSelectionStore.getInitialState(), useSelectionStore.getState());
    return renderToStaticMarkup(createElement(view));
  };
  /** Opening tag of the text block wrapper for `id`. */
  const textTag = (html: string, id: string) => {
    const m = html.match(new RegExp(`<div[^>]*data-block-id="${id}"[^>]*>`));
    if (!m) throw new Error(`block ${id} not rendered`);
    return m[0];
  };
  /** Opening <g> tag of the graph node whose label is `label`. */
  const nodeTag = (html: string, label: string) => {
    const g = html.split("<g ").find((s) => s.includes(`>${label}<`));
    if (!g) throw new Error(`node ${label} not rendered`);
    return "<g " + g.split(">")[0];
  };
  const linkedCount = (html: string) => (html.match(/is-block-linked/g) ?? []).length;

  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
    useSelectionStore.getState().clearSelection();
  });

  it("selecting a source block highlights its derived nodes in the Mind Map and Flowchart", () => {
    useSelectionStore.getState().setSelection(["p1"]);
    const map = render(MindMapView);
    expect(nodeTag(map, "MapNodeOne")).toContain("is-block-linked");
    expect(nodeTag(map, "MapNodeTwo")).toContain("is-block-linked");
    expect(nodeTag(map, "MapNodeLinkedByRelOnly")).not.toContain("is-block-linked");
    expect(nodeTag(map, "MapNodeNoSource")).not.toContain("is-block-linked");
    expect(linkedCount(map)).toBe(2);

    const flow = render(FlowchartView);
    expect(nodeTag(flow, "StepOne")).toContain("is-block-linked");
    expect(nodeTag(flow, "StepTwo")).not.toContain("is-block-linked");
  });

  it("selecting a derived node highlights its source in the Text view", () => {
    useSelectionStore.getState().setSelection(["m1"]);
    const html = render(TextView);
    expect(textTag(html, "p1")).toContain("is-block-linked");
    expect(textTag(html, "p2")).not.toContain("is-block-linked");
    expect(textTag(html, "p3")).not.toContain("is-block-linked");
  });

  it("a derived node with no resolvable source, or an unrelated block, highlights nothing", () => {
    useSelectionStore.getState().setSelection(["m4"]);
    expect(linkedCount(render(TextView))).toBe(0);
    expect(linkedCount(render(MindMapView))).toBe(0);

    useSelectionStore.getState().setSelection(["p3"]);
    expect(linkedCount(render(MindMapView))).toBe(0);
    expect(linkedCount(render(FlowchartView))).toBe(0);
  });

  it("a relationship alone never highlights", () => {
    useSelectionStore.getState().setSelection(["m3"]);
    expect(linkedCount(render(MindMapView))).toBe(0);
    expect(linkedCount(render(TextView))).toBe(0);
  });
});
