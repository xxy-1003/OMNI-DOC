/**
 * Scope-expansion flow (selectionStore -> chatStore -> chat handler with a mocked provider ->
 * documentStore), quote-helper examples, and a source scan for the removed confirmation flow.
 * Requirements 2.7, 4.3, 4.14, 4.16, 4.17.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";
import { AssistantResponseSchema, ChangeSetSchema } from "@shared/assistant/changeSet";
import { checkExpansionQuote, normalizeForQuote } from "@shared/assistant/scope";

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

/** Chat store whose sendChat runs the real handler; `afterServer` runs before the response is applied. */
function makeEnv(provider: AIProvider, afterServer?: () => void) {
  const handler = createChatHandler({
    provider,
    getApiKey: () => "test-key",
    maxPromptChars: 200000,
    now: () => 1_700_000_000_000,
    log: () => undefined,
  });
  let n = 0;
  return createChatStore({
    sendChat: async (req: ChatRequest) => {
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
      if (status !== 200) throw new Error(`HTTP ${status}`);
      afterServer?.();
      return body as AssistantResponse;
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
}

const docStore = () => useDocumentStore.getState();

function editBlock(id: string, content: string) {
  const doc = docStore().document;
  useDocumentStore.setState({
    document: {
      ...doc,
      blocks: doc.blocks.map((b) => (b.id === id ? { ...b, content } : b)),
    } as OmniDocument,
  });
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

describe("expansion flow with a mocked provider", () => {
  const expansion = { targets: ["b2"], userRequestQuote: QUOTE };

  it("proposes first, applies once after approval, shows the notice and Undo, and undo restores the Document", async () => {
    const before = structuredClone(docStore().document);
    useSelectionStore.getState().setSelection(["b1"]);
    const { provider, generateJson } = providerOf(output([updB1, updB2], expansion));
    const store = makeEnv(provider);

    await store.getState().send(MESSAGE);

    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(store.getState().pending).toBeNull();
    // Send only proposes: the document and the saved file are untouched.
    expect(docStore().document).toEqual(before);
    expect(docStore().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    const proposalId = store.getState().messages.find((m) => m.role === "assistant")!.proposalId!;
    expect(useProposalStore.getState().get(proposalId)?.status).toBe("pending");

    // The change edits original paragraphs, so the user must confirm.
    await store.getState().applyProposal(proposalId, true);
    expect(docStore().undoLog).toHaveLength(1);
    expect(docStore().document.blocks[0]).toMatchObject({ content: "Hello 2" });
    expect(docStore().document.blocks[1]).toMatchObject({ content: "World 2" });
    const messages = store.getState().messages;
    expect(messages.some((m) => m.role === "error")).toBe(false);
    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant?.expansionNotice).toEqual({ quote: QUOTE, blockCount: 1 });
    expect(assistant?.change?.recordId).toBeDefined();

    await store.getState().undo(assistant!.change!.recordId);
    expect(docStore().document.blocks).toEqual(before.blocks);
  });

  it("reports a Block edited by hand after the apply as a Conflict on undo and keeps the edit", async () => {
    useSelectionStore.getState().setSelection(["b1"]);
    const { provider } = providerOf(output([updB1, updB2], expansion));
    const store = makeEnv(provider);
    await store.getState().send(MESSAGE);
    await store.getState().applyProposal(store.getState().messages.find((m) => m.role === "assistant")!.proposalId!, true);
    const assistant = store.getState().messages.find((m) => m.role === "assistant")!;

    editBlock("b2", "World typed by hand");
    await store.getState().undo(assistant.change!.recordId);

    const after = store.getState().messages.find((m) => m.id === assistant.id)!;
    expect(after.conflict?.conflicts.length).toBeGreaterThan(0);
    expect(after.conflict?.conflicts.some((c) => c.kind === "modified" && c.key.includes("b2"))).toBe(true);
    expect(docStore().document.blocks[1]).toMatchObject({ content: "World typed by hand" });
    expect(docStore().undoLog[0].status).toBe("applied");
  });

  it("rejects an expansion whose quote is not in the sent message and leaves the Document unchanged", async () => {
    const before = structuredClone(docStore().document);
    useSelectionStore.getState().setSelection(["b1"]);
    const bad = { targets: ["b2"], userRequestQuote: "something never said" };
    const { provider } = providerOf(output([updB1, updB2], bad), output([updB1, updB2], bad));
    const store = makeEnv(provider);

    await store.getState().send(MESSAGE);

    expect(docStore().document).toEqual(before);
    expect(docStore().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(store.getState().messages.some((m) => m.role === "error")).toBe(true);

    // The store itself also rejects it.
    const result = await docStore().applyAssistantChangeSet(
      "doc-1",
      {
        operations: [
          {
            op: "updateBlock",
            id: "b2",
            expected: { type: "paragraph", content: "World" },
            changes: { content: "World 2" },
          },
        ],
      } as never,
      { selectedBlockIds: ["b1"], sentMessage: MESSAGE, scopeExpansion: bad, confirmedSourceChange: true },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("out-of-scope");
    expect(docStore().document).toEqual(before);
    expect(docStore().undoLog).toHaveLength(0);
  });

  it("rejects a stale change for an expansion apply and leaves Document and Undo_Log unchanged", async () => {
    useSelectionStore.getState().setSelection(["b1"]);
    const { provider } = providerOf(output([updB1, updB2], expansion));
    const store = makeEnv(provider, () => editBlock("b2", "Typed between send and apply"));
    const beforeApply = structuredClone(makeDoc());
    beforeApply.blocks[1] = { id: "b2", type: "paragraph", content: "Typed between send and apply" };

    await store.getState().send(MESSAGE);
    const proposalId = store.getState().messages.find((m) => m.role === "assistant")!.proposalId!;
    // Applying is refused: the document changed after the request was made.
    await store.getState().applyProposal(proposalId, true);

    expect(docStore().document.blocks).toEqual(beforeApply.blocks);
    expect(docStore().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(useProposalStore.getState().get(proposalId)?.status).toBe("pending");
    expect(useProposalStore.getState().get(proposalId)?.lastError).toMatch(/changed/i);
  });

  it("rejects a stale change for an ordinary apply and leaves Document and Undo_Log unchanged", async () => {
    useSelectionStore.getState().setSelection(["b1"]);
    const { provider } = providerOf(output([updB1]));
    const store = makeEnv(provider, () => editBlock("b1", "Typed between send and apply"));

    await store.getState().send("Fix this block");
    const proposalId = store.getState().messages.find((m) => m.role === "assistant")!.proposalId!;
    await store.getState().applyProposal(proposalId, true);

    expect(docStore().document.blocks[0]).toMatchObject({ content: "Typed between send and apply" });
    expect(docStore().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(useProposalStore.getState().get(proposalId)?.status).toBe("pending");
    expect(useProposalStore.getState().get(proposalId)?.lastError).toBeTruthy();
  });
});

describe("normalizeForQuote and checkExpansionQuote", () => {
  const selected = [{ id: "b1", texts: ["Hello"] }];

  it("normalizes case and whitespace", () => {
    expect(normalizeForQuote("  Rewrite\t THE\n World  ")).toBe("rewrite the world");
  });

  it("accepts case and whitespace differences", () => {
    expect(checkExpansionQuote("REWRITE   the\nWorld Paragraph", MESSAGE, selected)).toEqual({ ok: true });
    expect(checkExpansionQuote(QUOTE, "  FIX the first block and ALSO   rewrite the world paragraph ", selected)).toEqual({ ok: true });
  });

  it("rejects a 2-character quote", () => {
    expect(checkExpansionQuote("wo", MESSAGE, selected)).toEqual({ ok: false, reason: "too-short" });
  });

  it("rejects a punctuation-only quote", () => {
    expect(checkExpansionQuote("...!?", "Do it ...!? now", selected)).toEqual({
      ok: false,
      reason: "no-letter-or-digit",
    });
  });

  it("rejects a selection-only quote", () => {
    expect(checkExpansionQuote("hello", "Say hello please", selected)).toEqual({
      ok: false,
      reason: "selection-only",
    });
    expect(
      checkExpansionQuote("intro-block", "Change intro-block please", [
        { id: "intro-block", texts: ["Hello"] },
      ]),
    ).toEqual({
      ok: false,
      reason: "selection-only",
    });
  });

  it("rejects a quote absent from the message", () => {
    expect(checkExpansionQuote("something else", MESSAGE, selected)).toEqual({
      ok: false,
      reason: "not-in-message",
    });
  });
});

describe("removed confirmation flow", () => {
  // Built from parts so that this file does not contain the identifiers verbatim.
  const removed = [
    ["pending", "Confirmation"],
    ["confirm", "OutOfScope"],
    ["discard", "OutOfScope"],
    ["OutOfScope", "Prompt"],
    ["canonical", "ChangeSetKey"],
    ["change", "SetKey"],
    ["Awaiting", "Confirmation"],
    ["outOfScope", "Allowed"],
    ["outOfScope", "Reason"],
    ["outOfScope", "Confirmation"],
  ].map((p) => p.join(""));

  function walk(dir: string, out: string[]) {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist") continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.(ts|tsx|js|jsx|css)$/.test(name)) out.push(full);
    }
  }

  it("leaves no removed identifier in src, shared, or server/src", () => {
    const root = resolve(__dirname, "..", "..");
    const files: string[] = [];
    for (const d of ["src", "shared", join("server", "src")]) walk(join(root, d), files);
    const self = resolve(__filename);
    const hits: string[] = [];
    for (const f of files) {
      if (resolve(f) === self) continue;
      const text = readFileSync(f, "utf8");
      for (const id of removed) if (text.includes(id)) hits.push(`${f}: ${id}`);
    }
    expect(hits).toEqual([]);
  });

  it("has no outOfScope field on AssistantResponseSchema", () => {
    expect(Object.keys(AssistantResponseSchema.shape)).not.toContain("outOfScope");
    expect(Object.keys(AssistantResponseSchema.shape).sort()).toEqual(
      ["changeSet", "documentId", "intent", "reply", "scopeExpansion", "targetView", "updateBlockIds", "warnings"],
    );
  });

  it("keeps the ChangeSetSchema keys", () => {
    expect(Object.keys(ChangeSetSchema.shape)).toMatchInlineSnapshot(`
      [
        "operations",
      ]
    `);
  });
});
