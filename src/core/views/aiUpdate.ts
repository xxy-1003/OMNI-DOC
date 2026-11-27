/**
 * Client-side check of an AI `update` response (design §6.6; NR6.16). The server already refuses
 * anything else; this is the second layer, so a wrong response never becomes a Proposal.
 *
 * An update response may contain only `updateBlock` on a block the user chose, changing only
 * `content` and the origin bookkeeping, and the stored `generatedHash` must be the hash of the final
 * content. The hash takes effect only when the Proposal is applied: a failed, stale or discarded
 * Proposal never reaches the document.
 */
import type { ChangeSet } from "@shared/assistant/changeSet";
import type { OmniDocument } from "@shared/document";
import { hashValue } from "../document/hash";
import { contentHash } from "./linkStatus";
import { planUpdate } from "./sync";

export type UpdateResponseCheck = { ok: true } | { ok: false; reason: string };

export function checkUpdateResponse(
  changeSet: ChangeSet,
  updateBlockIds: readonly string[],
  baseDocument?: OmniDocument,
): UpdateResponseCheck {
  const allowed = new Set(updateBlockIds);
  // With the document the request was made on, the refs are the ones the server wrote from the
  // update plan (refreshed to the current source), never anything the model supplied.
  const plans = baseDocument ? new Map(planUpdate(updateBlockIds, baseDocument).map((p) => [p.blockId, p])) : undefined;
  for (const op of changeSet.operations) {
    if (op.op !== "updateBlock") return { ok: false, reason: `an update may only change blocks, not "${op.op}"` };
    if (!allowed.has(op.id)) return { ok: false, reason: `block ${op.id} is not one of the blocks you chose` };
    const extra = Object.keys(op.changes).filter((k) => k !== "content" && k !== "origin");
    if (extra.length > 0) return { ok: false, reason: `an update may change only the content (got ${extra.join(", ")})` };
    const { content, origin } = op.changes;
    if (content === undefined) return { ok: false, reason: `the update of ${op.id} has no new content` };
    if (origin?.generatedHash !== undefined && origin.generatedHash !== contentHash(content)) {
      return { ok: false, reason: `the update of ${op.id} records a baseline that does not match its content` };
    }
    const plan = plans?.get(op.id);
    if (plan?.ok && plan.kind === "ai") {
      if (!origin || hashValue(origin.refs) !== hashValue(plan.refs.map((r) => r.next))) {
        return { ok: false, reason: `the update of ${op.id} does not carry the refreshed source references` };
      }
    }
  }
  return { ok: true };
}
