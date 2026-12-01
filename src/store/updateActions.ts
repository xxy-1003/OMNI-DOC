import type { ChangeSet } from "@shared/assistant/changeSet";
import type { FreshnessItem, FreshnessSnapshot, OmniDocument } from "../core/document";
import { captureFreshness, previewText } from "../core/document";
import type { OwnerView } from "../core/document/ownership";
import type { ContentBlock } from "../core/document/types";
import { hasUnknownBaseline, isContentEdited } from "../core/views/linkStatus";
import { planUpdate, planUpdateAllUnedited, type OkPlan, type RuleUpdatePlan, type SyncContext, type UpdateRefusal } from "../core/views/sync";
import { useDocumentStore } from "./documentStore";
import { useProposalStore, type Proposal, type ProposalState, type UpdateBlockInfo } from "./proposalStore";

/**
 * Update Proposals (design 8.3, 3.3; NR4.4, NR5.4): turns a `planUpdate` / `planUpdateAllUnedited`
 * result into a Proposal of source "update". Nothing here writes to a document. The Proposal is
 * applied only by `applyProposal`, which goes through `applyAssistantChangeSet` (freshness check,
 * source protection, `expected` check, save, undo record).
 *
 * The Change_Set holds one `updateBlock` per rule plan, changing `content` and `origin`. The new
 * `origin` carries the refs' `text` and `aligned` and `generatedHash` (the hash of the new content).
 * It is stored by the same atomic apply as the content, so `generatedHash` moves only when the
 * update was applied. A failed, stale or discarded Proposal leaves the block as it was.
 *
 * AI-method plans (`kind: "ai"`) are not handled here: they need an AI request (T6.13).
 */
type DocumentStoreLike = { getState: () => ReturnType<typeof useDocumentStore.getState> };
type ProposalStoreLike = { getState: () => ProposalState };

export interface UpdateDeps {
  documentStore: DocumentStoreLike;
  proposalStore: ProposalStoreLike;
}

const defaultDeps = (): UpdateDeps => ({ documentStore: useDocumentStore, proposalStore: useProposalStore });

export type ProposeUpdateResult =
  | { ok: true; proposal: Proposal; skipped: Array<{ blockId: string; reason: UpdateRefusal | "ai-method" }> }
  | { ok: false; reason: "nothing-to-update"; skipped: Array<{ blockId: string; reason: UpdateRefusal | "ai-method" }> };

const snapshotOf = (b: ContentBlock) => ({
  type: b.type,
  content: b.content,
  ...(b.level !== undefined ? { level: b.level } : {}),
  ...(b.ordered !== undefined ? { ordered: b.ordered } : {}),
  ...(b.origin !== undefined ? { origin: b.origin } : {}),
});

function blockInfo(plan: RuleUpdatePlan, block: ContentBlock): UpdateBlockInfo {
  let before: string;
  let after: string;
  if (plan.rows) {
    const changed = plan.rows.filter((r) => r.action === "update");
    before = changed.map((r) => r.before.join(" | ")).join("\n");
    after = changed.map((r) => r.after.join(" | ")).join("\n");
  } else {
    before = previewText(plan.before.content);
    after = previewText(plan.after.content);
  }
  // A table with an edited row that the plan leaves alone still reads as edited to the apply guard
  // (NR5.3), which then asks for the confirmation. Say so up front, or Apply would be refused with
  // no way to confirm.
  // A row-scoped plan (one row of an AI table with row links) changes only that row, and the apply
  // guard judges it by row too, so an edit in another row does not ask for the confirmation (R21).
  const needsConfirmation = plan.needsConfirmation || (plan.rows !== undefined && !plan.rowScoped && isContentEdited(block));
  return { blockId: block.id, blockType: block.type, before, after, needsConfirmation };
}

/**
 * The T3.12 snapshot of an update: each derived block (content hash) and its `ref` items, the
 * sources' block and title hashes, and the sources as they are now (the new refs). `captureFreshness`
 * alone would also require the refs' OLD item text to still occur, which is exactly what an update
 * of a changed source replaces, so those item and span entries are swapped for the new ones.
 */
