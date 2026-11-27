// T6.22, P9: edited derived content is never silently overwritten. Design 17 P9.
// **Validates: Requirements NR4.5, NR5.3**
// For any edited derived block (content hash != generatedHash), no operation (chat or AI Proposal,
// extract, "Update all unedited", bulk update, sync plan) changes its content without the explicit
// per-block action and the second confirmation. No server, no network, no Gemini: the chat store gets a
// canned response and `fetch`-level code is never reached.
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";
import type { ChangeSet } from "@shared/assistant/changeSet";
import { ownerOf } from "@shared/document/ownership";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: unknown) => doc,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import type { ContentBlock, OmniDocument } from "../core/document/types";
import type { OwnerView } from "../core/document/ownership";
import { checkFreshness } from "../core/document";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import { contentHash, isContentEdited } from "../core/views/linkStatus";
import { planUpdate, planUpdateAllUnedited } from "../core/views/sync";
import { createChatStore } from "../store/chatStore";
import { useDocumentStore } from "../store/documentStore";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { proposeBlockUpdate, proposeUpdateAllUnedited } from "../store/updateActions";
import { updateAllUneditedWithAI } from "../store/aiUpdateActions";

// ---------------------------------------------------------------------------------------------
// Fixture: the same derived document as the P8 test, then random edits
// ---------------------------------------------------------------------------------------------

const L1 = ["Light reactions capture energy from sunlight", "Calvin cycle builds sugar from carbon dioxide"];
const S1 = ["Boil the water", "Add tea leaves", "Pour the water and wait"];
const G1 = ["Stomata: pores for gas exchange", "Xylem: carries water upward", "Phloem: carries sugar around"];

function sourceDoc(l1: string[]): OmniDocument {
  return {
    id: "doc-1",
    title: "Tea and plants",
    schemaVersion: 1,
    createdAt: "x",
    updatedAt: "x",
    relationships: [],
    views: {},
    blocks: [
      { id: "h1", type: "heading", level: 1, content: "Photosynthesis" },
      { id: "L1", type: "list", content: l1 },
      { id: "h2", type: "heading", level: 2, content: "Steps to brew tea" },
      { id: "S1", type: "list", ordered: true, content: S1 },
      { id: "h3", type: "heading", level: 2, content: "Glossary" },
      { id: "G1", type: "list", content: G1 },
    ],
  } as unknown as OmniDocument;
}

const added = (r: { changeSet: { operations: Array<{ op: string; block?: ContentBlock }> } }) =>
  r.changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block] : []));

const BASE: OmniDocument = (() => {
  const src = sourceDoc(L1);
  return { ...src, blocks: [...src.blocks, ...added(extractMindMap(src)), ...added(extractFlowchart(src)), ...added(extractGrid(src))] };
})();
// Derived blocks with plain text content. Tables update per row and are checked separately below.
const TEXT_DERIVED = BASE.blocks.filter((b) => b.origin && b.type !== "table").map((b) => b.id);

type Mode = "keep" | "edit" | "editAi";
const scenario = fc.record({
  modes: fc.array(fc.constantFrom<Mode>("keep", "edit", "editAi"), { minLength: TEXT_DERIVED.length, maxLength: TEXT_DERIVED.length }),
  sourceChanged: fc.boolean(),
  view: fc.constantFrom<OwnerView>("grid", "mindmap", "flowchart"),
});

function build(s: { modes: Mode[]; sourceChanged: boolean }) {
  const modeOf = new Map(TEXT_DERIVED.map((id, i) => [id, s.modes[i]]));
  const blocks = BASE.blocks.map((b): ContentBlock => {
    if (b.id === "L1" && s.sourceChanged) return { ...b, content: [L1[0], "Calvin cycle builds glucose from carbon dioxide"] } as ContentBlock;
    const m = modeOf.get(b.id);
    if (!m || m === "keep" || !b.origin) return b;
    const origin = m === "editAi" ? { ...b.origin, method: "ai" as const } : b.origin;
    return { ...b, content: `${String(b.content)} (edited)`, origin } as ContentBlock;
  });
  const doc = { ...BASE, blocks } as OmniDocument;
  const edited = doc.blocks.filter((b) => b.origin && b.type !== "table" && isContentEdited(b));
  return { doc, edited };
}

const NEW_TEXT = "Refreshed wording";

function snapshotOf(b: ContentBlock) {
  return { type: b.type, content: b.content, ...(b.origin ? { origin: b.origin } : {}) };
}

