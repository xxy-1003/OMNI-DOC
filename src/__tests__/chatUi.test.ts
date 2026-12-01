/**
 * Headless Chat_UI tests (node env, renderToStaticMarkup).
 * Requirements 1.4, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12, 1.14, 1.15, 9.11.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
  sendChatMessage: async () => { throw new Error("not mocked"); },
}));

import { ChatDock } from "../components/chat/ChatDock";
import { ChatPanel } from "../components/chat/ChatPanel";
import { InputBar } from "../components/chat/InputBar";
import { handleInputKeyDown } from "../components/chat/chatInput";
import type { KeyEventLike } from "../components/chat/chatInput";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore, useChatStore } from "../store/chatStore";
import type { ChatState } from "../store/chatStore";

// Use the live snapshot as the server snapshot so renders reflect preset state.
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

function makeDoc(): OmniDocument {
  return {
    id: "doc-1",
    title: "T",
    blocks: [{ id: "b1", type: "paragraph", content: "one" }],
    relationships: [],
    views: {},
  } as unknown as OmniDocument;
}

const ok = (): AssistantResponse => ({ documentId: "doc-1", reply: "done", changeSet: { operations: [] } });

function makeStore(responses: (AssistantResponse | Error | Promise<AssistantResponse>)[] = []) {
  const requests: ChatRequest[] = [];
  let n = 0;
  const queue = [...responses];
  const store = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      const next = queue.shift() ?? ok();
      if (next instanceof Error) throw next;
      return next;
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    newId: () => `id-${++n}`,
  });
  return { store, requests };
}

/** Copy the data fields of a local store into the global store the components read. */
function mirror(state: ChatState) {
  useChatStore.setState({
    messages: state.messages,
    pending: state.pending,
    expanded: state.expanded,
    draft: state.draft,
    activeView: state.activeView,
  });
}

/** Mirrors what InputBar does on keydown. */
function pressKey(store: ReturnType<typeof makeStore>["store"], event: KeyEventLike) {
  const s = store.getState();
  const action = handleInputKeyDown(event, { draft: s.draft, canSend: s.pending === null });
  if (action === "send") void s.send(s.draft);
  return action;
}

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

