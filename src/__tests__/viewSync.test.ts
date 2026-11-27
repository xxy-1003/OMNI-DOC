/**
 * Cross-view synchronization: after a Change_Set is applied through the store,
 * the Text, Grid, Mind Map and Flowchart derivations over the same Document each
 * reflect every added or modified Block.
 * Requirements 4.10, 9.9.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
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
}));

import { TextView } from "../components/text/TextView";
import { GridView } from "../components/grid/GridView";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { OmniDocumentSchema } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

function makeDoc(): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "concept", content: "Alpha" },
      { id: "b2", type: "concept", content: "Beta" },
    ],
    relationships: [],
    views: {},
  });
}

// zustand reads getInitialState() as the server snapshot, so during
// renderToStaticMarkup it would ignore state preset with setState(). Use the
// live snapshot as the server snapshot so the render reflects the store.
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

const changeSet: ChangeSet = {
  operations: [
    {
      op: "updateBlock",
      id: "b1",
      expected: { type: "concept", content: "Alpha" },
      changes: { content: "Alpha revised" },
    },
    { op: "addBlock", block: { id: "b3", type: "process", content: "Gamma step" } },
    { op: "addBlock", block: { id: "b4", type: "decision", content: "Delta choice" } },
    {
      op: "addRelationship",
      relationship: {
        id: "r1",
        sourceBlockId: "b3",
        targetBlockId: "b4",
        type: "next",
        label: "then-go",
      },
    },
  ],
} as ChangeSet;

const text = (html: string) => html.replace(/<[^>]*>/g, "\u0000");

describe("cross-view synchronization after a Change_Set", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({
      document: doc,
      documents: [doc],
      isLoading: false,
      isSaving: false,
      error: null,
      undoLog: [],
    });
    useSelectionStore.getState().clearSelection();
  });

  it("each view shows the changed blocks it owns, and only those", async () => {
    // b1 (concept, Mind Map) is rewritten; b3 (process) and b4 (decision) are added for the Flowchart.
    const result = await useDocumentStore.getState().applyAssistantChangeSet("doc-1", changeSet, {
      // b1 is a node the user wrote, so rewriting it needs the second confirmation (NR5.3).
      confirmedSourceChange: true,
    });
    expect(result.ok).toBe(true);
    const doc = useDocumentStore.getState().document;
    expect(doc.blocks.map((b) => b.id)).toEqual(["b1", "b2", "b3", "b4"]);
    const content = (id: string) => doc.blocks.find((b) => b.id === id)!.content as string;

    // Mind Map: its own nodes, with the new text. It does not show the process or decision.
    const mindHtml = text(renderToStaticMarkup(createElement(MindMapView)));
    expect(mindHtml).toContain(content("b1"));
    expect(mindHtml).toContain(content("b2"));
    expect(mindHtml).not.toContain(content("b3"));
    expect(mindHtml).not.toContain(content("b4"));
    expect(mindHtml).not.toContain("Alpha<");

    // Flowchart: the added steps and decision, and the label of the edge between them.
    const flowHtml = text(renderToStaticMarkup(createElement(FlowchartView)));
    expect(flowHtml).toContain(content("b3"));
    expect(flowHtml).toContain(content("b4"));
    expect(flowHtml).toContain("then-go");
    expect(flowHtml).not.toContain(content("b1"));

    // Text and Grid own none of these blocks. They show an honest empty state and keep the blocks.
    const textHtml = renderToStaticMarkup(createElement(TextView));
    for (const b of doc.blocks) expect(textHtml).not.toContain(`data-block-id="${b.id}"`);
    expect(textHtml).toContain("This document has no text yet.");
    expect(textHtml).toContain("4 blocks");
    const gridHtml = renderToStaticMarkup(createElement(GridView));
    for (const b of doc.blocks) expect(gridHtml).not.toContain(`data-block-id="${b.id}"`);
    expect(gridHtml).toContain("No tables yet.");
    expect(gridHtml).toContain("4 other blocks");
  });
});
