/**
 * Phase 2: creating, opening, saving, deleting and restoring documents through the store.
 * The API is replaced by an in-memory "server" that records every call in order.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { DocumentVersion } from "../services/api";

const calls: string[] = [];
const server = new Map<string, OmniDocument>();
const history = new Map<string, DocumentVersion[]>();
let newId = 0;
let saveGate: Promise<void> | null = null;
let failure: { op: string; message: string } | null = null;
const restoreResults = new Map<string, OmniDocument>();

const fail = (op: string) => {
  if (failure?.op === op) {
    const { message } = failure;
    failure = null;
    throw new Error(message);
  }
};

const mockSave = vi.fn(async (doc: OmniDocument): Promise<OmniDocument> => {
  calls.push(`save:${doc.id}:${doc.title}:${doc.blocks.length}`);
  if (saveGate) await saveGate;
  fail("save");
  const saved = { ...doc, updatedAt: "2026-06-01T00:00:00.000Z" };
  server.set(doc.id, structuredClone(saved));
  return saved;
});
const mockCreate = vi.fn(async (title: string): Promise<OmniDocument> => {
  calls.push(`create:${title}`);
  fail("create");
  const doc = makeDoc(`doc-new-${++newId}`, title);
  server.set(doc.id, structuredClone(doc));
  return doc;
});
const mockGet = vi.fn(async (id: string): Promise<OmniDocument> => {
  calls.push(`get:${id}`);
  const doc = server.get(id);
  if (!doc) throw new Error("Failed to retrieve document");
  return structuredClone(doc);
});
const mockGetAll = vi.fn(async (): Promise<OmniDocument[]> => {
  calls.push("getAll");
  return [...server.values()].map((d) => structuredClone(d));
});
const mockDelete = vi.fn(async (id: string): Promise<void> => {
  calls.push(`delete:${id}`);
  fail("delete");
  if (!server.delete(id)) throw new Error("Document not found.");
});
const mockHistory = vi.fn(async (id: string): Promise<DocumentVersion[]> => {
  calls.push(`history:${id}`);
  fail("history");
  return history.get(id) ?? [];
});
const mockRestore = vi.fn(async (id: string, versionId: string): Promise<OmniDocument> => {
  calls.push(`restore:${id}:${versionId}`);
  fail("restore");
  const doc = restoreResults.get(versionId);
  if (!doc) throw new Error("Version not found.");
  server.set(id, structuredClone(doc));
  return structuredClone(doc);
});

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGet(id),
  getAllDocuments: () => mockGetAll(),
  createDocument: (title: string) => mockCreate(title),
  deleteDocument: (id: string) => mockDelete(id),
  getDocumentHistory: (id: string) => mockHistory(id),
  restoreDocumentVersion: (id: string, versionId: string) => mockRestore(id, versionId),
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
import { useDocumentStore } from "../store/documentStore";
import { isSavedDocument } from "../components/shell/documentList";

function makeDoc(id: string, title = "T", blocks: OmniDocument["blocks"] = []): OmniDocument {
  return OmniDocumentSchema.parse({
    id,
    title,
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks,
    relationships: [],
    views: {},
  });
}
const state = () => useDocumentStore.getState();
const para = (id: string, content: string) => ({ id, type: "paragraph" as const, content });

/** Start from the app's real starting point: an unsaved, empty document and no stored documents. */
function startEmpty() {
  useDocumentStore.setState({
    document: makeDoc("unsaved-start", "Untitled document"),
    documents: [],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
}
function startWith(...docs: OmniDocument[]) {
  for (const d of docs) server.set(d.id, structuredClone(d));
  useDocumentStore.setState({ document: docs[0], documents: docs, isLoading: false, isSaving: false, error: null, undoLog: [] });
}

beforeEach(() => {
  calls.length = 0;
  server.clear();
  history.clear();
  restoreResults.clear();
  newId = 0;
  saveGate = null;
  failure = null;
  for (const fn of [mockSave, mockCreate, mockGet, mockGetAll, mockDelete, mockHistory, mockRestore]) fn.mockClear();
  startEmpty();
});

describe("a fresh start is not a saved document", () => {
  it("has no saved document until one is created or opened", () => {
    expect(isSavedDocument(state().documents, state().document)).toBe(false);
  });
});

describe("create", () => {
  it("creates a named document on the server and opens it, without needing any stored document", async () => {
    await state().createDocument("Trip plan");

    expect(calls).toEqual(["create:Trip plan"]);
    expect(state().document.title).toBe("Trip plan");
    expect(state().document.id).toBe("doc-new-1");
    expect(state().documents.map((d) => d.id)).toEqual(["doc-new-1"]);
    expect(isSavedDocument(state().documents, state().document)).toBe(true);
    expect(state().isLoading).toBe(false);
    expect(state().error).toBeNull();
  });

  it("clears the undo log and puts the new document first in the list", async () => {
    startWith(makeDoc("doc-1", "Existing"));
    useDocumentStore.setState({ undoLog: [{ id: "u1" } as never] });
    await state().createDocument("Second");
    expect(state().undoLog).toEqual([]);
    expect(state().documents.map((d) => d.title)).toEqual(["Second", "Existing"]);
  });

  it("lets a save that is still in flight finish before the new document is created", async () => {
    startWith(makeDoc("doc-1", "First", [para("a", "A")]));
    let release!: () => void;
    saveGate = new Promise<void>((resolve) => (release = resolve));

    const editing = state().updateContentBlock("a", { content: "edited" });
    const creating = state().createDocument("Second");
    await Promise.resolve();
    expect(calls).toEqual(["save:doc-1:First:1"]); // create has not started yet
    release();
    await Promise.all([editing, creating]);

    expect(calls).toEqual(["save:doc-1:First:1", "create:Second"]);
    expect(server.get("doc-1")!.blocks[0].content).toBe("edited"); // the edit reached the server
    expect(state().document.title).toBe("Second");
  });

  it("keeps the current document and reports the error when the server fails", async () => {
    startWith(makeDoc("doc-1", "Keep me"));
    failure = { op: "create", message: "Failed to create document" };
    await state().createDocument("Nope");
    expect(state().document.id).toBe("doc-1");
    expect(state().documents.map((d) => d.id)).toEqual(["doc-1"]);
    expect(state().error).toBe("Failed to create document");
    expect(state().isLoading).toBe(false);
  });
});

describe("open and save", () => {
  it("opens a stored document", async () => {
    startWith(makeDoc("doc-1", "One", [para("a", "alpha")]), makeDoc("doc-2", "Two", [para("b", "beta")]));
    await state().openDocument("doc-2");
    expect(state().document.id).toBe("doc-2");
    expect(state().document.blocks[0].content).toBe("beta");
  });

  it("saves edits of a newly created document to the server", async () => {
    await state().createDocument("Notes");
    await state().addContentBlock("paragraph", "first thought");
    expect(calls).toEqual(["create:Notes", "save:doc-new-1:Notes:1"]);
    expect(server.get("doc-new-1")!.blocks.map((b) => b.content)).toEqual(["first thought"]);
    expect(state().error).toBeNull();
  });

  it("renames a created document and saves the new title", async () => {
    await state().createDocument("Draft");
    await state().updateTitle("Final");
    expect(server.get("doc-new-1")!.title).toBe("Final");
  });

  it("a created document survives being opened again from the server", async () => {
    await state().createDocument("Round trip");
    await state().addContentBlock("paragraph", "kept");
    startEmpty();
    await state().openDocument("doc-new-1");
    expect(state().document.title).toBe("Round trip");
    expect(state().document.blocks.map((b) => b.content)).toEqual(["kept"]);
  });
});

describe("delete", () => {
  it("deletes the open document and returns to the empty, unsaved start", async () => {
    startWith(makeDoc("doc-1", "Delete me"), makeDoc("doc-2", "Other"));
    useDocumentStore.setState({ undoLog: [{ id: "u1" } as never] });

    const ok = await state().deleteDocument("doc-1");

    expect(ok).toBe(true);
    expect(calls).toEqual(["delete:doc-1"]);
    expect(server.has("doc-1")).toBe(false);
    expect(state().documents.map((d) => d.id)).toEqual(["doc-2"]);
    expect(state().document.id).not.toBe("doc-1");
    expect(state().document.blocks).toEqual([]);
    expect(isSavedDocument(state().documents, state().document)).toBe(false);
    expect(state().undoLog).toEqual([]);
    expect(state().error).toBeNull();
    expect(state().isLoading).toBe(false);
  });

  it("deleting a different document leaves the open one alone", async () => {
    startWith(makeDoc("doc-1", "Open"), makeDoc("doc-2", "Other"));
    const open = state().document;
    expect(await state().deleteDocument("doc-2")).toBe(true);
    expect(state().document).toBe(open);
    expect(state().documents.map((d) => d.id)).toEqual(["doc-1"]);
  });

  it("waits for an in-flight save so it cannot arrive after the delete", async () => {
    startWith(makeDoc("doc-1", "Doomed", [para("a", "A")]));
    let release!: () => void;
    saveGate = new Promise<void>((resolve) => (release = resolve));

    const editing = state().updateContentBlock("a", { content: "late edit" });
    const deleting = state().deleteDocument("doc-1");
    await Promise.resolve();
    expect(calls).toEqual(["save:doc-1:Doomed:1"]);
    release();
    await Promise.all([editing, deleting]);

    expect(calls).toEqual(["save:doc-1:Doomed:1", "delete:doc-1"]);
    expect(server.has("doc-1")).toBe(false);
  });

  it("keeps everything and reports the error when the server refuses", async () => {
    startWith(makeDoc("doc-1", "Stay"));
    failure = { op: "delete", message: "The document could not be changed because a safety snapshot could not be created." };
    const ok = await state().deleteDocument("doc-1");
    expect(ok).toBe(false);
    expect(state().document.id).toBe("doc-1");
    expect(state().documents.map((d) => d.id)).toEqual(["doc-1"]);
    expect(state().error).toMatch(/safety snapshot/);
    expect(state().isLoading).toBe(false);
    expect(server.has("doc-1")).toBe(true);
  });

  it("a deleted document no longer shows up when the list is reloaded", async () => {
    startWith(makeDoc("doc-1", "A"), makeDoc("doc-2", "B"));
    await state().deleteDocument("doc-1");
    await state().loadDocuments();
    expect(state().documents.map((d) => d.id)).toEqual(["doc-2"]);
  });
});

describe("restore a version", () => {
  const original = () => makeDoc("doc-1", "Version one", [para("a", "original text")]);

  it("replaces the open document with the restored version and updates the list", async () => {
    startWith(makeDoc("doc-1", "Version two", [para("a", "changed text")]));
    restoreResults.set("v-old", original());
    useDocumentStore.setState({ undoLog: [{ id: "u1" } as never] });

    const ok = await state().restoreDocumentVersion("v-old");

    expect(ok).toBe(true);
    expect(calls).toEqual(["restore:doc-1:v-old"]);
    expect(state().document.title).toBe("Version one");
    expect(state().document.blocks[0].content).toBe("original text");
    expect(state().documents.find((d) => d.id === "doc-1")!.title).toBe("Version one");
    expect(state().undoLog).toEqual([]);
    expect(state().isLoading).toBe(false);
    expect(state().error).toBeNull();
  });

  it("saves pending edits first, so the version kept before the restore has them", async () => {
    startWith(makeDoc("doc-1", "Now", [para("a", "A")]));
    restoreResults.set("v-old", original());
    let release!: () => void;
    saveGate = new Promise<void>((resolve) => (release = resolve));

    const editing = state().updateContentBlock("a", { content: "unsaved typing" });
    const restoring = state().restoreDocumentVersion("v-old");
    await Promise.resolve();
    expect(calls).toEqual(["save:doc-1:Now:1"]); // restore waits for the save
    release();
    await Promise.all([editing, restoring]);

    expect(calls).toEqual(["save:doc-1:Now:1", "restore:doc-1:v-old"]);
    expect(state().document.blocks[0].content).toBe("original text");
  });

  it("keeps the document and shows the server's reason when the restore fails", async () => {
    startWith(makeDoc("doc-1", "Current", [para("a", "mine")]));
    restoreResults.set("v-old", original());
    failure = { op: "restore", message: "The document could not be changed because a safety snapshot could not be created." };
    const before = state().document;

    expect(await state().restoreDocumentVersion("v-old")).toBe(false);

    expect(state().document).toBe(before);
    expect(state().error).toMatch(/safety snapshot/);
    expect(state().isLoading).toBe(false);
  });

  it("reports an unknown version without changing the document", async () => {
    startWith(makeDoc("doc-1", "Current"));
    expect(await state().restoreDocumentVersion("missing")).toBe(false);
    expect(state().document.title).toBe("Current");
    expect(state().error).toBe("Version not found.");
  });

  it("does nothing for an unsaved document (it has no history)", async () => {
    expect(await state().restoreDocumentVersion("v-old")).toBe(false);
    expect(mockRestore).not.toHaveBeenCalled();
    expect(state().document.id).toBe("unsaved-start");
  });

  it("a restored document can be edited and saved again", async () => {
    startWith(makeDoc("doc-1", "Now", [para("a", "A")]));
    restoreResults.set("v-old", original());
    await state().restoreDocumentVersion("v-old");
    await state().updateContentBlock("a", { content: "after restore" });
    expect(server.get("doc-1")!.blocks[0].content).toBe("after restore");
  });
});

describe("history listing through the api layer", () => {
  it("lists versions for the open document id", async () => {
    startWith(makeDoc("doc-1", "A"));
    history.set("doc-1", [{ versionId: "v2", savedAt: "2026-02-01T00:00:00.000Z", title: "A", blockCount: 2 }]);
    const { getDocumentHistory } = await import("../services/api");
    await expect(getDocumentHistory("doc-1")).resolves.toEqual(history.get("doc-1"));
    expect(calls).toEqual(["history:doc-1"]);
  });
});
