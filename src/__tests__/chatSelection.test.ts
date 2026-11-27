/**
 * Selected_Context request building in the chat store (Requirements 2.7, 2.8, 2.9).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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

import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore, MAX_SELECTED_BLOCKS } from "../store/chatStore";

function makeDoc(count: number): OmniDocument {
  return {
    id: "doc-1",
    title: "T",
    blocks: Array.from({ length: count }, (_, i) => ({
      id: `b${i + 1}`,
      type: "paragraph" as const,
      content: `c${i + 1}`,
    })),
    relationships: [],
    views: {},
  } as unknown as OmniDocument;
}

function seed(doc: OmniDocument) {
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
}

const ok = (): AssistantResponse => ({ documentId: "doc-1", reply: "ok", changeSet: { operations: [] } });

function makeStore(responses: (AssistantResponse | Error)[] = []) {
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
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
  return { store, requests };
}

beforeEach(() => {
  seed(makeDoc(5));
  useSelectionStore.setState({ selectedBlockIds: [] });
});

describe("Selected_Context request building", () => {
  it("includes the selection in document order", async () => {
    useSelectionStore.getState().setSelection(["b4", "b2", "b3"]);
    const { store, requests } = makeStore();
    await store.getState().send("hi");
    expect(requests[0].selectedContext).toEqual({ blockIds: ["b2", "b3", "b4"] });
  });

  it("omits the field when the selection is empty", async () => {
    const { store, requests } = makeStore();
    await store.getState().send("hi");
    expect("selectedContext" in requests[0]).toBe(false);
  });

  it("drops ids that no longer exist in the Document", async () => {
    // Set the raw state to bypass the store's own pruning.
    useSelectionStore.setState({ selectedBlockIds: ["gone", "b1", "ghost"] });
    const { store, requests } = makeStore();
    await store.getState().send("hi");
    expect(requests[0].selectedContext).toEqual({ blockIds: ["b1"] });
  });

  it("omits the field when every selected id is stale", async () => {
    useSelectionStore.setState({ selectedBlockIds: ["gone"] });
    const { store, requests } = makeStore();
    await store.getState().send("hi");
    expect("selectedContext" in requests[0]).toBe(false);
  });

  it("does not send more than 500 selected blocks", async () => {
    const doc = makeDoc(MAX_SELECTED_BLOCKS + 1);
    seed(doc);
    useSelectionStore.setState({ selectedBlockIds: doc.blocks.map((b) => b.id) });
    const { store, requests } = makeStore();
    await store.getState().send("hi");
    expect(requests).toHaveLength(0);
    expect(store.getState().messages.some((m) => m.role === "error")).toBe(true);
  });

  it("sends exactly 500 selected blocks", async () => {
    const doc = makeDoc(MAX_SELECTED_BLOCKS);
    seed(doc);
    useSelectionStore.setState({ selectedBlockIds: doc.blocks.map((b) => b.id) });
    const { store, requests } = makeStore();
    await store.getState().send("hi");
    expect(requests).toHaveLength(1);
    expect(requests[0].selectedContext?.blockIds).toHaveLength(MAX_SELECTED_BLOCKS);
  });

  it("carries no selectedContext on a send after clearSelection", async () => {
    useSelectionStore.getState().setSelection(["b1", "b2"]);
    const { store, requests } = makeStore();
    await store.getState().send("first");
    useSelectionStore.getState().clearSelection();
    await store.getState().send("second");
    expect(requests[0].selectedContext).toEqual({ blockIds: ["b1", "b2"] });
    expect("selectedContext" in requests[1]).toBe(false);
  });

  it("reads the selection at retry time, not the original one", async () => {
    useSelectionStore.getState().setSelection(["b1"]);
    const { store, requests } = makeStore([new Error("boom")]);
    await store.getState().send("hi");
    const failed = store.getState().messages.find((m) => m.role === "error");
    const user = store.getState().messages.find((m) => m.role === "user");
    expect(failed).toBeDefined();
    useSelectionStore.getState().setSelection(["b3", "b2"]);
    await store.getState().retry((failed?.retryForMessageId ? failed.id : user!.id));
    expect(requests).toHaveLength(2);
    expect(requests[0].selectedContext).toEqual({ blockIds: ["b1"] });
    expect(requests[1].selectedContext).toEqual({ blockIds: ["b2", "b3"] });
    expect(requests[1].message).toBe("hi");
  });
});
