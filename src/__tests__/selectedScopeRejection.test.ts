/**
 * Rejection and acceptance tests for the Selected_Context scope rules, in the server
 * pipeline (runAssistant with a mocked provider) and in the Document_Store.
 * Requirements 2.7, 4.14, 5.7.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet, ChatRequest } from "@shared/assistant/changeSet";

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
}));

import { useDocumentStore, type ApplyAssistantOptions } from "../store/documentStore";
import { withApproval } from "./helpers/approval";
import { useSelectionStore } from "../store/selectionStore";
import { registerBeforeDocumentChange } from "../store/documentLifecycle";
import { runAssistant } from "../../server/src/services/assistantPipeline";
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

function request(over: Partial<ChatRequest> = {}): ChatRequest {
  return {
    message: MESSAGE,
    document: makeDoc(),
    view: "text",
    history: [],
    selectedContext: { blockIds: ["b1"] },
    ...over,
  } as ChatRequest;
}

const updateB2 = { op: "updateBlock", id: "b2", changes: { content: "World 2" } };
const updateB1 = { op: "updateBlock", id: "b1", changes: { content: "Hello 2" } };
const expansionB2 = { targets: ["b2"], userRequestQuote: QUOTE };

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

/** Both attempts return the same invalid output: expect one retry, then 502. */
async function expectRejected(operations: unknown[], scopeExpansion?: unknown, req = request()) {
  const bad = output(operations, scopeExpansion);
  const { provider, generateJson } = providerOf(bad, bad);
  const result = await runAssistant({ request: req, provider });
  expect(generateJson).toHaveBeenCalledTimes(2);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.status).toBe(502);
  expect("changeSet" in result).toBe(false);
}

describe("pipeline: out-of-selection changes without scopeExpansion", () => {
  it.each([
    ["update", updateB2],
    ["delete", { op: "deleteBlock", id: "b2" }],
    ["move", { op: "moveBlock", id: "b2", toIndex: 3 }],
  ])("rejects an out-of-selection %s (retry once, then 502)", async (_name, op) => {
    await expectRejected([op]);
  });

  it("accepts a valid second output after an invalid first one", async () => {
    const { provider, generateJson } = providerOf(output([updateB2]), output([updateB1]));
    const result = await runAssistant({ request: request(), provider });
    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.changeSet.operations).toHaveLength(1);
      expect(result.scopeExpansion).toBeUndefined();
    }
  });

  it("rejects setTitle with a selection even with a valid expansion", async () => {
    await expectRejected([{ op: "setTitle", title: "New" }], expansionB2);
  });
});

describe("pipeline: invalid expansions", () => {
  it("rejects a quote present only in history", async () => {
    await expectRejected(
      [updateB2],
      { targets: ["b2"], userRequestQuote: "change the world block" },
      request({
        history: [{ role: "user", text: "Please change the world block" }],
      }),
    );
  });

  it("rejects a quote present only in a Block", async () => {
    await expectRejected([updateB2], { targets: ["b2"], userRequestQuote: "Fourth" });
  });

  it("rejects a quote that is too short", async () => {
    await expectRejected([updateB2], { targets: ["b2"], userRequestQuote: "wo" });
  });

  it("rejects a quote that is only the selection text", async () => {
    await expectRejected(
      [updateB2],
      { targets: ["b2"], userRequestQuote: "Hello" },
      request({ message: "Hello and also world" }),
    );
  });

  it("rejects an unknown target", async () => {
    await expectRejected([updateB2], { targets: ["nope"], userRequestQuote: QUOTE });
  });
});