function updateFreshness(doc: OmniDocument, changeSet: ChangeSet, plans: RuleUpdatePlan[]): FreshnessSnapshot {
  const captured = captureFreshness(doc, changeSet);
  const items: FreshnessItem[] = captured.items.filter((i) => i.kind !== "item" && i.kind !== "span");
  const seen = new Set(items.map((i) => JSON.stringify(i)));
  for (const plan of plans) {
    for (const r of plan.refs) {
      const ref = r.next;
      if (ref.kind !== "item" && ref.kind !== "span") continue;
      const item: FreshnessItem = { kind: ref.kind, blockId: ref.blockId, text: ref.text };
      if (ref.occurrence) item.occurrence = ref.occurrence;
      const key = JSON.stringify(item);
      if (!seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }
  }
  return { documentId: captured.documentId, items };
}

function proposalFromPlans(
  plans: OkPlan[],
  skipped: ProposeUpdateResult["skipped"],
  doc: OmniDocument,
  meta: { title: string; scope: "block" | "all"; blockIds: string[]; view?: OwnerView; rowKey?: string },
  deps: UpdateDeps,
): ProposeUpdateResult {
  const rule = plans.filter((p): p is RuleUpdatePlan => p.kind === "rule");
  for (const p of plans) if (p.kind === "ai") skipped.push({ blockId: p.blockId, reason: "ai-method" });
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  // A rule block without generatedHash (baseline unknown) can be updated only by an explicit
  // single-block update, which asks for the second confirmation (the plan sets needsConfirmation and
  // the schema accepts such an `expected.origin` for updateBlock). Bulk updates skip it.
  const usable = rule.filter((p) => {
    const b = blocks.get(p.blockId);
    if (!b) return false;
    if (hasUnknownBaseline(b) && meta.scope !== "block") {
      skipped.push({ blockId: p.blockId, reason: "baseline-unknown" });
      return false;
    }
    return true;
  });
  if (usable.length === 0) return { ok: false, reason: "nothing-to-update", skipped };

  const changeSet: ChangeSet = {
    operations: usable.map((p) => ({
      op: "updateBlock" as const,
      id: p.blockId,
      expected: snapshotOf(blocks.get(p.blockId)!),
      changes: { content: p.changes.content, origin: p.changes.origin },
    })),
  };
  const freshness = updateFreshness(doc, changeSet, usable);
  const infos = usable.map((p) => blockInfo(p, blocks.get(p.blockId)!));
  const n = infos.length;
  const proposal = deps.proposalStore.getState().add({
    kind: "changes",
    source: "update",
    intent: "update",
    documentId: doc.id,
    baseDocument: doc,
    reply: meta.title,
    changeSet,
    freshness,
    update: {
      title: meta.title,
      scope: meta.scope,
      blockIds: meta.blockIds,
      ...(meta.view ? { view: meta.view } : {}),
      ...(meta.rowKey !== undefined ? { rowKey: meta.rowKey } : {}),
      blocks: infos,
      requiresConfirmation: infos.some((i) => i.needsConfirmation),
    },
    warnings: [],
    sentMessage: `${meta.title} (${n} block${n === 1 ? "" : "s"})`,
  });
  return { ok: true, proposal, skipped };
}

/** "Update from text": a Proposal for the listed blocks. Refused blocks are reported in `skipped`. */
export function proposeBlockUpdate(
  blockIds: readonly string[],
  ctx: SyncContext = {},
  deps: UpdateDeps = defaultDeps(),
): ProposeUpdateResult {
  const doc = deps.documentStore.getState().document;
  const results = planUpdate(blockIds, doc, ctx);
  const plans = results.filter((r): r is OkPlan => r.ok);
  const skipped: ProposeUpdateResult["skipped"] = results.flatMap((r) => (r.ok ? [] : [{ blockId: r.blockId, reason: r.reason }]));
  return proposalFromPlans(
    plans,
    skipped,
    doc,
    { title: ctx.rowKey !== undefined ? "Update row from text" : "Update from text", scope: "block", blockIds: [...blockIds], view: ctx.view, rowKey: ctx.rowKey },
    deps,
  );
}

/** "Update all unedited" in `view`. */
export function proposeUpdateAllUnedited(
  view: OwnerView,
  ctx: SyncContext = {},
  deps: UpdateDeps = defaultDeps(),
): ProposeUpdateResult {
  const doc = deps.documentStore.getState().document;
  const { plans, skipped } = planUpdateAllUnedited(doc, view, ctx);
  return proposalFromPlans(plans, [...skipped], doc, { title: "Update all unedited", scope: "all", blockIds: plans.map((p) => p.blockId), view }, deps);
}

/**
 * Builds a new update Proposal from the document as it is now. `add` supersedes the stale one.
 * Returns undefined when the Proposal is not an update.
 */
export function regenerateUpdate(
  proposalId: string,
  ctx: SyncContext = {},
  deps: UpdateDeps = defaultDeps(),
): ProposeUpdateResult | undefined {
  const old = deps.proposalStore.getState().get(proposalId);
  if (!old || old.source !== "update" || !old.update) return undefined;
  // Never rebuilt against another open document (kiroween R19.4).
  if (deps.documentStore.getState().document.id !== old.documentId) return undefined;
  const view = old.update.view as OwnerView | undefined;
  const withView = { ...ctx, ...(view ? { view } : {}), ...(old.update.rowKey !== undefined ? { rowKey: old.update.rowKey } : {}) };
  const result =
    old.update.scope === "all" && view
      ? proposeUpdateAllUnedited(view, ctx, deps)
      : proposeBlockUpdate(old.update.blockIds, withView, deps);
  return result;
}
