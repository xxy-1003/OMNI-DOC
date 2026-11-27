/**
 * Mocked-provider end-to-end tests for Selected_Context: selectionStore -> chatStore ->
 * chat handler (fake req/res, mocked provider, real pipeline) -> documentStore.
 * Requirements 2.7, 2.8, 4.3, 5.7.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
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

import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { useProposalStore } from "../store/proposalStore";
import { createChatStore } from "../store/chatStore";
import { createChatHandler } from "../../server/src/routes/chat";
import type { AIProvider } from "../../server/src/services/aiProvider";

function makeDoc(): OmniDocument {
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "paragraph", content: "Hello" },
      { id: "b2", type: "paragraph", content: "World" },
      { id: "b3", type: "paragraph", content: "Third" },
      { id: "b4", type: "paragraph", content: "Fourth" },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as OmniDocument;
}

const MESSAGE = "Fix the first block and also rewrite the world paragraph";
const QUOTE = "rewrite the world paragraph";

const updB1 = { op: "updateBlock", id: "b1", changes: { content: "Hello 2" } };
const updB2 = { op: "updateBlock", id: "b2", changes: { content: "World 2" } };
const updB4 = { op: "updateBlock", id: "b4", changes: { content: "Fourth 2" } };

function output(operations: unknown[], scopeExpansion?: unknown): string {
  return JSON.stringify({
    reply: "Done.",
    operations,
    ...(scopeExpansion ? { scopeExpansion } : {}),
  });
}

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn(async () => {
    const i = Math.min(generateJson.mock.calls.length - 1, outputs.length - 1);
    return outputs[i];
  });
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

/** Chat store whose sendChat runs the real chat handler with fake req/res. */
function makeEnv(provider: AIProvider) {
  const requests: ChatRequest[] = [];
  const statuses: number[] = [];
  const handler = createChatHandler({
    provider,
    getApiKey: () => "test-key",
    maxPromptChars: 200000,
    now: () => 1_700_000_000_000,
    log: () => undefined,
  });
  let n = 0;
  const store = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      let status = 200;
      let body: unknown;
      const res = {
        status(code: number) {
          status = code;
          return res;
        },
        json(payload: unknown) {
          body = payload;
          return res;
        },
      };
      await handler({ body: structuredClone(req) } as never, res as never);
      statuses.push(status);
      const payload = body as { message?: string } & Partial<AssistantResponse>;
      if (status !== 200) throw new Error(payload.message ?? `HTTP ${status}`);
      return payload as AssistantResponse;
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
  return { store, requests, statuses };
}

const docStore = () => useDocumentStore.getState();

/** Send only proposes. This is the user choosing Apply (and approving a change to original text). */
async function approveLatest(store: ReturnType<typeof createChatStore>) {
  const assistant = [...store.getState().messages].reverse().find((m) => m.role === "assistant" && m.proposalId);
  await store.getState().applyProposal(assistant!.proposalId!, true);
}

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
  useSelectionStore.setState({ selectedBlockIds: [] });
  useProposalStore.getState().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
});

describe("end to end: no selection", () => {
  it("sends no selectedContext and lets any Block change", async () => {
    const { provider, generateJson } = providerOf(output([updB1, updB4]));
    const { store, requests, statuses } = makeEnv(provider);

    await store.getState().send("Update the first and last blocks");
    expect(docStore().document.blocks[0]).toMatchObject({ content: "Hello" }); // not applied yet
    await approveLatest(store);

    expect("selectedContext" in requests[0]).toBe(false);
    expect(statuses).toEqual([200]);
    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(docStore().document.blocks[0]).toMatchObject({ content: "Hello 2" });
    expect(docStore().document.blocks[3]).toMatchObject({ content: "Fourth 2" });
    expect(store.getState().messages.some((m) => m.role === "error")).toBe(false);
  });
});

describe("end to end: selection only", () => {
  it("changes the selected Block and leaves the others deeply equal", async () => {
    const before = structuredClone(docStore().document);
    useSelectionStore.getState().setSelection(["b1"]);
    const { provider } = providerOf(output([updB1]));
    const { store, requests } = makeEnv(provider);

    await store.getState().send("Fix this block");
    expect(docStore().document).toEqual(before); // not applied yet
    await approveLatest(store);

    expect(requests[0].selectedContext).toEqual({ blockIds: ["b1"] });
    const after = docStore().document;
    expect(after.blocks[0]).toMatchObject({ content: "Hello 2" });
    expect(after.blocks.slice(1)).toEqual(before.blocks.slice(1));
    expect(store.getState().messages.some((m) => m.role === "error")).toBe(false);
  });
});

describe("end to end: valid expansion", () => {
  it("applies the expanded change with no prompt and can undo it", async () => {
    const before = structuredClone(docStore().document);
    useSelectionStore.getState().setSelection(["b1"]);
    const expansion = { targets: ["b2"], userRequestQuote: QUOTE };
    const { provider, generateJson } = providerOf(output([updB1, updB2], expansion));
    const { store, statuses } = makeEnv(provider);

    await store.getState().send(MESSAGE);
    expect(docStore().document).toEqual(before); // not applied yet
    await approveLatest(store);

    expect(statuses).toEqual([200]);
    expect(generateJson).toHaveBeenCalledTimes(1);
    const after = docStore().document;
    expect(after.blocks[0]).toMatchObject({ content: "Hello 2" });
    expect(after.blocks[1]).toMatchObject({ content: "World 2" });
    expect(after.blocks.slice(2)).toEqual(before.blocks.slice(2));

    const messages = store.getState().messages;
    expect(messages.some((m) => m.role === "error")).toBe(false);
    expect(store.getState().pending).toBeNull();
    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant?.change).toBeDefined();
    expect(assistant?.expansionNotice?.quote).toBe(QUOTE);

    await store.getState().undo(assistant!.change!.recordId);
    expect(docStore().document.blocks).toEqual(before.blocks);
  });
});

describe("end to end: unrequested out-of-scope change", () => {
  it("retries once, then gives 502 and leaves the Document unchanged", async () => {
    const before = structuredClone(docStore().document);
    useSelectionStore.getState().setSelection(["b1"]);
    const bad = output([updB1, updB2]);
    const { provider, generateJson } = providerOf(bad, bad);
    const { store, statuses } = makeEnv(provider);

    await store.getState().send("Fix this block");

    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(statuses).toEqual([502]);
    expect(docStore().document).toEqual(before);
    expect(docStore().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(store.getState().messages.some((m) => m.role === "error")).toBe(true);
    expect(store.getState().messages.some((m) => m.role === "assistant")).toBe(false);
  });
});
