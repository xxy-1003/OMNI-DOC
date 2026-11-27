/**
 * Where is a block used? The index from original text to the blocks derived from it, built from
 * `origin`. Pure; used by the "used in" chips and the delete warning in the Text view.
 */
import { referencedBlockIds } from "../document/provenance";
import { ownerOf, type OwnerView } from "../document/ownership";
import type { ContentBlock, OmniDocument } from "../document/types";

/** Blocks whose provenance points at the source block. */
export function derivedBlocksOf(sourceId: string, doc: Pick<OmniDocument, "blocks">): ContentBlock[] {
  return doc.blocks.filter((b) => referencedBlockIds(b).includes(sourceId));
}

/** The source blocks a derived block points at, in document order. Missing ones are left out. */
export function sourcesOf(block: ContentBlock, doc: Pick<OmniDocument, "blocks">): ContentBlock[] {
  const ids = new Set(referencedBlockIds(block));
  return doc.blocks.filter((b) => ids.has(b.id));
}

export type UsageCounts = Partial<Record<Exclude<OwnerView, "text">, number>>;

/** For every source block that has derived blocks: how many there are in each view. */
export function usageBySource(doc: Pick<OmniDocument, "blocks">): Map<string, UsageCounts> {
  const out = new Map<string, UsageCounts>();
  for (const block of doc.blocks) {
    const owner = ownerOf(block.type);
    if (owner === "text") continue;
    for (const sourceId of referencedBlockIds(block)) {
      const counts = out.get(sourceId) ?? {};
      counts[owner] = (counts[owner] ?? 0) + 1;
      out.set(sourceId, counts);
    }
  }
  return out;
}

const VIEW_LABEL: Record<Exclude<OwnerView, "text">, string> = {
  grid: "Grid",
  mindmap: "Mind Map",
  flowchart: "Flowchart",
};

/** "Mind Map (3)", "Grid (1)" ... in a fixed order. */
export function usageLabels(counts: UsageCounts): string[] {
  return (["mindmap", "flowchart", "grid"] as const).flatMap((view) => (counts[view] ? [`${VIEW_LABEL[view]} (${counts[view]})`] : []));
}
