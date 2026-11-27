/**
 * T6.20, Property P7: for any derived block eligible for update, applying its update Proposal and
 * then undoing yields the document as it was, and the statuses computed afterwards equal the
 * statuses computed before. (The save time `updatedAt` is set by every save and is not content.)
 * **Validates: Requirements NR4.10**
 * No server, no Gemini.
 */
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/api")>()),
  saveDocument,
}));

import { planUpdate } from "../core/views/sync";
import { useDocumentStore } from "../store/documentStore";
import "../store/proposalFreshness";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { proposeBlockUpdate } from "../store/updateActions";
import {
  changeSourceItem,
  editRowCell,
  listItem,
  makeDerivedDoc,
  mapBlock,
  nodesOf,
  rowKeysOf,
  statusesOf,
  termEntry,
  withoutStamp,
} from "./helpers/updateFixtures";

const SUFFIXES = ["", " alpha", " beta gamma"] as const;

interface Scenario {
  items: number;
  terms: number;
  listSuffix: number[]; // index into SUFFIXES, per list item
  termSuffix: number[]; // per glossary term
  editedNodes: boolean[];
  editedCell: number | null; // a row of the table the user edited
  pick: number; // which eligible target
}

const scenario: fc.Arbitrary<Scenario> = fc.record({
  items: fc.integer({ min: 1, max: 3 }),
  terms: fc.integer({ min: 2, max: 4 }), // the Grid extractor makes a table from two or more entries
  listSuffix: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 4, maxLength: 4 }),
  termSuffix: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 4, maxLength: 4 }),
  editedNodes: fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
  editedCell: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
  pick: fc.nat(100),
});

function build(s: Scenario): OmniDocument {
  let d = makeDerivedDoc(s.items, s.terms);
  for (let i = 0; i < s.items; i++) if (s.listSuffix[i] > 0) d = changeSourceItem(d, "L1", i, listItem(i, SUFFIXES[s.listSuffix[i]]));
  for (let i = 0; i < s.terms; i++) if (s.termSuffix[i] > 0) d = changeSourceItem(d, "G1", i, termEntry(i, SUFFIXES[s.termSuffix[i]]));
  nodesOf(d).forEach((n, i) => {
    if (s.editedNodes[i % s.editedNodes.length]) d = mapBlock(d, n.id, (b) => ({ ...b, content: `Mine ${i}` }));
  });
  if (s.editedCell !== null && s.editedCell < s.terms) d = editRowCell(d, s.editedCell, 1, "my own words");
  return d;
}

/** Every update an explicit action could start: one per block, and one per row of the table. */
function eligibleTargets(d: OmniDocument): Array<{ blockId: string; rowKey?: string }> {
  const out: Array<{ blockId: string; rowKey?: string }> = [];
  for (const b of d.blocks) {
    if (!b.origin) continue;
    if (b.type === "table") {
      for (const rowKey of rowKeysOf(d)) if (planUpdate([b.id], d, { rowKey })[0].ok) out.push({ blockId: b.id, rowKey });
    } else if (planUpdate([b.id], d)[0].ok) out.push({ blockId: b.id });
  }
  return out;
}

beforeEach(() => {
  useProposalStore.getState().clear();
  saveDocument.mockClear();
});

describe("P7: update then undo", () => {
  it("restores the document and the computed statuses for any eligible derived block", async () => {
    // Feature: multi-view-ai-sync-formatting, Property 7: update then undo is the identity
    let eligibleRuns = 0;
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        const before = build(s);
        const targets = eligibleTargets(before);
        fc.pre(targets.length > 0);
        eligibleRuns++;
        const target = targets[s.pick % targets.length];

        useProposalStore.getState().clear();
        useDocumentStore.setState({ document: before, documents: [before], isLoading: false, isSaving: false, error: null, undoLog: [] });
        const statusesBefore = statusesOf(before);

        const r = proposeBlockUpdate([target.blockId], target.rowKey !== undefined ? { rowKey: target.rowKey } : {});
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const outcome = await applyProposal(r.proposal.id, { confirmed: true });
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
        expect(useDocumentStore.getState().undoLog).toHaveLength(1);

        const undo = await useDocumentStore.getState().undoAssistantChange();
        expect(undo, JSON.stringify(undo)).toMatchObject({ ok: true });
        const after = useDocumentStore.getState().document;
        expect(withoutStamp(after)).toEqual(withoutStamp(before));
        expect(statusesOf(after)).toEqual(statusesBefore);
      }),
      { numRuns: 60 },
    );
    expect(eligibleRuns).toBeGreaterThan(0);
  });
});
