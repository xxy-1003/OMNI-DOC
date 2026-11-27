/**
 * T9.2 and T9.5: inline formatting in the Text view, Grid cells and labels.
 * Requirements NR11.1, NR11.2, NR11.7, NR11.8. Stored strings are never changed by rendering.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { OmniDocument } from "@shared/document";

import { CellEditor } from "../components/grid/CellEditor";
import { GridView } from "../components/grid/GridView";
import { blockLabel } from "../components/shared/blockUtils";
import { TextBlock, type TextBlockActions } from "../components/text/TextBlock";
import { OmniDocumentSchema, type ContentBlock } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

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

function makeDoc(blocks: Record<string, unknown>[]): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks,
    relationships: [],
    views: {},
  });
}

const noop = () => undefined;
const actions = new Proxy({}, { get: () => noop }) as unknown as TextBlockActions;

function textBlock(block: ContentBlock, isActive: boolean): string {
  return renderToStaticMarkup(
    createElement(TextBlock, {
      block,
      index: 0,
      total: 1,
      documentId: "doc-1",
      relationshipCount: 0,
      isActive,
      isSelected: false,
      readOnly: false,
      focusRequest: null,
      actions,
    })
  );
}

const PARA: ContentBlock = { id: "p1", type: "paragraph", content: "a **bold** *it* `code` end" };

describe("Text display and editing (NR11.1, NR11.2)", () => {
  it("renders bold, italic and code as elements when not edited", () => {
    const html = textBlock(PARA, false);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>it</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).not.toContain("**");
  });

  it("shows the stored string with markers in a plain textarea while edited", () => {
    const html = textBlock(PARA, true);
    expect(html).toContain("<textarea");
    expect(html).toContain("a **bold** *it* `code` end");
    expect(html).not.toContain("<strong>");
  });

  it("renders list items and keeps HTML-like text inert", () => {
    const html = textBlock({ id: "l1", type: "list", content: ["**one**", "<b>x</b>"], ordered: false }, false);
    expect(html).toContain("<strong>one</strong>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("renders table preview cells with formatting", () => {
    const html = textBlock(
      { id: "t1", type: "table", content: { columns: ["**H**"], rows: [["*c*"]] } } as ContentBlock,
      false
    );
    expect(html).toContain("<strong>H</strong>");
    expect(html).toContain("<em>c</em>");
  });
});

describe("Grid cells (NR11.1, NR11.7, NR11.8)", () => {
  const table = { columns: ["**Name**", "Note"], rows: [["`x`", "*soft* <i>no</i>"]] };

  it("renders cells and headers with formatting without changing the stored table", () => {
    const d = makeDoc([{ id: "t1", type: "table", content: table }]);
    useDocumentStore.setState({ document: d, documents: [d], isLoading: false });
    useSelectionStore.getState().clearSelection();
    const html = renderToStaticMarkup(createElement(GridView));
    expect(html).toContain("<strong>Name</strong>");
    expect(html).toContain("<code>x</code>");
    expect(html).toContain("<em>soft</em>");
    expect(html).toContain("&lt;i&gt;no&lt;/i&gt;");
    expect(useDocumentStore.getState().document.blocks[0].content).toEqual(table);
  });

  it("cell input shows the stored string with its markers", () => {
    const html = renderToStaticMarkup(
      createElement(CellEditor, { value: "**b** and *i*", label: "A1", onChange: noop, onCommit: noop, onCancel: noop })
    );
    expect(html).toContain("**b** and *i*");
    expect(html).not.toContain("<strong>");
  });
});

describe("blockLabel (NR11.1)", () => {
  it("removes markers from labels and keeps the stored content", () => {
    const block: ContentBlock = { id: "c1", type: "concept", content: "A **big** idea" };
    expect(blockLabel(block)).toBe("A big idea");
    expect(block.content).toBe("A **big** idea");
  });

  it("removes markers from list previews and leaves plain text alone", () => {
    expect(blockLabel({ id: "l", type: "list", content: ["**a**", "b", "c"] })).toBe("a, b, …");
    expect(blockLabel({ id: "h", type: "heading", content: "Title" })).toBe("Title");
  });
});
