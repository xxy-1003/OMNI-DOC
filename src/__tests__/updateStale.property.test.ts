/**
 * Feature: multi-view-ai-sync-formatting, T6.18, Property 4
 * P4. An update Proposal goes stale when a cited source changes, the derived block it updates changes,
 * or a source is moved or deleted so that a ref no longer resolves. A stale Proposal is never applied,
 * not even with the second confirmation (confirmed = true).
 * **Validates: Requirements NR4.7, NR5.5, NR5.8, NR5.10, NR5.11**
 * No server, no Gemini.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";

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

import type { ContentBlock } from "../core/document/types";
import { extractMindMap } from "../core/views/extract/mindmap";
import { useDocumentStore } from "../store/documentStore";
import "../store/proposalFreshness";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore, type Proposal } from "../store/proposalStore";
import { proposeBlockUpdate, proposeUpdateAllUnedited } from "../store/updateActions";

const CALVIN = "Calvin cycle builds sugar from carbon dioxide";
const CALVIN_2 = "Calvin cycle builds glucose from carbon dioxide";
const LIGHT = "Light reactions capture energy from sunlight";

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
      { id: "L1", type: "list", content: [LIGHT, CALVIN] },
    ],
  } as unknown as OmniDocument;
  const added = extractMindMap(src).changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block as ContentBlock] : []));
  const doc = { ...src, blocks: [...src.blocks, ...added] };
  // The source's Calvin item changed after the extraction, so the node can be updated.
  return {
    ...doc,
    blocks: doc.blocks.map((b) => (b.id === "L1" ? { ...b, content: [LIGHT, CALVIN_2] } : b)),
  } as OmniDocument;
}

const BASE = derivedDoc();
const TARGET = BASE.blocks.find(
  (b) => b.type === "concept" && b.origin?.refs.some((r) => r.kind === "item" && r.text === CALVIN),
)!;

type Change = { kind: "sourceEdit"; item: number; suffix: string } | { kind: "sourceAddItem"; text: string } | { kind: "sourceDelete" } | { kind: "sourceMove" } | { kind: "derivedEdit"; text: string } | { kind: "derivedDelete" };

const changeArb: fc.Arbitrary<Change> = fc.oneof(
  fc.record({ kind: fc.constant("sourceEdit" as const), item: fc.constantFrom(0, 1), suffix: fc.constantFrom(" (x)", " today", "!") }),
  fc.record({ kind: fc.constant("sourceAddItem" as const), text: fc.constantFrom("Brand new item", "Another item") }),
  fc.constant({ kind: "sourceDelete" as const }),
  fc.constant({ kind: "sourceMove" as const }),
  fc.record({ kind: fc.constant("derivedEdit" as const), text: fc.constantFrom("Mine", "My own label") }),
  fc.constant({ kind: "derivedDelete" as const }),
);

function applyChange(d: OmniDocument, c: Change): OmniDocument {
  const blocks = d.blocks as ContentBlock[];
  switch (c.kind) {
    case "sourceEdit":
      return {
        ...d,
        blocks: blocks.map((b) =>
          b.id === "L1" ? { ...b, content: (b.content as string[]).map((t, i) => (i === c.item ? `${t}${c.suffix}` : t)) } : b,
        ),
      } as OmniDocument;
    case "sourceAddItem":
      return { ...d, blocks: blocks.map((b) => (b.id === "L1" ? { ...b, content: [...(b.content as string[]), c.text] } : b)) } as OmniDocument;
    case "sourceDelete":
      return { ...d, blocks: blocks.filter((b) => b.id !== "L1") } as OmniDocument;
    case "sourceMove": {
      // The cited item leaves its block and lands in another one: the ref no longer resolves.
      const moved = { id: "P9", type: "paragraph", content: CALVIN_2 } as ContentBlock;
      return {
        ...d,
        blocks: [...blocks.map((b) => (b.id === "L1" ? { ...b, content: (b.content as string[]).filter((t) => t !== CALVIN_2) } : b)), moved],
      } as OmniDocument;
    }
    case "derivedEdit":
      return { ...d, blocks: blocks.map((b) => (b.id === TARGET.id ? { ...b, content: c.text } : b)) } as OmniDocument;
    case "derivedDelete":
      return { ...d, blocks: blocks.filter((b) => b.id !== TARGET.id) } as OmniDocument;
  }
}

type Maker = "block" | "all" | "ai";
const makerArb = fc.constantFrom<Maker>("block", "all", "ai");

function propose(maker: Maker): Proposal {
  if (maker === "ai") {
    // An AI update Proposal: a normal assistant Proposal with intent "update" that rewrites the derived block.
    const changeSet: ChangeSet = {
      operations: [
        {
          op: "updateBlock",
          id: TARGET.id,
          expected: { type: TARGET.type, content: TARGET.content, origin: TARGET.origin },
          changes: { content: "AI rewrite of the node" },
        },
      ],
    } as unknown as ChangeSet;
    return useProposalStore.getState().add({
      kind: "changes",
      source: "assistant",
      intent: "update",
      documentId: BASE.id,
      baseDocument: BASE,
      reply: "update",
      changeSet,
    });
  }
  const r = maker === "block" ? proposeBlockUpdate([TARGET.id]) : proposeUpdateAllUnedited("mindmap");
  if (!r.ok) throw new Error("no update plan");
  return r.proposal;
}

beforeEach(() => {
  useDocumentStore.setState({ document: BASE, documents: [BASE], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  saveDocument.mockClear();
});

describe("Feature: multi-view-ai-sync-formatting, Property 4", () => {
  it("a changed cited source, a changed derived block or an unresolved ref makes an update Proposal stale and unappliable", async () => {
    await fc.assert(
      fc.asyncProperty(makerArb, changeArb, fc.boolean(), async (maker, change, confirmed) => {
        useDocumentStore.setState({ document: BASE, documents: [BASE], error: null, undoLog: [] });
        useProposalStore.getState().clear();
        saveDocument.mockClear();

        const proposal = propose(maker);
        const changed = applyChange(BASE, change);
        useDocumentStore.setState({ document: changed, documents: [changed] });

        expect(useProposalStore.getState().get(proposal.id)?.status).toBe("stale");

        const outcome = await applyProposal(proposal.id, { confirmed });
        expect(outcome).toMatchObject({ ok: false, reason: "stale" });

        // The store itself refuses the snapshot too, with the second confirmation given.
        const direct = await useDocumentStore.getState().applyAssistantChangeSet(BASE.id, proposal.changeSet, {
          freshness: proposal.freshness,
          confirmedSourceChange: true,
        });
        expect(direct).toMatchObject({ ok: false, error: { kind: "stale-proposal" } });

        const after = useDocumentStore.getState();
        expect(after.document).toBe(changed);
        expect(after.undoLog).toHaveLength(0);
        expect(saveDocument).not.toHaveBeenCalled();
        expect(useProposalStore.getState().get(proposal.id)?.status).not.toBe("applied");
      }),
      { numRuns: 100 },
    );
  });
});