beforeEach(() => {
  useDocumentStore.setState({
    document: makeDoc(),
    documents: [makeDoc()],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
  useSelectionStore.setState({ selectedBlockIds: [] });
  useChatStore.setState({ messages: [], pending: null, expanded: false, draft: "", activeView: "text" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("keyboard handling", () => {
  it("Enter submits the draft", async () => {
    const { store, requests } = makeStore();
    store.getState().setDraft("hello");
    expect(pressKey(store, { key: "Enter", shiftKey: false })).toBe("send");
    await vi.waitFor(() => expect(store.getState().pending).toBeNull());
    expect(requests).toHaveLength(1);
    expect(requests[0].message).toBe("hello");
    expect(store.getState().draft).toBe("");
  });

  it("Shift+Enter yields newline and does not submit", async () => {
    const { store, requests } = makeStore();
    store.getState().setDraft("hello");
    expect(pressKey(store, { key: "Enter", shiftKey: true })).toBe("newline");
    await Promise.resolve();
    expect(requests).toHaveLength(0);
    expect(store.getState().messages).toHaveLength(0);
    expect(store.getState().draft).toBe("hello");
  });

  it("Enter does nothing while a request is pending", async () => {
    let release!: (r: AssistantResponse) => void;
    const { store, requests } = makeStore([new Promise<AssistantResponse>((r) => (release = r))]);
    const first = store.getState().send("one");
    expect(store.getState().pending).not.toBeNull();
    store.getState().setDraft("two");
    expect(pressKey(store, { key: "Enter", shiftKey: false })).toBe("none");
    expect(requests).toHaveLength(1);
    release(ok());
    await first;
  });
});

describe("loading, error and retry", () => {
  it("shows the loading indicator and disables Send while pending", async () => {
    let release!: (r: AssistantResponse) => void;
    const { store } = makeStore([new Promise<AssistantResponse>((r) => (release = r))]);
    const sending = store.getState().send("hi");
    mirror(store.getState());

    const bar = html(createElement(InputBar));
    expect(bar).toMatch(/<button[^>]*class="[^"]*chat-send[^"]*"[^>]*disabled=""/);
    const panel = html(createElement(ChatPanel));
    expect(panel).toContain('role="status"');
    expect(panel).toContain("Assistant is working");

    release(ok());
    await sending;
    mirror(store.getState());
    expect(html(createElement(ChatPanel))).not.toContain("Assistant is working");
    expect(html(createElement(InputBar))).not.toMatch(/chat-send[^>]*disabled/);
  });

  it("shows an error message with a Retry control after failure", async () => {
    const { store } = makeStore([new Error("boom")]);
    await store.getState().send("hi");
    mirror(store.getState());

    const msgs = store.getState().messages;
    expect(msgs.map((m) => m.role)).toEqual(["user", "error"]);
    const panel = html(createElement(ChatPanel));
    expect(panel).toContain("boom");
    expect(panel).toMatch(/<button[^>]*>Retry<\/button>/);
    expect(panel).not.toContain("Assistant is working");
  });

  it("Retry is disabled while a retry is pending", async () => {
    let release!: (r: AssistantResponse) => void;
    const { store } = makeStore([new Error("boom"), new Promise<AssistantResponse>((r) => (release = r))]);
    await store.getState().send("hi");
    const errorId = store.getState().messages[1].id;
    const retrying = store.getState().retry(errorId);
    mirror(store.getState());
    // The error message was dropped, so no Retry control remains while pending.
    expect(html(createElement(ChatPanel))).not.toContain(">Retry<");
    release(ok());
    await retrying;
  });

  it("retry resends the last user message without a duplicate", async () => {
    const { store, requests } = makeStore([new Error("boom")]);
    await store.getState().send("please help");
    const error = store.getState().messages.find((m) => m.role === "error")!;
    expect(error.retryForMessageId).toBeDefined();

    await store.getState().retry(error.id);

    expect(requests).toHaveLength(2);
    expect(requests[1].message).toBe("please help");
    expect(requests[1].history).toEqual([]);
    const msgs = store.getState().messages;
    expect(msgs.filter((m) => m.role === "user")).toHaveLength(1);
    expect(msgs.filter((m) => m.role === "error")).toHaveLength(0);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("a timeout shows an error with Retry and clears the loading state", async () => {
    vi.useFakeTimers();
    const { store } = makeStore([new Promise<AssistantResponse>(() => undefined)]);
    void store.getState().send("slow");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.getState().pending).toBeNull();
    mirror(store.getState());
    const panel = html(createElement(ChatPanel));
    expect(panel).toContain("took too long");
    expect(panel).toContain(">Retry<");
  });
});

describe("new conversation", () => {
  it("clears messages and the panel shows the empty state", async () => {
    const { store } = makeStore();
    await store.getState().send("hi");
    expect(store.getState().messages.length).toBeGreaterThan(0);
    mirror(store.getState());
    expect(html(createElement(ChatPanel))).not.toContain("No messages yet");

    store.getState().newConversation();
    expect(store.getState().messages).toEqual([]);
    expect(store.getState().pending).toBeNull();
    mirror(store.getState());
    expect(html(createElement(ChatPanel))).toContain("No messages yet");
  });

  it("drops a response that arrives after the reset", async () => {
    let release!: (r: AssistantResponse) => void;
    const { store } = makeStore([new Promise<AssistantResponse>((r) => (release = r))]);
    const sending = store.getState().send("hi");
    store.getState().newConversation();
    release(ok());
    await sending;
    expect(store.getState().messages).toEqual([]);
    expect(store.getState().pending).toBeNull();
  });
});

describe("expand, collapse and view switch", () => {
  it("keep messages and unsent text", async () => {
    const { store } = makeStore();
    await store.getState().send("first");
    store.getState().setDraft("unsent text");
    const before = store.getState().messages;

    for (const step of [
      () => store.getState().setExpanded(true),
      () => store.getState().setExpanded(false),
      () => store.getState().setActiveView("grid"),
      () => store.getState().setActiveView("mindmap"),
      () => store.getState().setExpanded(true),
    ]) {
      step();
      expect(store.getState().messages).toEqual(before);
      expect(store.getState().draft).toBe("unsent text");
    }

    mirror(store.getState());
    const markup = html(createElement(ChatDock, { mode: "mindmap" }));
    expect(markup).toContain("first");
    expect(markup).toContain("unsent text");
  });

  it("keeps messages in the DOM when collapsed, with hidden set", () => {
    useChatStore.setState({
      messages: [{ id: "m1", role: "user", text: "kept", createdAt: "2026-01-01T00:00:00.000Z" }],
      draft: "draft",
      expanded: false,
    });
    const collapsed = html(createElement(ChatDock, { mode: "text" }));
    expect(collapsed).toMatch(/<section[^>]*hidden=""/);
    expect(collapsed).toContain("kept");
    expect(collapsed).toContain("draft");
    expect(collapsed).toContain("Expand chat");

    useChatStore.setState({ expanded: true });
    const expanded = html(createElement(ChatDock, { mode: "grid" }));
    expect(expanded).not.toMatch(/<section[^>]*hidden/);
    expect(expanded).toContain("kept");
    expect(expanded.match(/>Collapse chat<\/button>/g)).toHaveLength(1);
  });
});

describe("static markup roles and accessible names", () => {
  it("exposes region, log, textarea label, toggle state and buttons", () => {
    useChatStore.setState({ expanded: true });
    const markup = html(createElement(ChatDock, { mode: "text" }));
    expect(markup).toContain('role="region"');
    expect(markup).toContain('aria-label="AI assistant"');
    expect(markup).toContain('aria-label="Chat panel"');
    expect(markup).toContain('role="log"');
    expect(markup).toContain('aria-label="Conversation"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toMatch(/<textarea[^>]*aria-label="Message to assistant"/);
    expect(markup).toMatch(/<button[^>]*aria-expanded="true"[^>]*aria-controls="chat-panel"/);
    expect(markup).toContain('id="chat-panel"');
    expect(markup).toContain("Undo last AI change");
    expect(markup).toContain("New conversation");
    expect(markup).toContain(">Send</button>");
  });

  it("toggle reports aria-expanded=false when collapsed", () => {
    useChatStore.setState({ expanded: false });
    const markup = html(createElement(ChatDock, { mode: "text" }));
    expect(markup).toMatch(/<button[^>]*aria-label="Expand chat"[^>]*aria-expanded="false"/);
  });

  it("renders reply text inertly as text", () => {
    useChatStore.setState({
      expanded: true,
      messages: [{ id: "a1", role: "assistant", text: "<b>x</b>", createdAt: "2026-01-01T00:00:00.000Z" }],
    });
    const markup = html(createElement(ChatPanel));
    expect(markup).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(markup).not.toContain("<b>x</b>");
  });
});
