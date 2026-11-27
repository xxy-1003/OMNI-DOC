/**
 * T6.12: update Proposals from planUpdate / planUpdateAllUnedited (design 8.3, 3.3; NR4.4, NR5.4).
 * **Validates: Requirements NR4.4, NR5.4**
 * No server, no Gemini.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import { ChangeSetSchema } from "@shared/assistant";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", () => ({
  saveDocument,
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

import { UpdateConfirmView } from "../components/shared/UpdateConfirmPanel";
import type { ContentBlock } from "../core/document/types";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import { contentHash } from "../core/views/linkStatus";
import { useDocumentStore } from "../store/documentStore";
import "../store/proposalFreshness";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { proposeBlockUpdate, proposeUpdateAllUnedited, regenerateUpdate } from "../store/updateActions";

// Make renderToStaticMarkup see the state preset with setState().
const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

const CALVIN = "Calvin cycle builds sugar from carbon dioxide";
const CALVIN_2 = "Calvin cycle builds glucose from carbon dioxide";

function derivedDoc(): OmniDocument {
  const src = {
    id: "doc-1",
    title: "Plants",
    schemaVersion: 1,
    createdAt: "x",
    updatedAt: "x",
    relationships: [],
    views: {},
    blocks: [
      { id: "h1", type: "heading", level: 1, content: "Photosynthesis" },
      { id: "L1", type: "list", content: ["Light reactions capture energy from sunlight", CALVIN] },
      { id: "h3", type: "heading", level: 2, content: "Glossary" },
      { id: "G1", type: "list", content: ["Stomata: pores for gas exchange", "Xylem: carries water upward"] },
    ],
  } as unknown as OmniDocument;
  const added = (r: { changeSet: { operations: Array<{ op: string; block?: ContentBlock }> } }) =>
    r.changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block] : []));
  return { ...src, blocks: [...src.blocks, ...added(extractMindMap(src)), ...added(extractGrid(src))] };
}

const editSource = (d: OmniDocument): OmniDocument => ({
  ...d,
  blocks: d.blocks.map((b) => (b.id === "L1" ? { ...b, content: ["Light reactions capture energy from sunlight", CALVIN_2] } : b)),
});
const setDoc = (d: OmniDocument) => useDocumentStore.setState({ document: d, documents: [d] });
const doc = () => useDocumentStore.getState().document;
const node = (d: OmniDocument) =>
  d.blocks.find((b) => b.type === "concept" && b.origin?.refs.some((r) => r.kind === "item" && (r.text === CALVIN || r.text === CALVIN_2)))!;

beforeEach(() => {
  const d = editSource(derivedDoc());
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  saveDocument.mockClear();
});

describe("update Proposal creation", () => {
  it("builds a source 'update' Proposal with title, old and new text, and a freshness snapshot; the document is untouched", () => {
    const before = doc();
    const target = node(before);
    const r = proposeBlockUpdate([target.id]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.proposal;
    expect(p).toMatchObject({ source: "update", intent: "update", status: "pending", documentId: "doc-1" });
    expect(p.update).toMatchObject({ title: "Update from text", scope: "block", requiresConfirmation: false });
    expect(p.update!.blocks[0]).toMatchObject({ blockId: target.id, before: target.content });
    expect(p.update!.blocks[0].after).not.toBe(target.content);
    const op = p.changeSet.operations[0];
    expect(op).toMatchObject({ op: "updateBlock", id: target.id });
    // Snapshot: the derived block, its ref items and its refs' sources.
    expect(p.freshness.items.some((i) => i.kind === "block" && i.blockId === target.id && i.role === "derived")).toBe(true);
    expect(p.freshness.items.some((i) => i.kind === "ref" && i.blockId === target.id)).toBe(true);
    expect(doc()).toBe(before);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("Update all unedited lists the unedited blocks of the view; nothing to update gives ok:false", () => {
    const r = proposeUpdateAllUnedited("mindmap");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.proposal.update).toMatchObject({ title: "Update all unedited", scope: "all" });
    setDoc(derivedDoc());
    expect(proposeUpdateAllUnedited("mindmap")).toMatchObject({ ok: false, reason: "nothing-to-update" });
  });
});

describe("apply and undo", () => {
  it("applies through applyProposal: content, generatedHash and refs change, saved once, undo restores", async () => {
    const before = doc();
    const target = node(before);
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    // generatedHash is not changed before the apply.
    expect(doc().blocks.find((b) => b.id === target.id)!.origin!.generatedHash).toBe(target.origin!.generatedHash);

    const outcome = await applyProposal(r.proposal.id);
    expect(JSON.stringify(outcome)).toContain('"ok":true');
    expect(saveDocument).toHaveBeenCalledTimes(1);
    const after = doc().blocks.find((b) => b.id === target.id)!;
    expect(after.content).not.toBe(target.content);
    expect(after.origin!.generatedHash).toBe(contentHash(after.content));
    expect(after.origin!.refs[0]).toMatchObject({ text: CALVIN_2, aligned: CALVIN_2 });
    expect(useProposalStore.getState().get(r.proposal.id)?.status).toBe("applied");
    // Sources are untouched.
    expect(doc().blocks.find((b) => b.id === "L1")).toEqual(before.blocks.find((b) => b.id === "L1"));

    const undo = await useDocumentStore.getState().undoAssistantChange();
    expect(undo.ok).toBe(true);
    expect(doc().blocks.find((b) => b.id === target.id)).toEqual(target);
  });

  it("does not move generatedHash for a discarded Proposal", () => {
    const target = node(doc());
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    useProposalStore.getState().discard(r.proposal.id);
    expect(doc().blocks.find((b) => b.id === target.id)).toBe(target);
  });
});

describe("stale refusal", () => {
  const mutate = (fn: (d: OmniDocument) => OmniDocument) => setDoc(fn(doc()));
  it.each([
    ["a source edit", (d: OmniDocument) => ({ ...d, blocks: d.blocks.map((b) => (b.id === "L1" ? { ...b, content: ["x", "Calvin cycle makes glucose"] } : b)) })],
    ["a derived-block edit", (d: OmniDocument, id?: string) => ({ ...d, blocks: d.blocks.map((b) => (b.id === id ? { ...b, content: "Mine" } : b)) })],
    ["a delete", (d: OmniDocument, id?: string) => ({ ...d, blocks: d.blocks.filter((b) => b.id !== id) })],
  ])("after %s the Proposal is stale and even a second confirmation does not apply it", async (_n, fn) => {
    const target = node(doc());
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    mutate((d) => (fn as (d: OmniDocument, id: string) => OmniDocument)(d, target.id));
    const stored = useProposalStore.getState().get(r.proposal.id)!;
    expect(stored.status).toBe("stale");
    const docBefore = doc();
    saveDocument.mockClear();

    const outcome = await applyProposal(r.proposal.id, { confirmed: true });
    expect(outcome).toMatchObject({ ok: false, reason: "stale" });
    expect(doc()).toBe(docBefore);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("direct store call with the stale snapshot is refused", async () => {
    const target = node(doc());
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    mutate((d) => ({ ...d, blocks: d.blocks.filter((b) => b.id !== target.id) }));
    const result = await useDocumentStore.getState().applyAssistantChangeSet("doc-1", r.proposal.changeSet, {
      freshness: r.proposal.freshness,
      confirmedSourceChange: true,
    });
    expect(result).toMatchObject({ ok: false, error: { kind: "stale-proposal" } });
  });

  it("regenerate supersedes the stale Proposal with a fresh one that applies", async () => {
    const target = node(doc());
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    mutate((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === target.id ? { ...b, content: "Mine" } : b)) }));
    expect(useProposalStore.getState().get(r.proposal.id)?.status).toBe("stale");
    const again = regenerateUpdate(r.proposal.id);
    expect(again?.ok).toBe(true);
    if (!again?.ok) return;
    expect(useProposalStore.getState().get(r.proposal.id)?.status).toBe("discarded");
    expect((await applyProposal(again.proposal.id, { confirmed: true })).ok).toBe(true);
  });
});

describe("second confirmation", () => {
  it("an edited block needs the confirmation; refused without it, applied with it", async () => {
    const target = node(doc());
    setDoc({ ...doc(), blocks: doc().blocks.map((b) => (b.id === target.id ? { ...b, content: "My own label" } : b)) });
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    expect(r.proposal.update).toMatchObject({ requiresConfirmation: true });
    expect(await applyProposal(r.proposal.id)).toMatchObject({ ok: false, reason: "needs-confirmation" });
    expect(saveDocument).not.toHaveBeenCalled();
    expect((await applyProposal(r.proposal.id, { confirmed: true })).ok).toBe(true);
    expect(doc().blocks.find((b) => b.id === target.id)!.content).not.toBe("My own label");
  });

});

describe("baseline-unknown rule block", () => {
  const unknownTarget = () => {
    const target = node(doc());
    setDoc({
      ...doc(),
      blocks: doc().blocks.map((b) => {
        if (b.id !== target.id) return b;
        const origin = { ...b.origin! } as Record<string, unknown>;
        delete origin.generatedHash;
        return { ...b, origin } as ContentBlock;
      }),
    });
    return doc().blocks.find((b) => b.id === target.id)!;
  };

  it("a single-block update is proposed, needs the second confirmation, and applies with it", async () => {
    const target = unknownTarget();
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    expect(r.proposal.update).toMatchObject({ requiresConfirmation: true });
    expect(ChangeSetSchema.safeParse(r.proposal.changeSet).success).toBe(true);
    expect(await applyProposal(r.proposal.id)).toMatchObject({ ok: false, reason: "needs-confirmation" });
    expect(doc().blocks.find((b) => b.id === target.id)).toBe(target);
    expect((await applyProposal(r.proposal.id, { confirmed: true })).ok).toBe(true);
    const after = doc().blocks.find((b) => b.id === target.id)!;
    expect(after.content).not.toBe(target.content);
    expect(after.origin!.generatedHash).toBe(contentHash(after.content));
    // Source blocks are never changed.
    expect(doc().blocks.find((b) => b.id === "L1")!.content).toEqual(["Light reactions capture energy from sunlight", CALVIN_2]);
  });

  it("undo restores the block without a baseline", async () => {
    const target = unknownTarget();
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    await applyProposal(r.proposal.id, { confirmed: true });
    expect((await useDocumentStore.getState().undoAssistantChange()).ok).toBe(true);
    expect(doc().blocks.find((b) => b.id === target.id)).toEqual(target);
  });

  it("a Proposal is stale when the block changes afterwards, even with confirmation", async () => {
    const target = unknownTarget();
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    setDoc({ ...doc(), blocks: doc().blocks.map((b) => (b.id === target.id ? { ...b, content: "Mine" } : b)) });
    expect(useProposalStore.getState().get(r.proposal.id)?.status).toBe("stale");
    expect(await applyProposal(r.proposal.id, { confirmed: true })).toMatchObject({ ok: false, reason: "stale" });
    expect(doc().blocks.find((b) => b.id === target.id)!.content).toBe("Mine");
  });

  it("the changeSet's expected snapshot is checked against the current block", async () => {
    const target = unknownTarget();
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    setDoc({ ...doc(), blocks: doc().blocks.map((b) => (b.id === target.id ? { ...b, content: "Mine" } : b)) });
    const result = await useDocumentStore.getState().applyAssistantChangeSet("doc-1", r.proposal.changeSet, { confirmedSourceChange: true });
    expect(result.ok).toBe(false);
  });

  it("Update all unedited still skips it as baseline-unknown", () => {
    const target = unknownTarget();
    const r = proposeUpdateAllUnedited("mindmap");
    const skipped = r.skipped.find((s) => s.blockId === target.id);
    expect(skipped?.reason).toBe("baseline-unknown");
    if (r.ok) expect(r.proposal.changeSet.operations.some((op) => "id" in op && op.id === target.id)).toBe(false);
  });
});

describe("UpdateConfirmView", () => {
  const render = (status: "pending" | "stale", edited = false) => {
    const target = node(doc());
    if (edited) setDoc({ ...doc(), blocks: doc().blocks.map((b) => (b.id === target.id ? { ...b, content: "Mine" } : b)) });
    const r = proposeBlockUpdate([target.id]);
    if (!r.ok) throw new Error("plan");
    if (status === "stale") useProposalStore.getState().markStale(r.proposal.id, [{ kind: "source-changed", message: "The source changed." } as never]);
    const p = useProposalStore.getState().get(r.proposal.id)!;
    return renderToStaticMarkup(createElement(UpdateConfirmView, { proposal: p, onApply: () => {}, onDiscard: () => {}, onRegenerate: () => {} }));
  };
  const apply = (html: string) => /<button[^>]*>Apply<\/button>/.exec(html)![0];

  it("pending: shows the title and old and new text; Apply is enabled when no confirmation is needed", () => {
    const html = render("pending");
    expect(html).toContain("Update from text");
    expect(html).toContain(CALVIN.slice(0, 20));
    expect(apply(html)).not.toContain("disabled");
    expect(html).not.toContain("checkbox");
    expect(html).not.toContain("Regenerate");
  });

  it("an edited block shows the checkbox and a disabled Apply", () => {
    const html = render("pending", true);
    expect(html).toContain('type="checkbox"');
    expect(apply(html)).toContain("disabled");
  });

  it("stale: Apply and checkbox disabled, reason shown, Regenerate offered", () => {
    const html = render("stale", true);
    expect(apply(html)).toContain("disabled");
    expect(/<input[^>]*checkbox[^>]*/.exec(html)![0]).toContain("disabled");
    expect(html).toContain("The source changed.");
    expect(html).toContain("Regenerate");
  });
});
