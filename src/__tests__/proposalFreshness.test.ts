/**
 * T3.13: immediate staleness (design 6.4, NR5.8 to NR5.13).
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { clearPendingEdit, flushPendingEdits, setPendingEdit } from "../components/shared/pendingEdits";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import "../store/chatStore"; // the module that wires proposalFreshness at app start

const blk = (id: string, content: string) => ({ id, type: "paragraph" as const, content });

const makeDoc = (id = "d1"): OmniDocument => ({
  id,
  title: "Refunds",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [blk("p1", "Check the account."), blk("p2", "Unrelated.")],
  relationships: [],
  views: {},
});

const setDoc = (document: OmniDocument) => useDocumentStore.setState({ document });
const editBlock = (doc: OmniDocument, id: string, content: string): OmniDocument => ({
  ...doc,
  blocks: doc.blocks.map((b) => (b.id === id ? { ...b, content } : b)),
});

function addProposal(doc: OmniDocument, changeSet: ChangeSet) {
  return useProposalStore.getState().add({
    kind: "changes",
    source: "assistant",
    documentId: doc.id,
    baseDocument: doc,
    reply: "ok",
    changeSet,
  });
}
const updateP1 = (doc: OmniDocument): ChangeSet => ({
  operations: [{ op: "updateBlock", id: "p1", expected: doc.blocks[0], changes: { content: "New." } }],
});
const status = (id: string) => useProposalStore.getState().get(id)!;

let doc: OmniDocument;
beforeEach(() => {
  useProposalStore.getState().clear();
  doc = makeDoc();
  setDoc(doc);
});

describe("proposalFreshness", () => {
  it("is active once chatStore is imported", () => {
    const p = addProposal(doc, updateP1(doc));
    setDoc(editBlock(doc, "p1", "Changed."));
    expect(status(p.id).status).toBe("stale");
  });

  it("a relevant edit makes a pending Proposal stale at once, naming what changed", () => {
    const p = addProposal(doc, updateP1(doc));
    setDoc(editBlock(doc, "p1", "Changed."));
    const s = status(p.id);
    expect(s.status).toBe("stale");
    expect(s.staleReasons?.[0]).toMatchObject({ kind: "target-changed", id: "p1" });
    expect(s.staleReasons?.[0].message).toContain("p1");
  });

  it("an unrelated edit does not run a full check or change anything", () => {
    const p = addProposal(doc, updateP1(doc));
    const before = useProposalStore.getState().proposals;
    setDoc(editBlock(doc, "p2", "Edited elsewhere."));
    expect(useProposalStore.getState().proposals).toBe(before); // store not written at all
    expect(status(p.id).status).toBe("pending");
  });

  it("a node drag or nodePositions change does not make it stale", () => {
    const p = addProposal(doc, updateP1(doc));
    const before = status(p.id);
    setDoc({ ...doc, views: { mindMap: { nodePositions: { p1: { x: 5, y: 6 } } } } });
    expect(status(p.id)).toBe(before);
    expect(status(p.id).status).toBe("pending");
  });

  it("undo (the old content back) returns a stale Proposal to pending", () => {
    const p = addProposal(doc, updateP1(doc));
    setDoc(editBlock(doc, "p1", "Changed."));
    expect(status(p.id).status).toBe("stale");
    setDoc(editBlock(doc, "p1", doc.blocks[0].content as string));
    expect(status(p.id).status).toBe("pending");
    expect(status(p.id).staleReasons).toBeUndefined();
  });

  it("applied and discarded Proposals are never touched", () => {
    const a = addProposal(doc, updateP1(doc));
    useProposalStore.getState().markApplied(a.id);
    const d = addProposal(doc, updateP1(doc));
    useProposalStore.getState().discard(d.id);
    setDoc(editBlock(doc, "p1", "Changed."));
    expect(status(a.id).status).toBe("applied");
    expect(status(d.id).status).toBe("discarded");
    expect(status(a.id).staleReasons).toBeUndefined();
  });

  it("a change to another document does not affect it", () => {
    const p = addProposal(doc, updateP1(doc));
    setDoc(makeDoc("other"));
    setDoc(editBlock(makeDoc("other"), "p1", "Changed."));
    expect(status(p.id).status).toBe("pending");
  });

  it("a title change makes a setTitle Proposal stale", () => {
    const p = addProposal(doc, { operations: [{ op: "setTitle", title: "Returns" }] });
    setDoc({ ...doc, title: "Something else" });
    const s = status(p.id);
    expect(s.status).toBe("stale");
    expect(s.staleReasons?.[0].kind).toBe("title-changed");
  });

  it("a changed relationship makes a relationship Proposal stale", () => {
    const rel = { id: "r1", sourceBlockId: "p1", targetBlockId: "p2", type: "related" as const };
    const withRel = { ...doc, relationships: [rel] };
    setDoc(withRel);
    const p = addProposal(withRel, { operations: [{ op: "deleteRelationship", id: "r1" }] } as ChangeSet);
    setDoc({ ...withRel, relationships: [{ ...rel, label: "x" }] });
    expect(status(p.id).staleReasons?.[0]).toMatchObject({ kind: "relationship-changed", id: "r1" });
  });

  it("edits held in the pending-edit registry make it stale only when they reach the document", () => {
    const p = addProposal(doc, updateP1(doc));
    setPendingEdit("test:draft", () => {
      setDoc(editBlock(doc, "p1", "Typed draft."));
      clearPendingEdit("test:draft");
    });
    expect(status(p.id).status).toBe("pending"); // draft not committed yet
    flushPendingEdits();
    expect(status(p.id).status).toBe("stale");
  });
});
