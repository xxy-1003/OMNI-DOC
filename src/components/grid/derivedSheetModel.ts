/**
 * What a derived sheet shows and does (T7.6, design §10.1, §8.2, NR9.6).
 *
 * `derivedSheetModel` is pure: it reads the document and returns the source, the link status (with
 * `linkStatusLabel`), which banner actions apply and one indicator per row. It writes nothing and
 * refreshes nothing. `runSheetAction` is the explicit user action. It is called from a button and
 * never from an effect, and it goes through the same functions the NodeInspector uses:
 * `runUpdateFromText` (proposeBlockUpdate / updateBlocksFromText), `runOpenSource` (navigationStore)
 * and `runDetach` (the store's `detach`, built on `detachOrigin`).
 */
import type { ContentBlock, OmniDocument } from "../../core/document/types";
import { derivedTableInfo } from "../../core/views/derivedRows";
import { linkStatusLabel, type LinkStatus } from "../../core/views/linkStatus";
import { inspectorModel, runDetach, runOpenSource, runUpdateFromText } from "../shared/nodeInspectorModel";

export interface RowIndicator {
  /** The row key, or null when the row has no link (a row added by the user, or a broken mapping). */
  key: string | null;
  status: LinkStatus | null;
  /** Plain-word label of the status (`linkStatusLabel`), or null when the row has no status. */
  label: string | null;
  edited: boolean;
  /** Offer "Update row". False when the mapping is broken or the row has not changed in the source. */
  canUpdate: boolean;
}

export interface DerivedSheetModel {
  blockId: string;
  status: LinkStatus;
  statusLabel: string;
  method: "rule" | "ai" | "ai-new" | undefined;
  detached: boolean;
  /** Shortened source text, one entry per source. Empty when there is none. */
  sources: string[];
  mappingBroken: boolean;
  canUpdateFromText: boolean;
  canOpenSource: boolean;
  canDetach: boolean;
  /** One entry per row, empty when the table has no row mapping. */
  rows: RowIndicator[];
}

const CHANGED: ReadonlySet<LinkStatus> = new Set<LinkStatus>(["source-changed", "edited-and-source-changed"]);

/** Null for a table that was not made from a source (no origin): it needs no banner. */
export function derivedSheetModel(block: ContentBlock, doc: Pick<OmniDocument, "title" | "blocks">): DerivedSheetModel | null {
  if (block.type !== "table") return null;
  const inspector = inspectorModel(block, doc);
  if (!inspector) return null;
  const info = derivedTableInfo(block, doc);
  const mappingBroken = info?.mappingBroken ?? false;
  return {
    blockId: block.id,
    status: inspector.status,
    statusLabel: inspector.statusLabel,
    method: inspector.method,
    detached: inspector.detached,
    sources: inspector.excerpts.map((x) => x.text),
    mappingBroken,
    // A table whose rows no longer map cannot be updated from the text. Nothing is guessed.
    canUpdateFromText: inspector.canUpdateFromText && !mappingBroken,
    canOpenSource: inspector.canOpenSource,
    canDetach: inspector.canDetach,
    rows: (info?.rows ?? []).map((row) => ({
      key: row.key,
      status: row.status,
      label: row.status ? linkStatusLabel(row.status) : null,
      edited: row.status === "edited" || row.status === "edited-and-source-changed",
      canUpdate: !mappingBroken && row.key !== null && row.status !== null && CHANGED.has(row.status),
    })),
  };
}

export type SheetAction = "update" | "open" | "detach";

export type SheetActionOutcome =
  | { kind: "proposal"; proposalId: string }
  | { kind: "message"; message: string };

/**
 * One explicit banner action. `update` builds a Proposal (or asks the assistant for AI blocks). It
 * changes no document. `open` asks the navigation store to show the source in Text. `detach` cuts
 * the link through the store.
 */
export async function runSheetAction(
  action: SheetAction,
  block: ContentBlock,
  ctx: { gridDraftPending: boolean }
): Promise<SheetActionOutcome> {
  if (action === "open") {
    return { kind: "message", message: runOpenSource(block) ? "" : "The source can't be shown." };
  }
  if (action === "detach") {
    const r = await runDetach(block.id);
    return { kind: "message", message: r.ok ? "Detached from the text." : r.error };
  }
  const r = await runUpdateFromText(block, { view: "grid", gridDraftPending: ctx.gridDraftPending });
  if (r.kind === "proposal") return { kind: "proposal", proposalId: r.proposalId };
  if (r.kind === "requested") return { kind: "message", message: "Asked the assistant for an update. Review its proposal in the chat." };
  return { kind: "message", message: r.message };
}
