import type { ChangeSet } from "@shared/assistant/changeSet";

/** What an extractor returns (design §7). Pure data: nothing is written until a Proposal is applied. */
export type ExtractionResult = {
  view: 'mindmap' | 'flowchart' | 'grid';
  changeSet: ChangeSet;
  stats: { sourcesUsed: number; blocksAdded: number; relationshipsAdded: number; dropped: number };
  warnings: string[];
  empty?: { reason: string };
};
