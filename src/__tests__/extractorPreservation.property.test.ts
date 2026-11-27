/**
 * T5.10: preservation of original text with extractor Proposals (NR14.1).
 *
 * Feature: multi-view-ai-sync-formatting, Property extractor-preservation
 *
 * Random sequences of extract (Mind Map, Flowchart, Grid), apply, undo, discard, node edit, node
 * delete, explicit Text-editor edits and apply attempts on stale Proposals are run against the
 * stores. The expected source blocks and title are modelled in the test and change only on a Text
 * edit. Derived blocks are byte-identical across Text edits, and an apply only adds new blocks.
 *
 * Validates: Requirements NR14.1, NR1.1, NR1.2, NR1.5, NR4.4
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (d: OmniDocument) => d,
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

import { isSourceBlock } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { runExtraction, useExtractPanelStore, type ExtractView } from "../store/extractActions";
import { applyProposal, discardProposal } from "../store/proposalActions";
import "../store/proposalFreshness";
import { useProposalStore } from "../store/proposalStore";

const original: OmniDocument = {
  id: "doc-1",
  title: "Security basics",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Network security", level: 1 },
    { id: "p1", type: "paragraph", content: "Firewalls filter traffic between networks." },
    { id: "h2", type: "heading", content: "Access control", level: 2 },
    { id: "l1", type: "list", content: ["Passwords", "Tokens", "Biometrics"], ordered: false },
    { id: "l2", type: "list", content: ["Open the console", "Reset the password", "Sign in again"], ordered: true },
    { id: "p2", type: "paragraph", content: "Never share codes." },
  ],
  relationships: [],
  views: {},
};

type Action =
  | { kind: "extract"; view: ExtractView }
  | { kind: "apply"; pick: number }
  | { kind: "undo"; pick: number }
  | { kind: "discard"; pick: number }
  | { kind: "nodeEdit"; pick: number; text: string }
  | { kind: "nodeDelete"; pick: number }
  | { kind: "textEdit"; pick: number; text: string }
  | { kind: "titleEdit"; text: string }
  | { kind: "textDelete"; pick: number }
  | { kind: "staleApply"; pick: number; text: string };

const arbView = fc.constantFrom<ExtractView>("mindmap", "flowchart", "grid");
const arbText = fc.string({ minLength: 1, maxLength: 14 }).filter((t) => t.trim().length > 0);
const arbAction: fc.Arbitrary<Action> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("extract" as const), view: arbView }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("apply" as const), pick: fc.nat(10) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("undo" as const), pick: fc.nat(10) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("discard" as const), pick: fc.nat(10) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("nodeEdit" as const), pick: fc.nat(30), text: arbText }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("nodeDelete" as const), pick: fc.nat(30) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("textEdit" as const), pick: fc.nat(10), text: arbText }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("titleEdit" as const), text: arbText }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("textDelete" as const), pick: fc.nat(10) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("staleApply" as const), pick: fc.nat(10), text: arbText }) },
);

let staleRefused = 0;
let applied = 0;
const SCRIPT: Action[] = [
  { kind: "extract", view: "mindmap" },
  { kind: "staleApply", pick: 0, text: "again" },
  { kind: "extract", view: "flowchart" },
  { kind: "apply", pick: 0 },
  { kind: "nodeEdit", pick: 0, text: "edited" },
  { kind: "nodeDelete", pick: 1 },
  { kind: "undo", pick: 0 },
  { kind: "extract", view: "grid" },
  { kind: "discard", pick: 0 },
  { kind: "textEdit", pick: 1, text: "changed" },
];
const docStore = () => useDocumentStore.getState();
const doc = () => docStore().document;
const allProposals = () => Object.values(useProposalStore.getState().proposals);
const derived = (d: OmniDocument) => d.blocks.filter((b) => !isSourceBlock(b));
const sources = (d: OmniDocument) => d.blocks.filter(isSourceBlock);
const json = (v: unknown) => JSON.stringify(v);

interface Model {
  sources: OmniDocument["blocks"];
  title: string;
  /** Number of Text-editor actions that changed anything. */
  textEdits: number;
}

