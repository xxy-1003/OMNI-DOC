/**
 * Store lifecycle, stale, and save-failure tests for assistant Change_Sets.
 * Requirements 4.16, 4.17, 4.24, 4.27, 9.18.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockGetDocument = vi.fn<(id: string) => Promise<OmniDocument>>();
const mockCreate = vi.fn<(title?: string) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGetDocument(id),
  getAllDocuments: async () => [],
  createDocument: (title?: string) => mockCreate(title),
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { withApproval } from "./helpers/approval";
import { registerBeforeDocumentChange } from "../store/documentLifecycle";

function makeDoc(id = "doc-1"): OmniDocument {
  return {
    id,
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "paragraph", content: "Hello" },
      { id: "b2", type: "paragraph", content: "World" },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as OmniDocument;
}

const changeSet: ChangeSet = {
  operations: [
    {
      op: "updateBlock",
      id: "b1",
      expected: { type: "paragraph", content: "Hello" },
      changes: { content: "Changed by AI" },
    },
  ],
} as ChangeSet;

function seed(doc: OmniDocument) {
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
  mockSave.mockReset();
  mockGetDocument.mockReset();
  mockCreate.mockReset();
}

const store = () => withApproval(useDocumentStore.getState());

beforeEach(() => {
  seed(makeDoc());
  mockSave.mockImplementation(async (d) => d);
});

describe("stale rejection after lifecycle hooks", () => {
  it("rejects as stale when a hook commits a draft to a Block the Change_Set updates", async () => {
    const unregister = registerBeforeDocumentChange(() => {
      const doc = store().document;
      useDocumentStore.setState({
        document: {
          ...doc,
          blocks: doc.blocks.map((b) =>
            b.id === "b1" ? { ...b, content: "Draft typed by user" } : b
          ),
        } as OmniDocument,
      });
    });
    try {
      // Seed a first record so "log unchanged" is meaningful.
      const first = await store().applyAssistantChangeSet("doc-1", {
        operations: [
          {
            op: "updateBlock",
            id: "b2",
            expected: { type: "paragraph", content: "World" },
            changes: { content: "World 2" },
          },
        ],
      } as ChangeSet);
      expect(first.ok).toBe(true);

      const docBefore = structuredClone(store().document);
      const logBefore = [...store().undoLog];
      mockSave.mockClear();

      const result = await store().applyAssistantChangeSet("doc-1", changeSet);

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.kind).toBe("stale");
      if (result.error.kind === "stale") {
        expect(result.error.items.map((i) => i.id)).toContain("b1");
      }
      expect(store().document).toEqual(docBefore);
      expect(store().undoLog).toEqual(logBefore);
      expect(mockSave).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });
});

describe("opening or creating a Document clears the log", () => {
  async function seedLog() {
    const r = await store().applyAssistantChangeSet("doc-1", changeSet);
    expect(r.ok).toBe(true);
    expect(store().undoLog).toHaveLength(1);
  }

  it("openDocument clears the log", async () => {
    await seedLog();
    mockGetDocument.mockResolvedValue(makeDoc("doc-2"));
    await store().openDocument("doc-2");
    expect(store().document.id).toBe("doc-2");
    expect(store().undoLog).toEqual([]);
  });

  it("createDocument clears the log", async () => {
    await seedLog();
    mockCreate.mockResolvedValue(makeDoc("doc-3"));
    await store().createDocument("New");
    expect(store().document.id).toBe("doc-3");
    expect(store().undoLog).toEqual([]);
  });
});

describe("save failure after apply", () => {
  it("keeps Document and log, returns saveError, and keeps undo and retry available", async () => {
    mockSave.mockRejectedValue(new Error("disk full"));

    const result = await store().applyAssistantChangeSet("doc-1", changeSet);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.saveError).toBe("disk full");
    expect(result.record).not.toBeNull();
    expect(store().document.blocks[0]).toMatchObject({ content: "Changed by AI" });
    expect(store().undoLog).toHaveLength(1);
    expect(store().undoLog[0].status).toBe("applied");

    // Undo remains available (save still failing) and restores the content.
    const undo = await store().undoAssistantChange();
    expect(undo.ok).toBe(true);
    if (undo.ok) expect(undo.saveError).toBe("disk full");
    expect(store().document.blocks[0]).toMatchObject({ content: "Hello" });
    expect(store().undoLog[0].status).toBe("undone");

    // Save retry succeeds once the server recovers.
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
    await expect(store().saveCurrentDocument()).resolves.toBeUndefined();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(store().error).toBeNull();
  });
});
