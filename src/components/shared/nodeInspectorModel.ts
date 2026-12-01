/**
 * What the NodeInspector shows and does for one derived block (design §8.2, §10.3).
 *
 * `inspectorModel` is pure: it reads the document and returns status, excerpts and which actions
 * apply. The `run*` functions are the explicit user actions. Each one is called from a button and
 * never from an effect: nothing here refreshes a block by itself.
 */
import type { ContentBlock, OmniDocument } from "../../core/document/types";
import { hasUnknownBaseline, isContentEdited, linkStatus, linkStatusLabel, sourceText, type LinkStatus } from "../../core/views/linkStatus";
import { refChoices, type RefChoiceState, type SourceCandidate } from "../../core/views/originActions";
import { pushPlan, type PushPlan } from "../../core/views/push";
import type { SyncContext, UpdateRefusal } from "../../core/views/sync";
import { useDocumentStore } from "../../store/documentStore";
import { updateBlocksFromText, updateTableRowFromText } from "../../store/aiUpdateActions";
import { openSource as requestOpenSource, firstSourceOf } from "../../store/navigationStore";
import { proposeBlockUpdate } from "../../store/updateActions";
import { isAiRowLinked } from "../../core/views/aiRowLinks";
import type { PushPlanOk } from "../../core/views/push";

type Doc = Pick<OmniDocument, "title" | "blocks">;

export interface RefExcerpt {
  refIndex: number;
  kind: "title" | "block" | "item" | "span";
  /** The source text, shortened. */
  text: string;
}

export interface RefChoice {
  refIndex: number;
  state: Exclude<RefChoiceState, "ok" | "changed">;
  candidates: SourceCandidate[];
}

export interface InspectorModel {
  blockId: string;
  status: LinkStatus;
  statusLabel: string;
  method: "rule" | "ai" | "ai-new" | undefined;
  detached: boolean;
  edited: boolean;
  baselineUnknown: boolean;
  excerpts: RefExcerpt[];
  canOpenSource: boolean;
  canUpdateFromText: boolean;
  canKeepMine: boolean;
  canDetach: boolean;
  choices: RefChoice[];
  push: PushPlan | null;
}

const EXCERPT_MAX = 120;
const shorten = (s: string): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > EXCERPT_MAX ? `${t.slice(0, EXCERPT_MAX - 1)}…` : t;
};

/** Null for a block that was not made from a source (no origin): there is nothing to inspect. */
export function inspectorModel(block: ContentBlock, doc: Pick<OmniDocument, "title" | "blocks">): InspectorModel | null {
  const origin = block.origin;
  if (!origin) return null;
  const status = linkStatus(block, doc);
  const live = !origin.detached && origin.method !== "ai-new";

  const excerpts: RefExcerpt[] = origin.refs.map((ref, refIndex) => {
    if (ref.kind === "title") return { refIndex, kind: ref.kind, text: shorten(doc.title) };
    const source = doc.blocks.find((b) => b.id === ref.blockId);
    if (ref.kind === "block" && source) return { refIndex, kind: ref.kind, text: shorten(sourceText(source)) };
    return { refIndex, kind: ref.kind, text: shorten(ref.text) };
  });

  const choices: RefChoice[] = [];
  if (live) {
    origin.refs.forEach((_, refIndex) => {
      const c = refChoices(block, refIndex, doc);
      if (c.state === "unresolved" || c.state === "missing") choices.push({ refIndex, state: c.state, candidates: c.candidates });
    });
  }

  return {
    blockId: block.id,
    status,
    statusLabel: linkStatusLabel(status),
    method: origin.method,
    detached: !!origin.detached,
    edited: isContentEdited(block),
    baselineUnknown: hasUnknownBaseline(block),
    excerpts,
    canOpenSource: firstSourceOf(block, doc.blocks) !== null,
    canUpdateFromText: live,
    canKeepMine: !origin.detached && origin.refs.length > 0,
    canDetach: !origin.detached,
    choices,
    push: live ? pushPlan(block.id, doc as Doc) : null,
  };
}

// ---------------------------------------------------------------------------
// Explicit actions
// ---------------------------------------------------------------------------