/** The refs the server writes for an update: the plan's refreshed refs. */
function refreshedRefs(doc: OmniDocument, id: string) {
  const plan = planUpdate([id], doc)[0];
  return plan.ok ? plan.refs.map((r) => r.next) : doc.blocks.find((b) => b.id === id)!.origin!.refs;
}

/** An AI answer that rewrites `id` (an explicit update when `update` is true, a chat edit otherwise). */
function aiResponse(doc: OmniDocument, id: string, update: boolean): AssistantResponse {
  const block = doc.blocks.find((b) => b.id === id)!;
  const changes = update
    ? { content: NEW_TEXT, origin: { ...block.origin!, method: "ai", refs: refreshedRefs(doc, id), generatedHash: contentHash(NEW_TEXT) } }
    : { content: NEW_TEXT };
  return {
    documentId: doc.id,
    reply: "Done.",
    ...(update ? { intent: "update", updateBlockIds: [id] } : { intent: "edit" }),
    targetView: ownerOf(block.type),
    changeSet: { operations: [{ op: "updateBlock", id, expected: snapshotOf(block), changes }] },
  } as unknown as AssistantResponse;
}

function makeChat(respond: (req: ChatRequest) => AssistantResponse) {
  const requests: ChatRequest[] = [];
  let n = 0;
  const chat = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      return structuredClone(respond(req));
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
  return { chat, requests };
}

const proposals = () => useProposalStore.getState();
const current = () => useDocumentStore.getState().document;
const content = (id: string) => current().blocks.find((b) => b.id === id)?.content;
const lastProposalId = (chat: ReturnType<typeof makeChat>["chat"]) => [...chat.getState().messages].reverse().find((m) => m.proposalId)!.proposalId!;
const ids = (cs: ChangeSet) => cs.operations.flatMap((o) => ("id" in o ? [o.id] : []));

function reset(doc: OmniDocument) {
  useDocumentStore.setState({ document: structuredClone(doc), undoLog: [], isLoading: false });
  useSelectionStore.setState({ selectedBlockIds: [] });
  proposals().clear();
}

// Deterministic by default (fixed seed). Set PBT_SEED to explore other inputs.
fc.configureGlobal({ seed: Number(process.env.PBT_SEED ?? 1452965561) });

beforeEach(() => reset(BASE));

// ---------------------------------------------------------------------------------------------

