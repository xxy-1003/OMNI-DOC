/**
 * Document lifecycle hooks — pending drafts must be committed (and saved)
 * before the current document is reloaded or replaced, and a failed commit
 * must abort the lifecycle action.
 *
 * Covers: hook registration, save ordering before document loading and AI
 * requests, list refresh, failure safety, rapid repeated actions, and a
 * control test reproducing the original bug (commit after the action began).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OmniDocument } from "@shared/document";

// ---------------------------------------------------------------------------
// API mock with a shared call log so ordering can be asserted
// ---------------------------------------------------------------------------

const calls: string[] = [];
const serverDocs = new Map<string, OmniDocument>();

const contentOf = (doc: OmniDocument, blockId = "a") =>
  doc.blocks.find((b) => b.id === blockId)?.content;

const mockSave = vi.fn(async (doc: OmniDocument): Promise<OmniDocument> => {
  calls.push(`save:${doc.id}:${JSON.stringify(contentOf(doc))}`);
  serverDocs.set(doc.id, structuredClone(doc));
  return { ...doc };
});
const mockGet = vi.fn(async (id: string): Promise<OmniDocument> => {
  calls.push(`get:${id}`);
  const doc = serverDocs.get(id);
  if (!doc) throw new Error(`no ${id}`);
  return structuredClone(doc);
});
const mockGetAll = vi.fn(async (): Promise<OmniDocument[]> => {
  calls.push("getAll");
  return [...serverDocs.values()].map((d) => structuredClone(d));
});
const mockCreate = vi.fn(async (title: string): Promise<OmniDocument> => {
  calls.push("create");
  return makeDoc("doc-new", title);
});
// Like the server now: nothing is created. The result is a proposal (document + change set).
const mockGenerate = vi.fn(async () => {
  calls.push("generate");
  return {
    document: makeDoc("doc-ai", "AI"),
    changeSet: { operations: [{ op: "addBlock" as const, block: { id: "ai-1", type: "paragraph" as const, content: "AI" }, index: 0 }] },
    message: "AI document proposed.",
    warnings: [] as string[],
  };
});
// Like the server: AI editing reads the *stored* document.
const mockEdit = vi.fn(async (id: string) => {
  calls.push(`edit:${id}`);
  const stored = structuredClone(serverDocs.get(id)!);
  const block = { id: "ai", type: "paragraph" as const, content: "AI" };
  return {
    document: { ...stored, blocks: [...stored.blocks, block] },
    changeSet: { operations: [{ op: "addBlock" as const, block, index: stored.blocks.length }] },
    message: "AI edit proposed.",
    warnings: [] as string[],
  };
});

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGet(id),
  getAllDocuments: () => mockGetAll(),
  createDocument: (title: string) => mockCreate(title),
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: () => mockGenerate(),
  editAIDocument: (id: string) => mockEdit(id),
  // Pulled in transitively via ChatDock -> chatStore; never called in these tests.
  sendChatMessage: async () => {
    throw new Error("sendChatMessage is not used in lifecycle tests");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { OmniDocumentSchema } from "../core/document";
import {
  LifecycleHookError,
  hasBeforeDocumentChangeHook,
  registerBeforeDocumentChange,
  runBeforeDocumentChange,
} from "../store/documentLifecycle";
import {
  clearPendingEdit,
  flushPendingEdits,
  flushPendingEditsOrThrow,
  hasPendingEdits,
  setPendingEdit,
} from "../components/shared/pendingEdits";
import { commitBlockContent } from "../components/text/draftCommit";

function makeDoc(id: string, title = "T"): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title,
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "a", type: "paragraph", content: "A" },
      { id: "b", type: "list", content: ["x"] },
    ],
    relationships: [],
    views: {},
  });
}

const state = () => useDocumentStore.getState();
const usedKeys = new Set<string>();

/** Register a pending draft the way the Text editor does (commit-or-throw). */
function registerDraft(blockId: string, content: string | string[], documentId = "doc-1") {
  const key = `text:${documentId}:${blockId}`;
  usedKeys.add(key);
  setPendingEdit(key, () => {
    commitBlockContent(documentId, blockId, content);
  });
  return key;
}

function registerFailingDraft(message = "draft could not be committed") {
  const key = "text:doc-1:failing";
  usedKeys.add(key);
  setPendingEdit(key, () => {
    useDocumentStore.setState({ error: message });
    throw new Error(message);
  });
  return key;
}

beforeEach(() => {
  calls.length = 0;
  serverDocs.clear();
  const doc1 = makeDoc("doc-1");
  const doc2 = makeDoc("doc-2", "Second");
  serverDocs.set("doc-1", structuredClone(doc1));
  serverDocs.set("doc-2", structuredClone(doc2));
  useDocumentStore.setState({
    document: doc1,
    documents: [doc1, doc2],
    isLoading: false,
    isSaving: false,
    error: null,
  });
  useProposalStore.getState().clear();
  for (const fn of [mockSave, mockGet, mockGetAll, mockCreate, mockGenerate, mockEdit]) fn.mockClear();
});