export const UPDATE_REFUSAL_MESSAGES: Record<UpdateRefusal | "ai-method", string> = {
  "not-found": "This block no longer exists.",
  "not-derived": "This block was not made from the text.",
  detached: "This block is detached from the text.",
  "ai-new": "The AI wrote this block without a source, so there is nothing to update from.",
  "not-visible": "This block is not shown in this view.",
  "pending-draft": "Finish or cancel the open edit first.",
  unresolved: "The source cannot be found with confidence. Choose the source first.",
  missing: "The source is gone. Choose a new source first.",
  edited: "This block was edited, so it is left as it is.",
  "baseline-unknown":
    "There is no record of what this block was made from, so Update all skips it. Use Update from text on this block and confirm the overwrite, or use Keep mine or Detach.",
  "low-confidence": "The source was matched by similarity only, so it is not updated automatically.",
  "mapping-broken": "The block no longer has the shape it was made with.",
  "invalid-label": "The new text does not fit this kind of block.",
  "no-change": "The block already matches the text.",
  "needs-ai": "This row needs the assistant to follow the change.",
  "ai-method": "This block is updated by the assistant.",
};

export type UpdateFromTextResult =
  | { kind: "proposal"; proposalId: string; skipped: Array<{ blockId: string; reason: string }> }
  | { kind: "requested"; skipped: Array<{ blockId: string; reason: string }> }
  | { kind: "refused"; message: string };

/**
 * "Update from text". Rule blocks get an update Proposal from `proposeBlockUpdate`, AI blocks an
 * assistant request from `updateBlocksFromText`. Both end in a Proposal the user reviews: this
 * changes no document. `ctx.rowKey` limits a derived table to one row.
 */
export async function runUpdateFromText(block: ContentBlock, ctx: SyncContext = {}): Promise<UpdateFromTextResult> {
  const method = block.origin?.method;
  // One row of an AI table with validated row links (kiroween R21): a local update of that row when
  // the source change can be carried into it, otherwise the assistant is asked for that row only.
  if (method === "ai" && ctx.rowKey !== undefined && isAiRowLinked(block)) {
    const local = proposeBlockUpdate([block.id], ctx);
    if (local.ok) return { kind: "proposal", proposalId: local.proposal.id, skipped: local.skipped };
    const why = local.skipped[0]?.reason;
    if (why !== "needs-ai") return { kind: "refused", message: why ? UPDATE_REFUSAL_MESSAGES[why] : "Nothing to update." };
    const outcome = await updateTableRowFromText(block.id, ctx.rowKey);
    if (outcome.sent) return { kind: "requested", skipped: outcome.skipped };
    const first = outcome.skipped[0]?.reason;
    return { kind: "refused", message: UPDATE_REFUSAL_MESSAGES[first as UpdateRefusal] ?? "Nothing was sent to the assistant." };
  }
  if (method === "ai") {
    const outcome = await updateBlocksFromText([block.id]);
    if (outcome.sent) return { kind: "requested", skipped: outcome.skipped };
    const first = outcome.skipped[0]?.reason;
    return { kind: "refused", message: UPDATE_REFUSAL_MESSAGES[first as UpdateRefusal] ?? "Nothing was sent to the assistant." };
  }
  const result = proposeBlockUpdate([block.id], ctx);
  if (result.ok) return { kind: "proposal", proposalId: result.proposal.id, skipped: result.skipped };
  const reason = result.skipped[0]?.reason;
  return { kind: "refused", message: reason ? UPDATE_REFUSAL_MESSAGES[reason] : "Nothing to update." };
}

export type ActionResult = { ok: true } | { ok: false; error: string };

export const runKeepMine = (blockId: string): Promise<ActionResult> => useDocumentStore.getState().keepMine(blockId);
export const runDetach = (blockId: string): Promise<ActionResult> => useDocumentStore.getState().detach(blockId);
export const runChooseSource = (blockId: string, refIndex: number, candidate: SourceCandidate): Promise<ActionResult> =>
  useDocumentStore.getState().chooseSource(blockId, refIndex, candidate);

/** "Open source": selects the source in Text. False when the source cannot be shown. */
export const runOpenSource = (block: ContentBlock): boolean =>
  requestOpenSource(block, useDocumentStore.getState().document.blocks);

/** Confirmed push. `shown` must be the plan the dialog displayed. */
export const runPush = (blockId: string, shown: PushPlanOk) =>
  useDocumentStore.getState().pushToSource(blockId, true, { shown });
