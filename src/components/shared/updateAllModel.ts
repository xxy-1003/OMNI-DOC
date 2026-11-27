import type { OmniDocument, OwnerView } from "../../core/document";
import { previewText } from "../../core/document";
import { planUpdateAllUnedited, type SyncContext, type UpdateRefusal } from "../../core/views/sync";

/** Reasons "Update all unedited" can show for a skipped block. "no-change" blocks are already in step and are not listed. */
export const SKIP_REASON_LABELS: Partial<Record<UpdateRefusal | "ai-method", string>> = {
  edited: "You edited it",
  "baseline-unknown": "Cannot tell whether you edited it",
  "ai-new": "Written by the AI without a source",
  detached: "Detached from its source",
  unresolved: "Source not found with confidence",
  missing: "Source is gone",
  "pending-draft": "Unsaved edit open",
  "low-confidence": "Matched only by similarity",
  "mapping-broken": "No longer has the expected shape",
  "invalid-label": "The new text does not fit the limits",
};

export interface SkippedBlock {
  blockId: string;
  reason: UpdateRefusal;
  label: string;
  preview: string;
}

export interface UpdateAllSummary {
  ruleBlockIds: string[];
  aiBlockIds: string[];
  skipped: SkippedBlock[];
}

/** What "Update all unedited" would do in `view`. Pure: reads the document, changes nothing, sends nothing. */
export function summarizeUpdateAll(doc: Pick<OmniDocument, "title" | "blocks">, view: OwnerView, ctx: SyncContext = {}): UpdateAllSummary {
  const { plans, skipped } = planUpdateAllUnedited(doc, view, ctx);
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  return {
    ruleBlockIds: plans.filter((p) => p.kind === "rule").map((p) => p.blockId),
    aiBlockIds: plans.filter((p) => p.kind === "ai").map((p) => p.blockId),
    skipped: skipped
      .filter((s) => SKIP_REASON_LABELS[s.reason] !== undefined)
      .map((s) => {
        const b = byId.get(s.blockId);
        return { blockId: s.blockId, reason: s.reason, label: SKIP_REASON_LABELS[s.reason] as string, preview: b ? previewText(b.content) : "" };
      }),
  };
}
