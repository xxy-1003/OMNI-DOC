/**
 * NR13.1 (design §12): the open Documents sidebar has "+ New document" at the top and lists
 * documents most recent first. Rendered to static markup with the real store state.
 * The sidebar is opened through AppShell's `initialShowDocs` seam (the app never sets it).
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const api = vi.hoisted(() => ({
  saveDocument: vi.fn(),
  getDocument: vi.fn(),
  getAllDocuments: vi.fn(),
  createDocument: vi.fn(),
  deleteDocument: vi.fn(),
  getDocumentHistory: vi.fn(),
  restoreDocumentVersion: vi.fn(),
}));

vi.mock("../services/api", () => ({
  ...api,
  checkBackendHealth: async () => ({ success: true }),
  generateAIDocument: vi.fn(),
  editAIDocument: vi.fn(),
  sendChatMessage: vi.fn(),
  ChatApiError: class ChatApiError extends Error {},
}));

import { OmniDocumentSchema } from "../core/document";
import { AppShell } from "../components/shell/AppShell";
import { useDocumentStore } from "../store/documentStore";
import { useChatStore } from "../store/chatStore";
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

function makeDoc(id: string, title: string, updatedAt: string): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title,
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
    blocks: [],
    relationships: [],
    views: {},
  });
}

const render = (open = true) =>
  renderToStaticMarkup(
    createElement(AppShell, { mode: "text", onModeChange: () => {}, children: null, initialShowDocs: open })
  );
const sidebarOf = (markup: string) => markup.slice(markup.indexOf('<aside class="docs-sidebar"'), markup.indexOf("</aside>"));
const titlesInOrder = (sidebar: string) =>
  [...sidebar.matchAll(/<li class="docs-sidebar__item[^"]*"><button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

const oldest = makeDoc("d-old", "Oldest", "2026-01-01T00:00:00.000Z");
const middle = makeDoc("d-mid", "Middle", "2026-02-01T00:00:00.000Z");
const newest = makeDoc("d-new", "Newest", "2026-03-01T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  useSelectionStore.setState({ selectedBlockIds: [] });
  useChatStore.setState({ messages: [], pending: null, expanded: false, draft: "", activeView: "text" });
  useDocumentStore.setState({
    document: middle,
    documents: [oldest, newest, middle],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
});

describe("Documents sidebar (NR13.1)", () => {
  it("is not rendered while closed", () => {
    expect(render(false)).not.toContain("docs-sidebar");
  });

  it("renders '+ New document' before the document list", () => {
    const sidebar = sidebarOf(render());
    const newAt = sidebar.indexOf("+ New document");
    const listAt = sidebar.indexOf("docs-sidebar__list");
    expect(newAt).toBeGreaterThan(-1);
    expect(listAt).toBeGreaterThan(newAt);
    expect(sidebar).toMatch(/<button[^>]*docs-sidebar__new[^>]*>\+ New document<\/button>/);
  });

  it("lists documents most recently updated first", () => {
    expect(titlesInOrder(sidebarOf(render()))).toEqual(["Newest", "Middle", "Oldest"]);
  });

  it("orders documents with equal updatedAt by title, and keeps an invalid date from breaking the list", () => {
    const same = "2026-03-01T00:00:00.000Z";
    useDocumentStore.setState({
      documents: [makeDoc("t-b", "Bravo", same), makeDoc("t-a", "Alpha", same), newest],
    });
    // Newest and the two ties share one timestamp, so the order is by title.
    expect(titlesInOrder(sidebarOf(render()))).toEqual(["Alpha", "Bravo", "Newest"]);

    const broken = { ...oldest, id: "d-bad", title: "Bad date", updatedAt: "not a date" } as OmniDocument;
    useDocumentStore.setState({ documents: [broken, newest, middle] });
    const titles = titlesInOrder(sidebarOf(render()));
    expect([...titles].sort()).toEqual(["Bad date", "Middle", "Newest"]);
  });

  it("marks only the active (open) document", () => {
    const sidebar = sidebarOf(render());
    expect(sidebar.match(/docs-sidebar__item--active/g)).toHaveLength(1);
    expect(sidebar).toMatch(/docs-sidebar__item docs-sidebar__item--active"><button[^>]*>Middle<\/button>/);
  });

  it("marks no document when the open document is not in the list", () => {
    useDocumentStore.setState({ document: makeDoc("unsaved", "Unsaved", "2026-04-01T00:00:00.000Z") });
    expect(sidebarOf(render())).not.toContain("docs-sidebar__item--active");
  });

  it("shows '+ New document' and an empty message when there are no documents", () => {
    useDocumentStore.setState({ documents: [] });
    const sidebar = sidebarOf(render());
    expect(sidebar).toContain("+ New document");
    expect(sidebar).toContain("No documents yet.");
    expect(sidebar).not.toContain("docs-sidebar__list");
  });

  it("shows '+ New document' and a loading message while loading", () => {
    useDocumentStore.setState({ isLoading: true });
    const sidebar = sidebarOf(render());
    expect(sidebar).toContain("+ New document");
    expect(sidebar).toContain("Loading…");
  });

  it("rendering writes nothing: no API call and the store is unchanged", () => {
    const before = useDocumentStore.getState();
    const documentsBefore = JSON.stringify(before.documents);
    render();
    for (const fn of Object.values(api)) expect(fn).not.toHaveBeenCalled();
    const after = useDocumentStore.getState();
    expect(after.document).toBe(before.document);
    expect(after.documents).toBe(before.documents);
    expect(JSON.stringify(after.documents)).toBe(documentsBefore);
  });
});