afterEach(() => {
  for (const key of usedKeys) clearPendingEdit(key);
  usedKeys.clear();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

describe("lifecycle hook registration", () => {
  it("pendingEdits registers its flush hook with the store layer", () => {
    expect(hasBeforeDocumentChangeHook(flushPendingEditsOrThrow)).toBe(true);
  });

  it("is registered by evaluating pendingEdits itself, exactly once, independent of import order", async () => {
    vi.resetModules();
    // Store first, without any component module: no hooks yet.
    const lifecycle = await import("../store/documentLifecycle");
    await import("../store/documentStore");
    expect(lifecycle.beforeDocumentChangeHookCount()).toBe(0);

    const pending = await import("../components/shared/pendingEdits");
    expect(lifecycle.beforeDocumentChangeHookCount()).toBe(1);
    expect(lifecycle.hasBeforeDocumentChangeHook(pending.flushPendingEditsOrThrow)).toBe(true);

    await import("../components/shared/pendingEdits"); // cached module — no duplicate
    expect(lifecycle.beforeDocumentChangeHookCount()).toBe(1);
    vi.resetModules();
  });

  it("is registered once the app's module graph is loaded — before React renders or any action runs", async () => {
    vi.resetModules();
    const lifecycle = await import("../store/documentLifecycle");
    expect(lifecycle.beforeDocumentChangeHookCount()).toBe(0);
    await import("../App"); // App → TextView → pendingEdits (static imports)
    const pending = await import("../components/shared/pendingEdits");
    expect(lifecycle.hasBeforeDocumentChangeHook(pending.flushPendingEditsOrThrow)).toBe(true);
    vi.resetModules();
  });

  it("runs every hook and aggregates failures", () => {
    const seen: string[] = [];
    const boom = new Error("first failed");
    const off1 = registerBeforeDocumentChange(() => { seen.push("1"); throw boom; });
    const off2 = registerBeforeDocumentChange(() => { seen.push("2"); });
    try {
      expect(() => runBeforeDocumentChange()).toThrow(LifecycleHookError);
      expect(seen).toEqual(["1", "2"]);
      try {
        runBeforeDocumentChange();
      } catch (error) {
        expect((error as LifecycleHookError).causes).toEqual([boom]);
        expect((error as Error).message).toBe("first failed");
      }
    } finally {
      off1();
      off2();
    }
  });
});

// ---------------------------------------------------------------------------
// Control: the original bug
// ---------------------------------------------------------------------------

describe("control — committing after a lifecycle action has started (the original bug)", () => {
  it("loses the draft for the old document", async () => {
    // Old behaviour: the deferred blur committed *after* the click handler.
    const opening = state().openDocument("doc-2");
    expect(state().isLoading).toBe(true);
    expect(() => commitBlockContent("doc-1", "a", "typed")).toThrow(/loading/);
    await opening;
    expect(commitBlockContent("doc-1", "a", "typed")).toBe("skipped"); // other doc open now
    expect(contentOf(serverDocs.get("doc-1")!)).toBe("A"); // typing never saved
  });
});

// ---------------------------------------------------------------------------
// Save ordering
// ---------------------------------------------------------------------------

describe("pending drafts are committed and saved before the action proceeds", () => {
  it("openDocument: draft saved to the old document before the new one is fetched", async () => {
    registerDraft("a", "typed");
    await state().openDocument("doc-2");
    expect(calls).toEqual(['save:doc-1:"typed"', "get:doc-2"]);
    expect(contentOf(serverDocs.get("doc-1")!)).toBe("typed");
    expect(state().document.id).toBe("doc-2");
    expect(hasPendingEdits()).toBe(false);
  });

  it("createDocument: draft saved before the new document is created", async () => {
    registerDraft("a", "typed");
    await state().createDocument("New");
    expect(calls).toEqual(['save:doc-1:"typed"', "create"]);
    expect(state().document.id).toBe("doc-new");
  });

  it("generateAIDocument: draft saved before the AI request; the result is a proposal and nothing is created", async () => {
    registerDraft("b", ["x", "y"]);
    await state().generateAIDocument("prompt");
    expect(calls[0]).toMatch(/^save:doc-1:/);
    expect(calls[1]).toBe("generate");
    expect(calls).not.toContain("create");
    expect(serverDocs.get("doc-1")!.blocks[1].content).toEqual(["x", "y"]);
    // The open document stays open and unchanged; the AI document waits for approval.
    expect(state().document.id).toBe("doc-1");
    expect(serverDocs.has("doc-ai")).toBe(false);
    const [proposal] = useProposalStore.getState().pending();
    expect(proposal).toMatchObject({ kind: "new-document", source: "legacy-generate", status: "pending", newDocumentTitle: "AI" });
  });

  it("editAIDocument: saves the draft, then the result is a proposal and the open document is unchanged", async () => {
    registerDraft("a", "typed");
    await state().editAIDocument("improve");
    // The pending edit is saved first so the AI works on the latest version.
    expect(calls).toEqual(['save:doc-1:"typed"', "edit:doc-1"]);
    expect(contentOf(state().document)).toBe("typed");
    expect(state().document.blocks.map((b) => b.id)).toEqual(["a", "b"]);
    expect(state().error).toBeNull();
    expect(state().isLoading).toBe(false);
    expect(mockSave).toHaveBeenCalledTimes(1); // only the draft; the AI result was not saved
    const [proposal] = useProposalStore.getState().pending();
    expect(proposal).toMatchObject({ kind: "changes", source: "legacy-edit", status: "pending", documentId: "doc-1" });
  });

  it("loadDocuments (sidebar open / Refresh List): draft committed, saved, not skipped", async () => {
    registerDraft("a", "typed");
    await state().loadDocuments();
    expect(calls[0]).toBe('save:doc-1:"typed"');
    expect(calls).toContain("getAll");
    expect(contentOf(state().document)).toBe("typed");
    expect(state().error).toBeNull();
    expect(state().document.id).toBe("doc-1");
  });

  it("hooks run before loading state changes", async () => {
    let loadingDuringHook: boolean | null = null;
    const off = registerBeforeDocumentChange(() => {
      loadingDuringHook = state().isLoading;
    });
    try {
      await state().openDocument("doc-2");
      expect(loadingDuringHook).toBe(false);
    } finally {
      off();
    }
  });

  it("with no pending drafts, actions behave exactly as before", async () => {
    await state().openDocument("doc-2");
    expect(calls).toEqual(["get:doc-2"]);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Failure safety
// ---------------------------------------------------------------------------

describe("a failed flush aborts the lifecycle action", () => {
  const actions: [string, () => Promise<void>, string][] = [
    ["openDocument", () => state().openDocument("doc-2"), "get:doc-2"],
    ["createDocument", () => state().createDocument("New"), "create"],
    ["generateAIDocument", () => state().generateAIDocument("p"), "generate"],
    ["editAIDocument", () => state().editAIDocument("i"), "edit:doc-1"],
    ["loadDocuments", () => state().loadDocuments(), "getAll"],
  ];

  it.each(actions)("%s: aborted, document kept, error surfaced, draft kept", async (_name, run, apiCall) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = state().document;
    registerFailingDraft("draft could not be committed");

    await run();

    expect(calls).not.toContain(apiCall);
    expect(state().document).toBe(before);
    expect(state().isLoading).toBe(false);
    expect(state().error).toBe("draft could not be committed");
    expect(hasPendingEdits()).toBe(true);
  });

  it("one failing draft cannot let the document be replaced while another stays unsaved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    registerFailingDraft();
    registerDraft("a", "good draft");

    await state().openDocument("doc-2");

    // The good draft was still committed (and saved) …
    expect(contentOf(state().document)).toBe("good draft");
    await vi.waitFor(() => expect(contentOf(serverDocs.get("doc-1")!)).toBe("good draft"));
    // … but the switch did not happen.
    expect(calls).not.toContain("get:doc-2");
    expect(state().document.id).toBe("doc-1");
  });

  it("once the failing draft is resolved, the action proceeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const key = registerFailingDraft();
    await state().openDocument("doc-2");
    expect(state().document.id).toBe("doc-1");

    clearPendingEdit(key);
    registerDraft("a", "retried");
    await state().openDocument("doc-2");
    expect(contentOf(serverDocs.get("doc-1")!)).toBe("retried");
    expect(state().document.id).toBe("doc-2");
  });

  it("a real commit failure (another load in progress) aborts the second action", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let release!: () => void;
    mockGetAll.mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve([]); })
    );
    const listing = state().loadDocuments(); // isLoading = true
    registerDraft("a", "typed during load");

    await state().openDocument("doc-2");
    expect(calls).not.toContain("get:doc-2");
    expect(state().error).toMatch(/loading/);
    expect(hasPendingEdits()).toBe(true); // draft kept

    release();
    await listing;
    flushPendingEdits(); // retry once loading has finished
    expect(contentOf(state().document)).toBe("typed during load");
  });

  it("save failure after a successful flush: switch aborted, draft stays in the document", async () => {
    mockSave.mockRejectedValueOnce(new Error("network down"));
    registerDraft("a", "typed");

    await state().openDocument("doc-2");

    expect(calls).not.toContain("get:doc-2");
    expect(state().document.id).toBe("doc-1");
    expect(contentOf(state().document)).toBe("typed");
    expect(state().error).toBe("network down");
  });
});

// ---------------------------------------------------------------------------
// Rapid / concurrent actions
// ---------------------------------------------------------------------------

describe("rapid repeated actions", () => {
  it("double openDocument saves the draft once and ends on the requested document", async () => {
    registerDraft("a", "typed");
    const first = state().openDocument("doc-2");
    const second = state().openDocument("doc-2");
    await Promise.all([first, second]);

    expect(calls.filter((c) => c.startsWith("save:"))).toEqual(['save:doc-1:"typed"']);
    expect(state().document.id).toBe("doc-2");
    expect(contentOf(serverDocs.get("doc-1")!)).toBe("typed");
  });
});
