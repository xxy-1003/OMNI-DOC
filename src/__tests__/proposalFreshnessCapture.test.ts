/**
 * T3.12: proposalStore.add captures a freshness snapshot for every Proposal kind (design 6.4, NR5.5).
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { captureFreshness, checkFreshness } from "../core/document";
import { createProposalStore, type NewProposalInput } from "../store/proposalStore";

const blk = (id: string, content: string) => ({ id, type: "paragraph" as const, content });

const base = (over: Partial<OmniDocument> = {}): OmniDocument => ({
  id: "d1",
  title: "Refunds",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    blk("p1", "Check the account."),
    blk("p2", "Unrelated."),
    {
      id: "c1",
      type: "concept",
      content: "Check",
      origin: {
        method: "rule",
        generatedHash: "g",
        refs: [{ kind: "block", blockId: "p1", text: "Check the account.", aligned: "Check the account." }],
      },
    },
  ],
  relationships: [],
  views: {},
  ...over,
});

const input = (over: Partial<NewProposalInput> & { changeSet: ChangeSet; baseDocument: OmniDocument }): NewProposalInput => ({
  kind: "changes",
  source: "assistant",
  documentId: over.baseDocument.id,
  reply: "ok",
  ...over,
});

const addProposal = (i: NewProposalInput) => createProposalStore().getState().add(i);

describe("proposalStore.add captures freshness", () => {
  it("chat edit: records the updated target block", () => {
    const d = base();
    const changeSet: ChangeSet = {
      operations: [{ op: "updateBlock", id: "p2", expected: d.blocks[1], changes: { content: "New." } }],
    };
    const p = addProposal(input({ baseDocument: d, changeSet }));
    expect(p.freshness.documentId).toBe("d1");
    expect(p.freshness.items).toEqual([expect.objectContaining({ kind: "block", blockId: "p2", role: "target" })]);
    expect(p).not.toHaveProperty("baseFingerprint");
    expect(p.status).toBe("pending");
  });

  it("extractor: cited refs come from the added blocks' origin.refs", () => {
    const d = base();
    const changeSet: ChangeSet = {
      operations: [
        {
          op: "addBlock",
          block: {
            id: "n1",
            type: "concept",
            content: "Check",
            origin: {
              method: "rule",
              generatedHash: "h",
              refs: [{ kind: "block", blockId: "p1", text: "Check the account.", aligned: "Check the account." }],
            },
          },
        },
      ],
    };
    const p = addProposal(input({ baseDocument: d, changeSet, source: "extractor", intent: "extract" }));
    expect(p.freshness.items).toEqual([expect.objectContaining({ kind: "block", blockId: "p1", role: "source" })]);
    const edited = { ...d, blocks: d.blocks.map((b) => (b.id === "p1" ? { ...b, content: "Changed." } : b)) };
    expect(checkFreshness(p.freshness, edited).state).toBe("stale");
    expect(checkFreshness(p.freshness, { ...d, title: "Other" }).state).toBe("fresh");
  });

  it("update: records the derived block with its full content hash and its ref items", () => {
    const d = base();
    const changeSet: ChangeSet = {
      operations: [{ op: "updateBlock", id: "c1", expected: d.blocks[2], changes: { content: "Verify" } }],
    };
    const p = addProposal(input({ baseDocument: d, changeSet, source: "update", intent: "update" }));
    const items = p.freshness.items;
    expect(items).toContainEqual(expect.objectContaining({ kind: "block", blockId: "c1", role: "derived" }));
    expect(items).toContainEqual(expect.objectContaining({ kind: "ref", blockId: "c1", refIndex: 0 }));
    expect(items).toContainEqual(expect.objectContaining({ kind: "block", blockId: "p1", role: "source" }));
    const manuallyEdited = { ...d, blocks: d.blocks.map((b) => (b.id === "c1" ? { ...b, content: "Mine" } : b)) };
    const result = checkFreshness(p.freshness, manuallyEdited);
    expect(result.state === "stale" && result.reasons.map((r) => r.kind)).toContain("derived-changed");
  });

  it("legacy edit: records the diffed target blocks and the title for setTitle", () => {
    const d = base();
    const changeSet: ChangeSet = {
      operations: [
        { op: "setTitle", title: "Returns", expectedTitle: "Refunds" },
        { op: "updateBlock", id: "p2", expected: d.blocks[1], changes: { content: "New." } },
      ],
    };
    const p = addProposal(input({ baseDocument: d, changeSet, source: "legacy-edit" }));
    expect(p.freshness.items.map((i) => i.kind).sort()).toEqual(["block", "title"]);
    expect(checkFreshness(p.freshness, { ...d, title: "Returns!" }).state).toBe("stale");
  });

  it("legacy edit: snapshot is taken from the revision it was generated against", () => {
    const generated = base();
    const current = { ...generated, blocks: generated.blocks.map((b) => (b.id === "p2" ? { ...b, content: "Typed meanwhile." } : b)) };
    const changeSet: ChangeSet = {
      operations: [{ op: "updateBlock", id: "p2", expected: generated.blocks[1], changes: { content: "New." } }],
    };
    const p = addProposal(input({ baseDocument: generated, changeSet, source: "legacy-edit" }));
    expect(p.freshness).toEqual(captureFreshness(generated, changeSet));
    expect(p.freshness).not.toEqual(captureFreshness(current, changeSet));
    expect(checkFreshness(p.freshness, generated).state).toBe("fresh");
    expect(checkFreshness(p.freshness, current).state).toBe("stale");
  });

  it("new-document: depends on nothing that exists", () => {
    const d = base();
    const changeSet: ChangeSet = { operations: [{ op: "addBlock", block: blk("n1", "Hello") }] };
    const p = addProposal(input({ baseDocument: d, changeSet, kind: "new-document", source: "legacy-generate" }));
    expect(p.freshness).toEqual({ documentId: "d1", items: [] });
  });

  it("capture is deterministic", () => {
    const d = base();
    const changeSet: ChangeSet = {
      operations: [
        { op: "updateBlock", id: "c1", expected: d.blocks[2], changes: { content: "V" } },
        { op: "updateBlock", id: "p2", expected: d.blocks[1], changes: { content: "N" } },
      ],
    };
    const a = addProposal(input({ baseDocument: d, changeSet, id: "a", createdAt: 1 }));
    const b = addProposal(input({ baseDocument: structuredClone(d), changeSet, id: "b", createdAt: 2 }));
    expect(a.freshness).toEqual(b.freshness);
    expect(JSON.stringify(a.freshness)).toBe(JSON.stringify(b.freshness));
  });

  it("accepts the stale status and staleReasons on the type", () => {
    const d = base();
    const p = addProposal(input({ baseDocument: d, changeSet: { operations: [] } }));
    const stale: typeof p = { ...p, status: "stale", staleReasons: [{ kind: "title-changed", message: "x" }] };
    expect(stale.status).toBe("stale");
  });
});
