// Which Proposals a review panel shows (kiroween-demo-readiness R4, design Property 7).
//
// A Proposal belongs to the document it was made for. A panel shows only the pending or stale
// Proposals of the document that is open now, so switching to another document hides them, and
// switching back shows them again (they stay in the store). Applying is guarded separately by
// ProposalCardView, which refuses a Proposal of another document.
import type { Proposal } from "./proposalStore";

/**
 * May this Proposal be shown and acted on while `openDocumentId` is open? A Proposal that creates a
 * new document is not bound to the open one, so it is usable from anywhere (kiroween R20.8). Every
 * other Proposal belongs to its own document only (R19, R20).
 */
export function belongsToOpenDocument(p: Pick<Proposal, "kind" | "documentId">, openDocumentId: string): boolean {
  return p.kind === "new-document" || p.documentId === openDocumentId;
}

export function reviewableForDocument(
  byId: Readonly<Record<string, Proposal | undefined>>,
  order: readonly string[],
  documentId: string,
  include: (p: Proposal) => boolean
): Proposal[] {
  const out: Proposal[] = [];
  for (const id of order) {
    const p = byId[id];
    if (p && belongsToOpenDocument(p, documentId) && (p.status === "pending" || p.status === "stale") && include(p)) out.push(p);
  }
  return out;
}