describe("P9: an edited derived block changes only by the explicit per-block action and the second confirmation", () => {
  it("sync plans: Update all never includes an edited block; a single-block plan asks for the second confirmation", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { doc, edited } = build(s);
        fc.pre(edited.length > 0);
        const bulk = planUpdateAllUnedited(doc, s.view);
        const planned = new Set(bulk.plans.map((p) => p.blockId));
        for (const e of edited) expect(planned.has(e.id)).toBe(false);
        // A table updates per row: an edited row is never part of a bulk update.
        for (const p of bulk.plans) if (p.kind === "rule" && p.rows) for (const r of p.rows) if (r.action === "update") expect(r.edited).toBe(false);

        for (const e of edited) {
          const single = planUpdate([e.id], doc)[0];
          if (single.ok) expect(single.needsConfirmation).toBe(true);
        }
      }),
      { numRuns: 150 },
    );
  });

  it("bulk updates: the Update all Proposal and the bulk AI request never carry an edited block, even when confirmed", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const { doc, edited } = build(s);
        fc.pre(edited.length > 0);
        const before = new Map(edited.map((e) => [e.id, JSON.stringify(e.content)]));
        reset(doc);

        const rule = proposeUpdateAllUnedited(s.view);
        if (rule.ok) {
          expect(ids(rule.proposal.changeSet).filter((id) => before.has(id))).toEqual([]);
          await applyProposal(rule.proposal.id, { confirmed: true });
          for (const [id, json] of before) expect(JSON.stringify(content(id))).toBe(json);
        }

        reset(doc);
        const { chat, requests } = makeChat(() => ({ documentId: doc.id, reply: "Nothing to change.", changeSet: { operations: [] } }) as unknown as AssistantResponse);
        chat.getState().setActiveView(s.view);
        await updateAllUneditedWithAI(s.view, { chat, documentStore: useDocumentStore });
        for (const r of requests) for (const id of r.updateBlockIds ?? []) expect(before.has(id)).toBe(false);
      }),
      { numRuns: 80 },
    );
  });

  it("any Change_Set that changes or deletes an edited block is refused without the confirmation and leaves the document as it was", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, fc.constantFrom("update", "delete", "extract-with-update"), fc.boolean(), async (s, kind, selected) => {
        const { doc, edited } = build(s);
        fc.pre(edited.length > 0);
        const target = edited[0];
        reset(doc);
        const before = structuredClone(current());
        const operations: ChangeSet["operations"] =
          kind === "delete"
            ? [{ op: "deleteBlock", id: target.id, expected: snapshotOf(target) } as never]
            : [
                ...(kind === "extract-with-update"
                  ? [{ op: "addBlock", block: { id: "new-block", type: "concept", content: "New idea" } } as never]
                  : []),
                { op: "updateBlock", id: target.id, expected: snapshotOf(target), changes: { content: NEW_TEXT } } as never,
              ];
        const result = await useDocumentStore.getState().applyAssistantChangeSet(doc.id, { operations }, {
          ...(selected ? { selectedBlockIds: [target.id] } : {}),
        });
        expect(result.ok).toBe(false);
        expect(current()).toEqual(before);

        // Only the explicit approval lets it through.
        const confirmed = await useDocumentStore.getState().applyAssistantChangeSet(doc.id, { operations }, { confirmedSourceChange: true });
        expect(confirmed.ok).toBe(true);
      }),
      { numRuns: 80 },
    );
  });

  it("a chat Proposal that rewrites a selected edited block stays pending until the second confirmation", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const { doc, edited } = build(s);
        const target = edited.find((b) => ownerOf(b.type) === s.view);
        fc.pre(target !== undefined);
        reset(doc);
        const id = target!.id;
        useSelectionStore.setState({ selectedBlockIds: [id] });
        const { chat } = makeChat(() => aiResponse(doc, id, false));
        chat.getState().setActiveView(s.view);
        await chat.getState().send("shorten this");
        const proposalId = lastProposalId(chat);
        // A chat edit of a block whose cited source text has since drifted is born stale (freshness
        // refuses it by design, whatever the confirmation). This property is about the second
        // confirmation, so only fresh proposals are of interest here.
        fc.pre(checkFreshness(proposals().get(proposalId)!.freshness, current()).state === "fresh");

        const before = JSON.stringify(content(id));
        await chat.getState().applyProposal(proposalId);
        expect(JSON.stringify(content(id))).toBe(before);
        expect(proposals().get(proposalId)?.status).toBe("pending");

        await chat.getState().applyProposal(proposalId, true);
        expect(content(id)).toBe(NEW_TEXT);
      }),
      { numRuns: 60 },
    );
  });

  it("an explicit per-block update (rule or AI) of an edited block applies only after the second confirmation", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const { doc, edited } = build(s);
        const target = edited.find((b) => ownerOf(b.type) === s.view);
        fc.pre(target !== undefined);
        reset(doc);
        const id = target!.id;
        const before = JSON.stringify(content(id));
        const plan = planUpdate([id], doc, { view: s.view })[0];
        fc.pre(plan.ok);
        if (!plan.ok) return;

        if (plan.kind === "rule") {
          const proposed = proposeBlockUpdate([id], { view: s.view });
          expect(proposed.ok).toBe(true);
          if (!proposed.ok) return;
          const refused = await applyProposal(proposed.proposal.id);
          expect(refused).toMatchObject({ ok: false, reason: "needs-confirmation" });
          expect(JSON.stringify(content(id))).toBe(before);
          const done = await applyProposal(proposed.proposal.id, { confirmed: true });
          expect(done.ok).toBe(true);
          expect(JSON.stringify(content(id))).not.toBe(before);
        } else {
          const { chat } = makeChat(() => aiResponse(doc, id, true));
          chat.getState().setActiveView(s.view);
          const outcome = await chat.getState().requestUpdate([id]);
          expect(outcome.sent).toBe(true);
          const proposalId = lastProposalId(chat);
          await chat.getState().applyProposal(proposalId);
          expect(JSON.stringify(content(id))).toBe(before);
          expect(proposals().get(proposalId)?.status).toBe("pending");
          await chat.getState().applyProposal(proposalId, true);
          expect(content(id)).toBe(NEW_TEXT);
        }
      }),
      { numRuns: 60 },
    );
  });

  it("a block whose content still matches its generatedHash is not edited, so the guard does not ask", async () => {
    const doc = build({ modes: TEXT_DERIVED.map(() => "keep" as Mode), sourceChanged: false }).doc;
    reset(doc);
    const target = doc.blocks.find((b) => b.id === TEXT_DERIVED[0])!;
    expect(isContentEdited(target)).toBe(false);
    const result = await useDocumentStore.getState().applyAssistantChangeSet(
      doc.id,
      { operations: [{ op: "updateBlock", id: target.id, expected: snapshotOf(target), changes: { content: NEW_TEXT } } as never] },
      {},
    );
    expect(result.ok).toBe(true);
  });
});
