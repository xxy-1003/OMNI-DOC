/**
 * Grid view block selection, tested headlessly (node env): renderToStaticMarkup
 * with a preset store, plus the exported pure handlers.
 * Requirements 2.7, 4.16.
 */
import React, { createElement, type KeyboardEvent, type MouseEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import type { OmniDocument } from "@shared/document";

import { GridView } from "../components/grid/GridView";
import { handleGridCellEscape, handleGridGutterClick } from "../components/grid/selectionHandlers";
import { OmniDocumentSchema } from "../core/document";
import { createTable } from "../core/document/tableUtils";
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
      // The Grid shows tables only. The paragraph stays in the document and is never drawn here.
      { id: "t1", type: "table", content: createTable(2, 2) },
      { id: "p1", type: "paragraph", content: "one" },
      { id: "t2", type: "table", content: createTable(2, 2) },
      { id: "t3", type: "table", content: createTable(2, 2) },
    ],
    relationships: [],
    views: {},
  });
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

const render = () => renderToStaticMarkup(createElement(GridView));
const sel = () => useSelectionStore.getState().selectedBlockIds;
const select = (ids: string[]) => useSelectionStore.getState().setSelection(ids);

const click = (mods: { shift?: boolean; ctrl?: boolean; meta?: boolean } = {}, inner = false) =>
  ({
    target: { closest: () => (inner ? {} : null) },
    shiftKey: !!mods.shift,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
  }) as unknown as MouseEvent<HTMLElement>;

const key = (k: string) => ({ key: k }) as unknown as KeyboardEvent<HTMLElement>;

/** Opening tags of the sheet wrappers (one per shown sheet) that carry the selected class. */
const selectedRows = (html: string) =>
  [...html.matchAll(/<div class="grid-sheet[^"]*"[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes("is-block-selected"));

/** Markup of the spreadsheet cells only, with the class attribute removed. */
const cellState = (html: string) =>
  [...html.matchAll(/<td [^>]*>/g)].map((m) => m[0].replace(/ class="[^"]*"/, "")).join("\n");

describe("Grid view block selection", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
    useSelectionStore.getState().clearSelection();
  });

  it("renders no selected rows when nothing is selected", () => {
    expect(selectedRows(render())).toHaveLength(0);
  });

  it("shows only tables: one tab per table, blocks of other views are not drawn", () => {
    const html = render();
    expect((html.match(/role="tab"/g) ?? []).length).toBe(3);
    expect(html).toContain('data-block-id="t1"');
    expect(html).not.toContain('data-block-id="p1"');
  });

  it("marks the shown sheet with .is-block-selected only when it is selected", () => {
    select(["t2", "t3"]); // not the sheet on screen (t1)
    expect(selectedRows(render())).toHaveLength(0);
    select(["t1", "t3"]);
    const rows = selectedRows(render());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('data-block-id="t1"');
  });

  it("selects a table Block as one Block", () => {
    handleGridGutterClick(click(), "t1");
    expect(sel()).toEqual(["t1"]);
    const rows = selectedRows(render());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('data-block-id="t1"');
    // Only the row is selected; the table's inner cells are not separate selections.
    expect((render().match(/is-block-selected/g) ?? []).length).toBe(1);
  });

  it("gutter click selects, Shift extends a range, Ctrl/Cmd toggles", () => {
    handleGridGutterClick(click(), "t1");
    expect(sel()).toEqual(["t1"]);
    // A range runs over the tables this view shows; the paragraph between them is not part of it.
    handleGridGutterClick(click({ shift: true }), "t3");
    expect([...sel()].sort()).toEqual(["t1", "t2", "t3"]);
    handleGridGutterClick(click({ ctrl: true }), "t2");
    expect([...sel()].sort()).toEqual(["t1", "t3"]);
    handleGridGutterClick(click({ meta: true }), "t2");
    expect([...sel()].sort()).toEqual(["t1", "t2", "t3"]);
  });

  it("clicks on inner controls do not change the selection", () => {
    select(["t1"]);
    handleGridGutterClick(click({}, true), "t2");
    expect(sel()).toEqual(["t1"]);
  });

  it("Escape on a block cell clears the selection; other keys do not", () => {
    select(["t1", "t2"]);
    expect(handleGridCellEscape(key("ArrowDown"))).toBe(false);
    expect(handleGridCellEscape(key("Enter"))).toBe(false);
    expect(sel()).toEqual(["t1", "t2"]);
    expect(handleGridCellEscape(key("Escape"))).toBe(true);
    expect(sel()).toEqual([]);
  });

  it("selection does not alter cell navigation state (tab stop, cell selection)", () => {
    const before = cellState(render());
    select(["t1"]);
    handleGridGutterClick(click({ shift: true }), "t3");
    const after = cellState(render());
    expect(after).toBe(before);
    expect(after).toContain('tabindex="0"');
    expect(after).not.toContain('aria-selected="true"');
  });

  it("selecting does not edit the document", () => {
    const before = useDocumentStore.getState().document;
    handleGridGutterClick(click(), "t1");
    expect(useDocumentStore.getState().document).toBe(before);
  });
});
