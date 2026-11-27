/**
 * Selection chip, tested headlessly (node env). Requirements 2.7, 2.8.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import type { OmniDocument } from "@shared/document";

import { SelectionChip } from "../components/chat/SelectionChip";
import { selectionChipModel } from "../components/chat/selectionChipModel";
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
      { id: "p1", type: "paragraph", content: "one" },
      { id: "p2", type: "paragraph", content: "two" },
    ],
    relationships: [],
    views: {},
  });
}

// Use the live snapshot as the server snapshot so the render reflects preset state.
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

describe("selectionChipModel", () => {
  const doc = makeDoc();

  it("is hidden for an empty selection", () => {
    expect(selectionChipModel([], doc)).toEqual({ visible: false, label: "" });
  });

  it("is hidden when no selected id exists in the document", () => {
    expect(selectionChipModel(["gone"], doc).visible).toBe(false);
  });

  it("uses the singular label for one block", () => {
    expect(selectionChipModel(["p1"], doc)).toEqual({ visible: true, label: "1 block selected" });
  });

  it("uses the plural label for several blocks", () => {
    expect(selectionChipModel(["p1", "p2"], doc)).toEqual({ visible: true, label: "2 blocks selected" });
  });
});

describe("SelectionChip markup", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
    useSelectionStore.getState().clearSelection();
  });

  it("renders nothing without a selection", () => {
    expect(renderToStaticMarkup(createElement(SelectionChip))).toBe("");
  });

  it("renders role status and a Clear selection button when blocks are selected", () => {
    useSelectionStore.getState().setSelection(["p1", "p2"]);
    const html = renderToStaticMarkup(createElement(SelectionChip));
    expect(html).toContain('role="status"');
    expect(html).toContain("2 blocks selected");
    expect(html).toMatch(/<button[^>]*aria-label="Clear selection"/);
  });
});
