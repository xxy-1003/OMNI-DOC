/**
 * Text view block selection (headless: renderToStaticMarkup + exported handlers).
 * Requirements 2.7, 4.16.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";

import { OmniDocumentSchema } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { TextView } from "../components/text/TextView";
import { handleTextViewKeyDown, selectTextBlock } from "../components/text/selectionHandlers";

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
    blocks: ids.map((b) => ({ id: b, type: "paragraph", content: `text ${b}` })),
    relationships: [],
    views: {},
  });
}

/** Returns the opening tag of the block wrapper for `id`. */
function blockTag(html: string, id: string): string {
  const match = html.match(new RegExp(`<div[^>]*data-block-id="${id}"[^>]*>`));
  if (!match) throw new Error(`block ${id} not rendered: ${html.slice(0, 1500)}`);
  return match[0];
}

// zustand reads getInitialState() during server rendering. Copy the live
// (preset) state onto that object so renderToStaticMarkup sees it. The test
// file runs in its own module scope, so this does not leak to other files.
const render = () => {
  Object.assign(useDocumentStore.getInitialState(), useDocumentStore.getState());
  Object.assign(useSelectionStore.getInitialState(), useSelectionStore.getState());
  return renderToStaticMarkup(createElement(TextView));
};
const target = (inEditor: boolean) => ({ closest: () => (inEditor ? {} : null) });

describe("Text view selection", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
    useSelectionStore.getState().clearSelection();
  });

  it("renders selected blocks with .is-block-selected and aria-selected=true", () => {
    useSelectionStore.getState().setSelection(["b", "c"]);
    const html = render();
    for (const id of ["b", "c"]) {
      const tag = blockTag(html, id);
      expect(tag).toContain("is-block-selected");
      expect(tag).toContain('aria-selected="true"');
    }
    for (const id of ["a", "d"]) {
      const tag = blockTag(html, id);
      expect(tag).not.toContain("is-block-selected");
      expect(tag).toContain('aria-selected="false"');
    }
  });

  it("renders no selected block when nothing is selected", () => {
    expect(render()).not.toContain("is-block-selected");
  });

  it("plain click selects only the clicked block", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    selectTextBlock("c", none);
    expect(sel()).toEqual(["c"]);
  });

  it("Shift click selects the range from the anchor in document order", () => {
    selectTextBlock("a", none);
    selectTextBlock("c", { shift: true, ctrlOrMeta: false });
    expect([...sel()].sort()).toEqual(["a", "b", "c"]);
  });

  it("Ctrl/Cmd click toggles a block", () => {
    selectTextBlock("a", none);
    selectTextBlock("c", { shift: false, ctrlOrMeta: true });
    expect(sel()).toEqual(["a", "c"]);
    selectTextBlock("a", { shift: false, ctrlOrMeta: true });
    expect(sel()).toEqual(["c"]);
  });

  it("Escape outside an editor clears the selection", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    handleTextViewKeyDown("Escape", target(false));
    expect(sel()).toEqual([]);
  });

  it("Escape inside an editor and other keys keep the selection", () => {
    useSelectionStore.getState().setSelection(["a", "b"]);
    handleTextViewKeyDown("Escape", target(true));
    handleTextViewKeyDown("Enter", target(false));
    expect(sel()).toEqual(["a", "b"]);
  });

  it("editing a selected block leaves the selection untouched", async () => {
    useSelectionStore.getState().setSelection(["b"]);
    const before = useDocumentStore.getState().document;
    // Same effect as a committed draft: block content changes, ids stay.
    useDocumentStore.setState({
      document: {
        ...before,
        blocks: before.blocks.map((b) => (b.id === "b" ? { ...b, content: "edited" } : b)),
      },
    });
    expect(sel()).toEqual(["b"]);
    const tag = blockTag(render(), "b");
    expect(tag).toContain("is-block-selected");
  });
});
