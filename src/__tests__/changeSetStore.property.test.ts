/**
 * Store-level tests for `applyAssistantChangeSet` and `undoAssistantChange`.
 *
 * Property 3: Rejected Change_Sets change nothing (store level: Undo_Log unchanged)
 * Property 5: Undo_Log is capped and orders newest last
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { withApproval } from "./helpers/approval";
import { createEmptyDocument } from "../core/document";
import { arbDocument, arbValidChangeSet } from "./helpers/assistantArb";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const store = () => withApproval(useDocumentStore.getState());

function seed(doc: OmniDocument) {
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
}

const addParagraph = (id: string): ChangeSet => ({
  operations: [{ op: "addBlock", block: { id, type: "paragraph", content: `text ${id}` } }],
});

beforeEach(() => {
  seed(createEmptyDocument());
});

describe("Property 3 (store level): rejected Change_Sets change nothing", () => {
  const arbRejected = arbDocument
    .filter((d) => d.blocks.length > 0)
    .chain((doc) =>
      fc.record({
        doc: fc.constant(doc),
        pick: fc.nat(),
        kind: fc.constantFrom("missing-id", "invalid-relationship", "stale"),
        prior: arbValidChangeSet(doc),
      }),
    );

  it("leaves the Document and the Undo_Log unchanged", async () => {
    /** **Validates: Requirements 4.14, 4.15, 4.17, 9.7** */
    await fc.assert(
      fc.asyncProperty(arbRejected, async ({ doc, pick, kind, prior }) => {
        seed(doc);
        // Put one real record in the log first so "unchanged" is non-trivial.
        const first = await store().applyAssistantChangeSet(doc.id, prior);
        expect(first.ok).toBe(true);

        // The prior Change_Set may delete every Block; the rejection cases need a Block to target.
        fc.pre(store().document.blocks.length > 0);
        const block = store().document.blocks[pick % store().document.blocks.length];
        const changeSet: ChangeSet =
          kind === "missing-id"
            ? { operations: [{ op: "moveBlock", id: "ghost-b", toIndex: 0 }] }
            : kind === "invalid-relationship"
              ? {
                  operations: [
                    {
                      op: "addRelationship",
                      relationship: { id: "bad-r", sourceBlockId: block.id, targetBlockId: "ghost-b", type: "related" },
                    },
                  ],
                }
              : {
                  operations: [
                    {
                      op: "deleteBlock",
                      id: block.id,
                      expected: { type: block.type, content: "stale-content-that-never-matches" },
                    },
                  ],
                };

        const docBefore = clone(store().document);
        const docRef = store().document;
        const logBefore = clone(store().undoLog);
        const logRef = store().undoLog;
        const saves = mockSave.mock.calls.length;

        const result = await store().applyAssistantChangeSet(doc.id, changeSet);

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.kind).toBe(kind);
        expect(store().document).toBe(docRef);
        expect(store().document).toEqual(docBefore);
        expect(store().undoLog).toBe(logRef);
        expect(store().undoLog).toEqual(logBefore);
        expect(mockSave.mock.calls.length).toBe(saves);
      }),
      { numRuns: 50 },
    );
  });
});

describe("Property 5: Undo_Log is capped and orders newest last", () => {
  it("keeps the most recent min(N, 20) records in application order", async () => {
    /** **Validates: Requirements 4.3, 4.25, 4.29, 9.8** */
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 30 }), async (n) => {
        const doc = createEmptyDocument();
        seed(doc);
        const applied: string[] = [];
        for (let i = 0; i < n; i++) {
          const result = await store().applyAssistantChangeSet(doc.id, addParagraph(`b-${i}`));
          expect(result.ok).toBe(true);
          if (result.ok && result.record) applied.push(result.record.id);
        }
        const log = store().undoLog;
        expect(log.map((r) => r.id)).toEqual(applied.slice(-20));
        expect(log.length).toBe(Math.min(n, 20));
        expect(store().document.blocks.length).toBe(n);
        for (const record of log) {
          expect(record).not.toHaveProperty("document");
          expect(record).not.toHaveProperty("snapshot");
          expect(JSON.stringify(record).length).toBeLessThan(JSON.stringify(store().document).length + 5000);
        }
      }),
      { numRuns: 15 },
    );
  });
});

describe("undo with an empty log", () => {
  it("returns nothing-to-undo twice, never throws, and changes nothing", async () => {
    /** **Validates: Requirements 9.8** */
    const docRef = store().document;
    const docBefore = clone(docRef);
    for (let i = 0; i < 2; i++) {
      await expect(store().undoAssistantChange()).resolves.toEqual({
        ok: false,
        reason: "nothing-to-undo",
      });
      expect(store().undoLog.length).toBe(0);
      expect(store().document).toBe(docRef);
      expect(store().document).toEqual(docBefore);
    }
    expect(mockSave).not.toHaveBeenCalled();
  });
});