function reset(): Model {
  useDocumentStore.setState({ document: structuredClone(original), documents: [], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  useExtractPanelStore.setState({ empty: {} });
  return { sources: structuredClone(sources(original)), title: original.title, textEdits: 0 };
}

/** Explicit Text-editor edit of one source block. Changes the model the same way. */
async function textEdit(model: Model, pick: number, text: string): Promise<void> {
  const target = model.sources.length > 0 ? model.sources[pick % model.sources.length] : undefined;
  if (!target) return;
  const content = target.type === "list" ? [text, "second"] : text;
  await docStore().updateContentBlock(target.id, { content });
  model.sources = model.sources.map((b) => (b.id === target.id ? { ...b, content } : b));
  model.textEdits++;
}

async function perform(model: Model, action: Action): Promise<void> {
  switch (action.kind) {
    case "extract": {
      const before = doc();
      runExtraction(action.view);
      expect(doc()).toBe(before); // extraction only makes a Proposal
      return;
    }
    case "apply": {
      const pending = allProposals().filter((p) => p.status === "pending");
      if (pending.length === 0) return;
      const p = pending[action.pick % pending.length];
      const before = doc();
      const result = await applyProposal(p.id); // never confirmed: extractors must not need it
      if (!result.ok) {
        expect(result.reason).not.toBe("needs-confirmation");
        return;
      }
      // Re-extraction adds only new blocks: every earlier block is unchanged, new ids are all derived.
      const after = doc();
      for (const b of before.blocks) expect(json(after.blocks.find((x) => x.id === b.id))).toBe(json(b));
      const known = new Set(before.blocks.map((b) => b.id));
      for (const b of after.blocks) if (!known.has(b.id)) expect(isSourceBlock(b)).toBe(false);
      return;
    }
    case "staleApply": {
      // Make a Proposal stale with an explicit Text edit, then try to apply it.
      const open = allProposals().filter((p) => p.status === "pending");
      if (open.length === 0) return;
      const p = open[action.pick % open.length];
      const cited = p.freshness.items.find((i) => i.kind === "block");
      const edited = cited && cited.kind === "block" ? model.sources.find((b) => b.id === cited.blockId) : undefined;
      if (edited) {
        const idx = model.sources.indexOf(edited);
        await textEdit(model, idx, action.text);
      }
      const now = useProposalStore.getState().get(p.id);
      if (now?.status !== "stale") return;
      const beforeDoc = doc();
      const beforeLog = docStore().undoLog.length;
      const result = await applyProposal(p.id, { confirmed: true });
      staleRefused++;
      expect(result.ok).toBe(false);
      expect(doc()).toBe(beforeDoc);
      expect(docStore().undoLog.length).toBe(beforeLog);
      expect(useProposalStore.getState().get(p.id)?.status).toBe("stale");
      return;
    }
    case "undo": {
      const applied = docStore().undoLog.filter((r) => r.status === "applied");
      if (applied.length === 0) return;
      await docStore().undoAssistantChange(applied[action.pick % applied.length].id);
      return;
    }
    case "discard": {
      const open = allProposals().filter((p) => p.status === "pending" || p.status === "stale");
      if (open.length === 0) return;
      const before = doc();
      discardProposal(open[action.pick % open.length].id);
      expect(doc()).toBe(before);
      return;
    }
    case "nodeEdit": {
      const nodes = derived(doc()).filter((b) => typeof b.content === "string");
      if (nodes.length === 0) return;
      await docStore().updateContentBlock(nodes[action.pick % nodes.length].id, { content: action.text });
      return;
    }
    case "nodeDelete": {
      const nodes = derived(doc());
      if (nodes.length === 0) return;
      await docStore().deleteContentBlock(nodes[action.pick % nodes.length].id);
      return;
    }
    case "textEdit": {
      const derivedBefore = json(derived(doc()));
      await textEdit(model, action.pick, action.text);
      expect(json(derived(doc()))).toBe(derivedBefore); // source edits never change derived blocks
      return;
    }
    case "titleEdit": {
      const derivedBefore = json(derived(doc()));
      await docStore().updateTitle(action.text);
      model.title = doc().title;
      model.textEdits++;
      expect(json(derived(doc()))).toBe(derivedBefore);
      return;
    }
    case "textDelete": {
      if (model.sources.length === 0) return;
      const target = model.sources[action.pick % model.sources.length];
      const derivedBefore = json(derived(doc()));
      await docStore().deleteContentBlock(target.id);
      model.sources = model.sources.filter((b) => b.id !== target.id);
      model.textEdits++;
      expect(json(derived(doc()))).toBe(derivedBefore);
      return;
    }
  }
}

beforeEach(() => {
  reset();
});

describe("T5.10 extractor Proposals never change source blocks or the title", () => {
  it("source blocks and the title change only by explicit Text edits, across any action sequence", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbAction, { minLength: 1, maxLength: 16 }), async (actions) => {
        const model = reset();
        for (const action of actions) {
          await perform(model, action);
          // After every step the source blocks and the title are exactly what the Text edits made them.
          const d = doc();
          expect(json(sources(d))).toBe(json(model.sources));
          expect(d.title).toBe(model.title);
        }
        applied += docStore().undoLog.length;
      }),
      { numRuns: 150, examples: [[SCRIPT]] },
    );
    // The fixed example always runs and reaches these branches, so these floors always hold.
    expect(applied).toBeGreaterThanOrEqual(1);
    expect(staleRefused).toBeGreaterThanOrEqual(1);
  });

  it("deterministic script covers apply, undo, discard, node edit/delete, source edit and stale refusal", async () => {
    const model = reset();
    const refusedBefore = staleRefused;
    for (const action of SCRIPT) {
      await perform(model, action);
      expect(json(sources(doc()))).toBe(json(model.sources));
      expect(doc().title).toBe(model.title);
    }
    expect(model.textEdits).toBe(2); // one from the stale step, one explicit edit
    expect(docStore().undoLog.length).toBeGreaterThanOrEqual(1);
    expect(staleRefused).toBe(refusedBefore + 1);
    expect(allProposals().some((p) => p.status === "discarded")).toBe(true);
  });

  it("with no Text action, source blocks and the title equal the start", async () => {
    const noText = arbAction.filter((a) => !["textEdit", "titleEdit", "textDelete", "staleApply"].includes(a.kind));
    await fc.assert(
      fc.asyncProperty(fc.array(noText, { minLength: 1, maxLength: 16 }), async (actions) => {
        const model = reset();
        for (const action of actions) await perform(model, action);
        expect(json(sources(doc()))).toBe(json(sources(original)));
        expect(doc().title).toBe(original.title);
        expect(model.textEdits).toBe(0);
      }),
      { numRuns: 150 },
    );
  });
});
