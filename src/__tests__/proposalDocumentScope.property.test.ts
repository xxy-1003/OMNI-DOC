// kiroween-demo-readiness, Requirement 4 (Proposals stay with their document), design Property 7.
// Tests the real filter used by LegacyProposalDock and ExtractProposalPanel.
// Property 8 (no Proposal of another document can be applied) is covered on the real
// ProposalCardView by proposalCard.test.ts: "a pending Proposal for another open document cannot
// be applied".
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { Proposal, ProposalStatus } from "../store/proposalStore";
import { reviewableForDocument } from "../store/proposalVisibility";

const docArb = fc.constantFrom("doc-a", "doc-b", "doc-c");
const statusArb = fc.constantFrom<ProposalStatus>("pending", "stale", "applied", "discarded", "failed");
const sourceArb = fc.constantFrom("extractor", "assistant", "update", "edit", "generate");
const viewArb = fc.constantFrom("grid", "mindmap", "flowchart");

const proposalArb = fc.record({ id: fc.uuid(), documentId: docArb, status: statusArb, source: sourceArb, targetView: viewArb }).map(
  (p) =>
    ({
      ...p,
      kind: "changes",
      baseDocument: { id: p.documentId, title: "t", schemaVersion: 1, createdAt: "", updatedAt: "", blocks: [], relationships: [], views: {} },
      freshness: { documentId: p.documentId, items: [] },
      reply: "",
      changeSet: { operations: [] },
      warnings: [],
      selectedBlockIds: [],
      createdAt: 0,
    }) as unknown as Proposal,
);

const storeArb = fc.uniqueArray(proposalArb, { maxLength: 14, selector: (p) => p.id }).map((list) => ({
  byId: Object.fromEntries(list.map((p) => [p.id, p])) as Record<string, Proposal>,
  order: list.map((p) => p.id),
}));

// The two panel predicates, as passed by the components.
const extractorFor = (view: string) => (p: Proposal) => p.source === "extractor" && p.targetView === view;
const legacy = (p: Proposal) => p.source !== "assistant" && p.source !== "extractor" && p.source !== "update";

describe("Proposal visibility by open document (design Property 7)", () => {
  it("a panel shows only pending or stale Proposals of the open document, in store order", () => {
    fc.assert(
      fc.property(storeArb, docArb, viewArb, (s, open, view) => {
        for (const include of [legacy, extractorFor(view)]) {
          const shown = reviewableForDocument(s.byId, s.order, open, include);
          for (const p of shown) {
            expect(p.documentId).toBe(open);
            expect(["pending", "stale"]).toContain(p.status);
          }
          const expected = s.order.filter((id) => {
            const p = s.byId[id];
            return p.documentId === open && (p.status === "pending" || p.status === "stale") && include(p);
          });
          expect(shown.map((p) => p.id)).toEqual(expected);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("switching to another document and back shows the same Proposals, and leaves the store unchanged", () => {
    fc.assert(
      fc.property(storeArb, docArb, docArb, viewArb, (s, a, b, view) => {
        const snapshot = JSON.stringify(s);
        const before = reviewableForDocument(s.byId, s.order, a, extractorFor(view)).map((p) => p.id);
        const inB = reviewableForDocument(s.byId, s.order, b, extractorFor(view));
        if (a !== b) for (const p of inB) expect(p.documentId).not.toBe(a);
        const after = reviewableForDocument(s.byId, s.order, a, extractorFor(view)).map((p) => p.id);
        expect(after).toEqual(before);
        expect(JSON.stringify(s)).toBe(snapshot);
      }),
      { numRuns: 300 },
    );
  });

  it("before the fix: the old Mind Map panel filter showed document A's Proposal in document B", () => {
    // Reproduced in the browser at 1280x720: A's extractor card appeared in B's Mind Map.
    const a = { id: "p1", documentId: "doc-a", status: "pending", source: "extractor", targetView: "mindmap" } as unknown as Proposal;
    const byId = { p1: a };
    const oldFilter = (p: Proposal) => p.source === "extractor" && p.targetView === "mindmap" && (p.status === "pending" || p.status === "stale");
    expect([a].filter(oldFilter)).toHaveLength(1); // shown while doc-b is open: the bug
    expect(reviewableForDocument(byId, ["p1"], "doc-b", extractorFor("mindmap"))).toHaveLength(0);
    expect(reviewableForDocument(byId, ["p1"], "doc-a", extractorFor("mindmap"))).toHaveLength(1);
  });
});
