/**
 * Phase 2: what the user sees. Components are rendered to static markup with the
 * stores set to a chosen state (the same approach the other component tests use).
 * Clicking, typing, confirming and restoring are covered by the browser run in the sandbox.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
  getDocument: async () => {
    throw new Error("not used");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not used");
  },
  deleteDocument: async () => {
    throw new Error("not used");
  },
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not used");
  },
  checkBackendHealth: async () => ({ success: true }),
  generateAIDocument: async () => {
    throw new Error("not used");
  },
  editAIDocument: async () => {
    throw new Error("not used");
  },
  sendChatMessage: async () => {
    throw new Error("not used");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { OmniDocumentSchema } from "../core/document";
import { AppShell } from "../components/shell/AppShell";
import { HistoryList } from "../components/shell/HistoryList";
import { HistoryMenu } from "../components/shell/HistoryMenu";
import { NewDocumentControl } from "../components/shell/NewDocumentControl";
import { NewDocumentForm } from "../components/shell/NewDocumentForm";
import { WelcomePanel } from "../components/shell/WelcomePanel";
import { InputBar } from "../components/chat/InputBar";
import { TextView } from "../components/text/TextView";
import { GridView } from "../components/grid/GridView";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { useDocumentStore } from "../store/documentStore";
import { useChatStore } from "../store/chatStore";
import { useSelectionStore } from "../store/selectionStore";

// Use the live snapshot as the server snapshot so renders reflect the preset state.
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

function makeDoc(id: string, title: string, updatedAt = "2026-01-01T00:00:00.000Z", blocks = 0): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title,
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
    blocks: Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, type: "paragraph", content: `text ${i}` })),
    relationships: [],
    views: {},
  });
}
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const setStore = (patch: Partial<ReturnType<typeof useDocumentStore.getState>>) => useDocumentStore.setState(patch);

beforeEach(() => {
  useSelectionStore.setState({ selectedBlockIds: [] });
  useChatStore.setState({ messages: [], pending: null, expanded: false, draft: "", activeView: "text" });
  // The app's real starting point: an unsaved empty document and no stored documents.
  setStore({ document: makeDoc("unsaved-start", "Untitled document"), documents: [], isLoading: false, isSaving: false, error: null, undoLog: [] });
});

describe("New document form", () => {
  it("offers a named, labelled field with the default title, and a Create button", () => {
    const markup = html(createElement(NewDocumentForm, { idPrefix: "t" }));
    expect(markup).toContain('aria-label="New document"');
    expect(markup).toMatch(/<label[^>]*for="t-title"[^>]*>Document title<\/label>/);
    expect(markup).toMatch(/<input[^>]*id="t-title"[^>]*value="Untitled document"/);
    expect(markup).toMatch(/<button[^>]*type="submit"[^>]*>Create<\/button>/);
    expect(markup).not.toContain("Cancel"); // only when the caller can cancel
  });

  it("shows Cancel when it can be cancelled", () => {
    expect(html(createElement(NewDocumentForm, { onCancel: () => {} }))).toContain(">Cancel<");
  });
});

describe("header: + New and History", () => {
  it("shows a closed + New button next to the title, with no form until it is opened", () => {
    const markup = html(createElement(NewDocumentControl));
    expect(markup).toContain("+ New");
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("new-doc-form");
  });

  it("the shell has + New and History in the header, in addition to the existing controls", () => {
    const markup = html(createElement(AppShell, { mode: "text", onModeChange: () => {}, children: null }));
    expect(markup).toContain("+ New");
    expect(markup).toContain(">History<");
    for (const label of ["Text", "Grid", "Mind Map", "Flowchart", "Documents"]) expect(markup).toContain(`>${label}<`);
    expect(markup).toContain("Untitled document"); // the title button
    expect(markup).not.toContain("docs-sidebar"); // the list stays closed until Documents is clicked
  });

  it("History is disabled with no saved document, and enabled for a saved one", () => {
    expect(html(createElement(HistoryMenu))).toMatch(/<button[^>]*history-menu__button[^>]*disabled=""/);
    const saved = makeDoc("doc-1", "Saved");
    setStore({ document: saved, documents: [saved] });
    const markup = html(createElement(HistoryMenu));
    expect(markup).not.toMatch(/history-menu__button[^>]*disabled/);
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("history-list"); // closed
  });
});

describe("history list states", () => {
  const versions = [
    { versionId: "1700000000002-0002-bbbbbbbb", savedAt: "2026-02-02T10:00:00.000Z", title: "Second draft", blockCount: 4 },
    { versionId: "1700000000001-0001-aaaaaaaa", savedAt: "2026-01-01T10:00:00.000Z", title: "First draft", blockCount: 1 },
  ];
  const render = (props: Partial<React.ComponentProps<typeof HistoryList>> = {}) =>
    html(createElement(HistoryList, { state: { status: "ready", versions }, restoring: null, disabled: false, onRestore: () => {}, ...props }));

  it("shows loading, error and empty states", () => {
    expect(render({ state: { status: "loading" } })).toContain("Loading versions");
    const error = render({ state: { status: "error", message: "Failed to load document history" } });
    expect(error).toContain('role="alert"');
    expect(error).toContain("Failed to load document history");
    expect(render({ state: { status: "ready", versions: [] } })).toContain("No earlier versions yet");
  });

  it("lists every version, newest first, with title, block count and a Restore button", () => {
    const markup = render();
    expect(markup).toContain('aria-label="Earlier versions"');
    expect(markup.indexOf("Second draft")).toBeLessThan(markup.indexOf("First draft"));
    expect(markup).toContain("4 blocks");
    expect(markup).toContain("1 block");
    expect(markup).toContain('data-version-id="1700000000002-0002-bbbbbbbb"');
    expect((markup.match(/>Restore</g) ?? []).length).toBe(2);
    expect(markup).toMatch(/aria-label="Restore the version from [^"]+"/);
  });

  it("disables Restore while loading or restoring, and labels the one in progress", () => {
    expect(render({ disabled: true })).toMatch(/history-list__restore[^>]*disabled=""/);
    const busy = render({ restoring: versions[0].versionId });
    expect(busy).toContain("Restoring…");
    expect((busy.match(/disabled=""/g) ?? []).length).toBe(2);
  });

  it("shows a restore error next to the list", () => {
    expect(render({ notice: "Version not found." })).toContain("Version not found.");
  });
});

describe("welcome panel", () => {
  it("offers to create a document with the default name, and says there are none yet", () => {
    const markup = html(createElement(WelcomePanel, { viewName: "Text" }));
    expect(markup).toContain("Welcome to OMNI");
    expect(markup).toContain("start working in the Text view");
    expect(markup).toContain("Untitled document");
    expect(markup).toContain(">Create<");
    expect(markup).toContain("No documents yet. Create your first one above.");
  });

  it("lists recent documents, most recently updated first, at most five", () => {
    const docs = Array.from({ length: 7 }, (_, i) => makeDoc(`d${i}`, `Doc ${i}`, `2026-01-0${i + 1}T00:00:00.000Z`, i));
    setStore({ documents: docs });
    const markup = html(createElement(WelcomePanel, { viewName: "Grid" }));
    expect((markup.match(/welcome-panel__doc"/g) ?? []).length).toBe(5);
    expect(markup.indexOf("Doc 6")).toBeLessThan(markup.indexOf("Doc 5"));
    expect(markup).not.toContain("Doc 1<");
    expect(markup).toContain("6 blocks");
  });

  it("says when documents could not be loaded", () => {
    setStore({ error: "Failed to retrieve documents" });
    expect(html(createElement(WelcomePanel, { viewName: "Text" }))).toContain("Documents could not be loaded. Is the server running?");
  });
});

describe("every view shows the welcome panel while no saved document is open", () => {
  const views: [string, React.FunctionComponent][] = [
    ["Text", TextView],
    ["Grid", GridView],
    ["Mind Map", MindMapView],
    ["Flowchart", FlowchartView],
  ];

  it.each(views)("%s", (name, View) => {
    const markup = html(createElement(View));
    expect(markup).toContain("Welcome to OMNI");
    expect(markup).toContain(`start working in the ${name} view`);
    expect(markup).toContain("new-doc-form");
    expect(markup).not.toContain("Create, generate or open"); // the old hint is gone
  });

  it.each(views)("%s shows its own content, not the welcome panel, once a document is saved", (_name, View) => {
    const saved = makeDoc("doc-1", "Saved", "2026-01-01T00:00:00.000Z", 1);
    setStore({ document: saved, documents: [saved] });
    expect(html(createElement(View))).not.toContain("Welcome to OMNI");
  });
});

describe("chat Send needs a saved document (T2.5)", () => {
  it("is disabled, with a visible explanation, when no saved document is open", () => {
    const markup = html(createElement(InputBar));
    expect(markup).toMatch(/<button[^>]*chat-send[^>]*disabled=""/);
    expect(markup).toContain("Create or open a document to use the assistant.");
    expect(markup).toContain('role="status"');
    expect(markup).toMatch(/<textarea[^>]*aria-describedby="chat-no-document-hint"/);
    expect(markup).toMatch(/<button[^>]*chat-send[^>]*aria-describedby="chat-no-document-hint"/);
  });

  it("is enabled, with no hint, once a saved document is open", () => {
    const saved = makeDoc("doc-1", "Saved");
    setStore({ document: saved, documents: [saved] });
    const markup = html(createElement(InputBar));
    expect(markup).not.toMatch(/chat-send[^>]*disabled/);
    expect(markup).not.toContain("Create or open a document to use the assistant.");
    expect(markup).not.toContain("aria-describedby");
  });

  it("is disabled again for a document that exists only in memory", () => {
    const saved = makeDoc("doc-1", "Saved");
    setStore({ document: makeDoc("doc-2", "Only in memory"), documents: [saved] });
    expect(html(createElement(InputBar))).toMatch(/chat-send[^>]*disabled=""/);
  });

  it("stays disabled while a request is pending, even with a saved document", () => {
    const saved = makeDoc("doc-1", "Saved");
    setStore({ document: saved, documents: [saved] });
    useChatStore.setState({ pending: { requestId: "r", messageId: "m", sentMessage: "x", selectedBlockIds: [] } });
    expect(html(createElement(InputBar))).toMatch(/chat-send[^>]*disabled=""/);
  });
});
