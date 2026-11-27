/**
 * Feature: multi-view-ai-sync-formatting, T6.9, Property 6
 * P6. Derived-view actions never touch the source: for any sequence of extract, apply, node edit,
 * node delete, explicit update and undo with no Text-view action, every source block and the title are
 * identical to the start.
 * **Validates: Requirements NR4.1, NR4.2, NR4.3, NR14.6**
 * No server, no Gemini.
 */
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document/types";
import { isSourceBlock } from "@shared/assistant";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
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

import { useDocumentStore } from "../store/documentStore";
import { runExtraction, type ExtractView } from "../store/extractActions";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { proposeBlockUpdate, proposeUpdateAllUnedited } from "../store/updateActions";
import { decisionDocArb, generatedDocArb } from "./helpers/extractionDocs";

const store = () => useDocumentStore.getState();
const VIEWS: ExtractView[] = ["mindmap", "flowchart", "grid"];

const sourcesOf = (doc: OmniDocument) => JSON.stringify(doc.blocks.filter(isSourceBlock));
const derivedOf = (doc: OmniDocument) => doc.blocks.filter((b) => !isSourceBlock(b));

type Step =
  | { kind: "extract"; view: ExtractView }
  | { kind: "apply"; confirmed: boolean }
  | { kind: "nodeEdit"; pick: number; text: string }
  | { kind: "nodeDelete"; pick: number }
  | { kind: "update"; pick: number; all: boolean; view: ExtractView }
  | { kind: "undo" };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("extract" as const), view: fc.constantFrom(...VIEWS) }),
  fc.record({ kind: fc.constant("extract" as const), view: fc.constantFrom(...VIEWS) }),
  fc.record({ kind: fc.constant("apply" as const), confirmed: fc.boolean() }),
  fc.record({ kind: fc.constant("apply" as const), confirmed: fc.boolean() }),
  fc.record({ kind: fc.constant("nodeEdit" as const), pick: fc.nat(40), text: fc.constantFrom("Mine", "My own label", "x") }),
  fc.record({ kind: fc.constant("nodeDelete" as const), pick: fc.nat(40) }),
  fc.record({ kind: fc.constant("update" as const), pick: fc.nat(40), all: fc.boolean(), view: fc.constantFrom(...VIEWS) }),
  fc.constant({ kind: "undo" as const }),
);

const edited = new Set<string>();
const performed = { extract: 0, apply: 0, edit: 0, delete: 0, update: 0, undo: 0 };

async function perform(step: Step): Promise<void> {
  const proposals = useProposalStore.getState();
  switch (step.kind) {
    case "extract":
      runExtraction(step.view);
      performed.extract++;
      return;
    case "apply": {
      const pending = proposals.pending();
      if (pending.length === 0) return;
      await applyProposal(pending[pending.length - 1].id, { confirmed: step.confirmed });
      performed.apply++;
      return;
    }
    case "nodeEdit": {
      const nodes = derivedOf(store().document).filter((b) => typeof b.content === "string");
      if (nodes.length === 0) return;
      const id = nodes[step.pick % nodes.length].id;
      edited.add(id);
      await store().updateContentBlock(id, { content: step.text });
      performed.edit++;
      return;
    }
    case "nodeDelete": {
      const nodes = derivedOf(store().document);
      if (nodes.length === 0) return;
      await store().deleteContentBlock(nodes[step.pick % nodes.length].id);
      performed.delete++;
      return;
    }
    case "update": {
      // Single updates prefer blocks edited by hand: with the source untouched, those are the ones that change.
      const all = derivedOf(store().document);
      if (edited.size === 0) {
        const editable = all.filter((b) => typeof b.content === "string");
        if (editable.length > 0) {
          const id = editable[step.pick % editable.length].id;
          edited.add(id);
          await store().updateContentBlock(id, { content: "Mine" });
          performed.edit++;
        }
      }
      const hand = derivedOf(store().document).filter((b) => edited.has(b.id));
      const nodes = hand.length > 0 ? hand : all;
      const r = step.all
        ? proposeUpdateAllUnedited(step.view)
        : nodes.length > 0
          ? proposeBlockUpdate([nodes[step.pick % nodes.length].id])
          : undefined;
      if (!r || !r.ok) return;
      await applyProposal(r.proposal.id, { confirmed: true });
      performed.update++;
      return;
    }
    case "undo":
      await store().undoAssistantChange();
      performed.undo++;
      return;
  }
}

describe("Feature: multi-view-ai-sync-formatting, Property 6", () => {
  it("source blocks and the title are identical to the start after any derived-view action sequence", async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(generatedDocArb, decisionDocArb), fc.array(stepArb, { minLength: 1, maxLength: 12 }), async (base, steps) => {
        const doc: OmniDocument = { ...base, id: "doc-p6" };
        useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
        useProposalStore.getState().clear();
        mockSave.mockReset();
        mockSave.mockImplementation(async (d) => d);
        edited.clear();
        const sources = sourcesOf(doc);
        const title = doc.title;

        for (const step of steps) {
          await perform(step);
          expect(sourcesOf(store().document)).toBe(sources);
          expect(store().document.title).toBe(title);
        }
        for (const [saved] of mockSave.mock.calls) {
          expect(sourcesOf(saved)).toBe(sources);
          expect(saved.title).toBe(title);
        }
      }),
      { numRuns: 120 },
    );
    expect(performed.extract).toBeGreaterThan(20);
    expect(performed.apply).toBeGreaterThan(10);
    expect(performed.edit + performed.delete).toBeGreaterThan(5);
    expect(performed.update).toBeGreaterThan(0);
    expect(performed.undo).toBeGreaterThan(5);
  }, 120_000);
});
