import type { FreshnessSnapshot, OmniDocument } from "../core/document";
import { checkFreshness } from "../core/document";
import { useDocumentStore } from "./documentStore";
import { useProposalStore } from "./proposalStore";

/**
 * Immediate staleness (design 6.4, NR5.8 to NR5.13).
 *
 * One subscription to the document store. After each document change, the pending and stale
 * Proposals of that document are re-checked with `checkFreshness`, but only when something the
 * change touched (a changed or deleted block, the title, a changed or deleted Relationship) appears
 * in a Proposal's snapshot. Node drags, `nodePositions` and unrelated edits therefore cost one cheap
 * comparison and change nothing.
 *
 * Edits still held in the pending-edit registry are not in the document yet. They make a Proposal
 * stale when they reach the document (idle commit or flush), because that is when this subscription
 * sees them.
 *
 * Applied, discarded and failed Proposals are never touched.
 *
 * Loaded by chatStore (the owner of the proposal flow) so it is active at app start. It is not
 * imported from proposalStore: documentStore imports proposalStore, so that would be a cycle.
 */

type Doc = OmniDocument;

/** Ids touched between two versions of the same document. Reference comparison only. */
function changedSince(prev: Doc, next: Doc) {
  const blocks = new Set<string>();
  const rels = new Set<string>();
  if (prev.blocks !== next.blocks) {
    const before = new Map(prev.blocks.map((b) => [b.id, b]));
    for (const b of next.blocks) {
      if (before.get(b.id) !== b) blocks.add(b.id);
      before.delete(b.id);
    }
    for (const id of before.keys()) blocks.add(id); // deleted
  }
  if (prev.relationships !== next.relationships) {
    const before = new Map(prev.relationships.map((r) => [r.id, r]));
    for (const r of next.relationships) {
      if (before.get(r.id) !== r) rels.add(r.id);
      before.delete(r.id);
    }
    for (const id of before.keys()) rels.add(id);
  }
  return { blocks, rels, title: prev.title !== next.title };
}

function touches(
  snapshot: FreshnessSnapshot,
  changed: { blocks: Set<string>; rels: Set<string>; title: boolean },
): boolean {
  return snapshot.items.some((item) => {
    if (item.kind === "title") return changed.title;
    if (item.kind === "relationship") return changed.rels.has(item.relationshipId);
    return changed.blocks.has(item.blockId);
  });
}

export function recheckProposals(doc: Doc, prev: Doc | undefined): void {
  const store = useProposalStore.getState();
  const sameDocument = prev !== undefined && prev.id === doc.id;
  const changed = sameDocument ? changedSince(prev, doc) : undefined;
  if (changed && !changed.title && changed.blocks.size === 0 && changed.rels.size === 0) return;

  for (const id of store.order) {
    const p = store.proposals[id];
    if (!p || (p.status !== "pending" && p.status !== "stale")) continue;
    if (p.freshness.documentId !== doc.id) continue;
    // A different document was just opened: check everything of it once.
    if (changed && !touches(p.freshness, changed)) continue;

    const result = checkFreshness(p.freshness, doc);
    if (result.state === "fresh") {
      if (p.status === "stale") store.markFresh(id);
    } else if (p.status !== "stale" || JSON.stringify(p.staleReasons) !== JSON.stringify(result.reasons)) {
      store.markStale(id, result.reasons);
    }
  }
}

// Subscribe once. A module reload drops the old subscription first.
const KEY = "__omniProposalFreshnessUnsubscribe__";
const holder = globalThis as unknown as Record<string, (() => void) | undefined>;
holder[KEY]?.();
holder[KEY] = useDocumentStore.subscribe((state, prev) => {
  if (state.document === prev.document) return;
  recheckProposals(state.document, prev.document);
});
