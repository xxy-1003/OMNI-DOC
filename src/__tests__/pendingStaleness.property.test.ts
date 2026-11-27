/**
 * T3.19: Property P2, pending Proposals become stale immediately and recover on undo.
 * Feature: multi-view-ai-sync-formatting, Property 2
 * **Validates: Requirements NR5.9, NR5.12, NR14.12**
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockRestore = vi.fn<(id: string, versionId: string) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  restoreDocumentVersion: (id: string, versionId: string) => mockRestore(id, versionId),
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import "../store/proposalFreshness"; // wires the document subscription

type Kind = "updateBlock" | "deleteBlock" | "setTitle";

interface Scenario {
  doc: OmniDocument;
  kind: Kind;
  targetIndex: number;
  suffix: string;
}

const text = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,15}$/);

const scenario: fc.Arbitrary<Scenario> = fc
  .record({
    title: text,
    contents: fc.array(text, { minLength: 1, maxLength: 5 }),
    kind: fc.constantFrom<Kind>("updateBlock", "deleteBlock", "setTitle"),
    targetIndex: fc.nat(4),
    suffix: fc.stringMatching(/^[A-Za-z0-9]{1,6}$/),
  })
  .map(({ title, contents, kind, targetIndex, suffix }) => ({
    doc: {
      id: "doc-p2",
      title,
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: contents.map((content, i) => ({ id: `b${i}`, type: "paragraph" as const, content })),
      relationships: [],
      views: {},
    } as OmniDocument,
    kind,
    targetIndex: targetIndex % contents.length,
    suffix,
  }));

const targetOf = (s: Scenario) => s.doc.blocks[s.targetIndex];

/** The Proposal's own change set. */
function proposalChanges(s: Scenario): ChangeSet {
  const t = targetOf(s);
  if (s.kind === "setTitle") {
    return { operations: [{ op: "setTitle", title: "Proposed title", expectedTitle: s.doc.title }] } as ChangeSet;
  }
  if (s.kind === "deleteBlock") {
    return { operations: [{ op: "deleteBlock", id: t.id, expected: { type: t.type, content: t.content } }] } as ChangeSet;
  }
  return {
    operations: [{ op: "updateBlock", id: t.id, expected: t, changes: { content: "Proposed text" } }],
  } as ChangeSet;
}

/** A different edit to the same snapshot item, as a change set the user (or another apply) makes. */
function editChanges(s: Scenario): ChangeSet {
  const t = targetOf(s);
  if (s.kind === "setTitle") {
    return {
      operations: [{ op: "setTitle", title: `${s.doc.title}${s.suffix}`, expectedTitle: s.doc.title }],
    } as ChangeSet;
  }
  return {
    operations: [
      { op: "updateBlock", id: t.id, expected: { type: t.type, content: t.content }, changes: { content: `${t.content}${s.suffix}` } },
    ],
  } as ChangeSet;
}

/** The same edit made directly on the document, as a typed edit reaches the store. */
function editedDocument(s: Scenario): OmniDocument {
  if (s.kind === "setTitle") return { ...s.doc, title: `${s.doc.title}${s.suffix}` };
  const id = targetOf(s).id;
  return {
    ...s.doc,
    blocks: s.doc.blocks.map((b) => (b.id === id ? { ...b, content: `${b.content}${s.suffix}` } : b)),
  };
}

function seed(s: Scenario) {
  useDocumentStore.setState({
    document: s.doc,
    documents: [s.doc],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
  useProposalStore.getState().clear();
  return useProposalStore.getState().add({
    kind: "changes",
    source: "assistant",
    documentId: s.doc.id,
    baseDocument: s.doc,
    reply: "ok",
    changeSet: proposalChanges(s),
  });
}

const current = (id: string) => useProposalStore.getState().get(id)!;

function expectStaleNamingChange(id: string, s: Scenario) {
  const p = current(id);
  expect(p.status).toBe("stale");
  expect(p.staleReasons?.length ?? 0).toBeGreaterThan(0);
  const reasons = p.staleReasons!;
  if (s.kind === "setTitle") {
    expect(reasons.some((r) => r.kind === "title-changed" && /title/i.test(r.message))).toBe(true);
  } else {
    const tid = targetOf(s).id;
    expect(reasons.some((r) => r.id === tid && r.message.includes(`"${tid}"`))).toBe(true);
  }
}

beforeEach(() => {
  mockSave.mockReset();
  mockSave.mockImplementation(async (doc) => doc);
  mockRestore.mockReset();
});

describe("Feature: multi-view-ai-sync-formatting, Property 2", () => {
  it("a direct edit of a snapshot item makes a pending Proposal stale at once, and putting the old value back recovers it", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const p = seed(s);
        expect(p.status).toBe("pending");

        useDocumentStore.setState({ document: editedDocument(s) });
        expectStaleNamingChange(p.id, s);

        useDocumentStore.setState({ document: s.doc });
        expect(current(p.id).status).toBe("pending");
        expect(current(p.id).staleReasons).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it("an applied change makes it stale and undoAssistantChange returns it to pending", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const p = seed(s);

        const applied = await useDocumentStore
          .getState()
          .applyAssistantChangeSet(s.doc.id, editChanges(s), { confirmedSourceChange: true });
        expect(applied.ok).toBe(true);
        expectStaleNamingChange(p.id, s);

        const undone = await useDocumentStore.getState().undoAssistantChange();
        expect(undone.ok).toBe(true);
        expect(current(p.id).status).toBe("pending");
        expect(current(p.id).staleReasons).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it("restoring the document to the snapshot content returns a stale Proposal to pending", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const p = seed(s);
        useDocumentStore.setState({ document: editedDocument(s) });
        expect(current(p.id).status).toBe("stale");

        mockRestore.mockResolvedValueOnce(s.doc);
        expect(await useDocumentStore.getState().restoreDocumentVersion("v1")).toBe(true);
        expect(current(p.id).status).toBe("pending");
        expect(current(p.id).staleReasons).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it("applied and discarded Proposals are never changed by edits or undo", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, fc.constantFrom("applied", "discarded"), async (s, final) => {
        const p = seed(s);
        if (final === "applied") useProposalStore.getState().markApplied(p.id);
        else useProposalStore.getState().discard(p.id);
        const before = current(p.id);

        useDocumentStore.setState({ document: editedDocument(s) });
        expect(current(p.id)).toBe(before);
        useDocumentStore.setState({ document: s.doc });
        expect(current(p.id)).toBe(before);
        expect(current(p.id).status).toBe(final);
        expect(current(p.id).staleReasons).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