describe("pipeline: accepted outputs", () => {
  it("accepts a valid expansion with one provider call and returns scopeExpansion", async () => {
    const { provider, generateJson } = providerOf(output([updateB1, updateB2], expansionB2));
    const result = await runAssistant({ request: request(), provider });
    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.scopeExpansion).toEqual(expansionB2);
  });

  it("omits scopeExpansion when there are no violations", async () => {
    const { provider } = providerOf(output([updateB1], expansionB2));
    const result = await runAssistant({ request: request(), provider });
    expect(result.ok).toBe(true);
    if (result.ok) expect("scopeExpansion" in result).toBe(false);
  });

  it("omits scopeExpansion when there is no selection", async () => {
    const { provider } = providerOf(output([updateB2], expansionB2));
    const result = await runAssistant({
      request: request({ selectedContext: undefined }),
      provider,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect("scopeExpansion" in result).toBe(false);
  });
});

describe("store: applyAssistantChangeSet scope checks", () => {
  const store = () => withApproval(useDocumentStore.getState());

  const cs = (...ops: unknown[]): ChangeSet => ({ operations: ops }) as ChangeSet;
  const upd = (id: string, from: string, to: string) => ({
    op: "updateBlock",
    id,
    expected: { type: "paragraph", content: from },
    changes: { content: to },
  });
  const updB1 = upd("b1", "Hello", "Hello 2");
  const updB2 = upd("b2", "World", "World 2");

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
    useSelectionStore.setState({ selectedBlockIds: ["b1"] });
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
  });

  async function expectRejectedAtomically(
    changeSet: ChangeSet,
    options: ApplyAssistantOptions,
    reason: string,
  ) {
    const docBefore = structuredClone(store().document);
    const logBefore = [...store().undoLog];
    const result = await store().applyAssistantChangeSet("doc-1", changeSet, options);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("out-of-scope");
      if (result.error.kind === "out-of-scope") expect(result.error.reason).toBe(reason);
    }
    expect(store().document).toEqual(docBefore);
    expect(store().undoLog).toEqual(logBefore);
    expect(mockSave).not.toHaveBeenCalled();
  }

  const base = { selectedBlockIds: ["b1"], sentMessage: MESSAGE };

  it("rejects with expansion-missing", async () => {
    await expectRejectedAtomically(cs(updB2), base, "expansion-missing");
  });

  it("rejects with targets-invalid", async () => {
    await expectRejectedAtomically(
      cs(updB2),
      { ...base, scopeExpansion: { targets: ["nope"], userRequestQuote: QUOTE } },
      "targets-invalid",
    );
  });

  it("rejects with quote-invalid", async () => {
    await expectRejectedAtomically(
      cs(updB2),
      {
        selectedBlockIds: ["b1"],
        sentMessage: "Hello and world",
        scopeExpansion: { targets: ["b2"], userRequestQuote: "Hello" },
      },
      "quote-invalid",
    );
  });

  it("rejects with quote-not-in-message", async () => {
    await expectRejectedAtomically(
      cs(updB2),
      { ...base, scopeExpansion: { targets: ["b2"], userRequestQuote: "something never said" } },
      "quote-not-in-message",
    );
  });

  it("rejects with not-covered", async () => {
    await expectRejectedAtomically(
      cs(updB2),
      { ...base, scopeExpansion: { targets: ["b3"], userRequestQuote: QUOTE } },
      "not-covered",
    );
  });

  it("rejects a quote taken from a different message", async () => {
    await expectRejectedAtomically(
      cs(updB2),
      {
        ...base,
        sentMessage: "An earlier request about something else",
        scopeExpansion: expansionB2,
      },
      "quote-not-in-message",
    );
  });

  it("accepts a valid expansion with the sent message", async () => {
    const result = await store().applyAssistantChangeSet("doc-1", cs(updB1, updB2), {
      ...base,
      scopeExpansion: expansionB2,
    });
    expect(result.ok).toBe(true);
    expect(store().document.blocks[1]).toMatchObject({ content: "World 2" });
    expect(store().undoLog).toHaveLength(1);
  });

  it("applies an in-selection Change_Set with no expansion", async () => {
    const result = await store().applyAssistantChangeSet("doc-1", cs(updB1), base);
    expect(result.ok).toBe(true);
    expect(store().document.blocks[0]).toMatchObject({ content: "Hello 2" });
  });

  it("still runs the stale check on an expansion apply", async () => {
    const unregister = registerBeforeDocumentChange(() => {
      const doc = store().document;
      useDocumentStore.setState({
        document: {
          ...doc,
          blocks: doc.blocks.map((b) => (b.id === "b2" ? { ...b, content: "Typed by user" } : b)),
        } as OmniDocument,
      });
    });
    try {
      const logBefore = [...store().undoLog];
      const result = await store().applyAssistantChangeSet("doc-1", cs(updB2), {
        ...base,
        scopeExpansion: expansionB2,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("stale");
      expect(store().document.blocks[1]).toMatchObject({ content: "Typed by user" });
      expect(store().undoLog).toEqual(logBefore);
    } finally {
      unregister();
    }
  });

  it("ignores a selection changed in selectionStore after send", async () => {
    useSelectionStore.setState({ selectedBlockIds: ["b2", "b3"] });
    // The snapshot (b1) still governs: updating b2 without expansion is rejected.
    await expectRejectedAtomically(cs(updB2), base, "expansion-missing");
    // And an in-snapshot change is still applied.
    const result = await store().applyAssistantChangeSet("doc-1", cs(updB1), base);
    expect(result.ok).toBe(true);
  });

  it("rejects atomically a server-valid Change_Set that fails the client check against a differing sentMessage", async () => {
    const { provider } = providerOf(output([updateB1, updateB2], expansionB2));
    const served = await runAssistant({ request: request(), provider });
    expect(served.ok).toBe(true);
    if (!served.ok) return;
    await expectRejectedAtomically(
      served.changeSet,
      {
        selectedBlockIds: ["b1"],
        sentMessage: "Fix the first block only",
        scopeExpansion: served.scopeExpansion,
      },
      "quote-not-in-message",
    );
  });
});
