/**
 * Save status reliability: a genuine failed save must stay visible (store
 * `error`) until the document is saved, no matter which lifecycle action runs
 * in between; unrelated operation errors are still cleared as before.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockGetAll = vi.fn<() => Promise<OmniDocument[]>>();
const mockGet = vi.fn<(id: string) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGet(id),
  getAllDocuments: () => mockGetAll(),
  createDocument: async () => { throw new Error("create failed"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("generate failed"); },
  editAIDocument: async () => { throw new Error("edit failed"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { OmniDocumentSchema } from "../core/document";

const doc = (id = "doc-1") =>
  OmniDocumentSchema.parse({
    id,
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [{ id: "a", type: "paragraph", content: "A" }],
    relationships: [],
    views: {},
  });

const state = () => useDocumentStore.getState();

/** Make one save fail, leaving the edit unsaved. */
async function failOneSave() {
  mockSave.mockRejectedValueOnce(new Error("network down"));
  await expect(state().updateContentBlock("a", { content: "unsaved edit" })).rejects.toThrow("network down");
  expect(state().error).toBe("network down");
}

beforeEach(() => {
  // A fresh document ID per test: the store's unsaved/failed maps are
  // module-level and keyed by document ID.
  const d = doc(`doc-${Math.random().toString(36).slice(2)}`);
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null });
  mockSave.mockReset();
  mockSave.mockImplementation(async (x) => ({ ...x }));
  mockGetAll.mockReset();
  mockGetAll.mockImplementation(async () => [state().document]);
  mockGet.mockReset();
  mockGet.mockImplementation(async (id) => doc(id));
});

describe("failed-save status survives lifecycle actions", () => {
  it("loadDocuments (sidebar open / Refresh List) keeps the failed-save error", async () => {
    await failOneSave();
    const loading = state().loadDocuments();
    expect(state().isLoading).toBe(true);
    expect(state().error).toBe("network down"); // not cleared while loading
    await loading;
    expect(state().error).toBe("network down"); // nor afterwards
    expect(state().document.blocks[0].content).toBe("unsaved edit");
  });

  it("repeated list refreshes never clear it", async () => {
    await failOneSave();
    for (let i = 0; i < 3; i++) await state().loadDocuments();
    expect(state().error).toBe("network down");
  });

  it("a failed list refresh shows its own error; the next successful refresh restores the save error", async () => {
    await failOneSave();
    mockGetAll.mockRejectedValueOnce(new Error("list failed"));
    await state().loadDocuments();
    expect(state().error).toBe("list failed");
    await state().loadDocuments();
    expect(state().error).toBe("network down");
  });

  it.each([
    ["openDocument", () => state().openDocument("doc-x")],
    ["createDocument", () => state().createDocument("New")],
    ["generateAIDocument", () => state().generateAIDocument("p")],
    ["editAIDocument", () => state().editAIDocument("i")],
  ])("%s keeps the failed-save error while running and is blocked by it", async (_name, run) => {
    await failOneSave();
    const id = state().document.id;
    const pending = run();
    expect(state().error).toBe("network down");
    await pending;
    expect(state().error).toBe("network down");
    expect(state().document.id).toBe(id);
  });
});

describe("retry and unrelated errors", () => {
  it("a successful retry clears the error, and later refreshes keep it cleared", async () => {
    await failOneSave();
    await state().saveCurrentDocument(); // SaveStatus "Retry save"
    expect(state().error).toBeNull();
    await state().loadDocuments();
    expect(state().error).toBeNull();
    expect(mockSave.mock.calls.at(-1)![0].blocks[0].content).toBe("unsaved edit");
  });

  it("a later successful edit save also clears it", async () => {
    await failOneSave();
    await state().updateContentBlock("a", { content: "next edit" });
    expect(state().error).toBeNull();
  });

  it("unrelated operation errors are still cleared by the next action (no failed save)", async () => {
    mockGet.mockRejectedValueOnce(new Error("Unable to open document."));
    await state().openDocument("missing");
    expect(state().error).toBe("Unable to open document.");
    await state().loadDocuments();
    expect(state().error).toBeNull();
  });

  it("an unrelated error after a successful retry is not kept", async () => {
    await failOneSave();
    await state().saveCurrentDocument();
    useDocumentStore.setState({ error: "Some other problem" });
    await state().loadDocuments();
    expect(state().error).toBeNull();
  });
});
