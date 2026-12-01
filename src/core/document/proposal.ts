/**
 * Pure helpers for Proposals: AI-produced changes that are shown to the user and
 * applied only after explicit approval.
 *
 *  - classifyChangeSet     how risky a Change_Set is, and whether it touches original text
 *  - buildProposalPreview  what to show the user before they choose Apply or Discard
 *  - blocksOutsideSelection  which blocks a change reaches outside the user's selection
 *
 * Whether a Proposal is still fresh is decided by shared/document/freshness.ts (see proposalFreshness.ts).
 */
import type { ChangeSet } from "@shared/assistant/changeSet";
import { collectSourceTouches, describeSourceTouches, type SourceTouch } from "@shared/assistant/protection";
import { isSourceBlock, ownerOf, type OwnerView } from "@shared/document/ownership";
import { isContentEdited, linkStatus } from "../views/linkStatus";
import { hashValue } from "./hash";
import { alignedRowKeys, isCanonicalTable, type CanonicalTable } from "./tableUtils";

/**
 * For an AI table with row links (kiroween R21): does an update change a row that was edited by
 * hand? Undefined when this cannot be told by row (no links, other columns, other row keys); the
 * whole-table check then decides, as before. An edit in a row the update leaves alone does not count.
 */
function rowScopedEdit(block: ContentBlock, next: unknown): boolean | undefined {
  const links = block.origin?.method === "ai" ? block.origin.rowSources : undefined;
  if (!links || block.type !== "table" || !isCanonicalTable(block.content) || !isCanonicalTable(next)) return undefined;
  const before = block.content as CanonicalTable;
  const after = next as CanonicalTable;
  const keys = alignedRowKeys(before);
  const nextKeys = alignedRowKeys(after);
  if (!keys || !nextKeys || JSON.stringify(keys) !== JSON.stringify(nextKeys)) return undefined;
  if (JSON.stringify(before.columns) !== JSON.stringify(after.columns)) return undefined;
  return keys.some((k, i) => {
    if (JSON.stringify(before.rows[i]) === JSON.stringify(after.rows[i])) return false;
    const link = links[k];
    return !link || hashValue(before.rows[i]) !== link.generatedHash;
  });
}
import { summarizeChangeSet, type ChangeSummary } from "./changeSet";
import type { ContentBlock, OmniDocument } from "./types";


// ---------------------------------------------------------------------------
// Risk
// ---------------------------------------------------------------------------

export type ProposalRisk = "additive" | "modifies-view" | "modifies-source" | "destructive";

export interface ProposalAssessment {
  risk: ProposalRisk;
  /** True when the user must explicitly confirm before the proposal can be applied. */
  needsConfirmation: boolean;
  sourceTouches: SourceTouch[];
  /** Edited derived blocks and authored view blocks the change would touch. */
  viewContentTouches: ViewContentTouch[];
  /** Plain-language lines about what is at stake. */
  notes: string[];
  deletedBlockCount: number;
}

/** Content in a non-Text view that the user edited or wrote, and that a Change_Set would change (NR5.3). */
export interface ViewContentTouch {
  id: string;
  kind: "edited" | "authored";
  view: OwnerView;
}

const VIEW_NAME: Record<OwnerView, string> = { text: "Text", grid: "Grid", mindmap: "Mind Map", flowchart: "Flowchart" };

/**
 * Operations that update (content or type), move, retype or delete a derived block whose status is
 * `edited` or `edited-and-source-changed`, or an authored view block (a view-owned block with no origin).
 * Untouched derived blocks and Text blocks are not reported here.
 */
export function collectViewContentTouches(
  changeSet: ChangeSet,
  doc: Pick<OmniDocument, "blocks"> & { title?: string },
): ViewContentTouch[] {
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  const status = { title: doc.title ?? "", blocks: doc.blocks };
  const seen = new Set<string>();
  const out: ViewContentTouch[] = [];
  const consider = (id: string, nextContent?: unknown) => {
    const block = blocks.get(id);
    if (!block || seen.has(id) || isSourceBlock(block)) return;
    let kind: ViewContentTouch["kind"] | null = null;
    const byRow = nextContent === undefined ? undefined : rowScopedEdit(block, nextContent);
    if (!block.origin) kind = "authored";
    else if (byRow !== undefined) {
      if (byRow) kind = "edited";
    } else {
      const s = linkStatus(block, status);
      // An unclear or missing source hides the "edited" part of the status, so the block's own hash decides.
      const edited = s === "edited" || s === "edited-and-source-changed" || ((s === "unresolved" || s === "missing") && isContentEdited(block));
      if (edited) kind = "edited";
    }
    if (!kind) return;
    seen.add(id);
    out.push({ id, kind, view: ownerOf(block.type) });
  };
  for (const op of changeSet.operations) {
    if (op.op === "deleteBlock" || op.op === "moveBlock") consider(op.id);
    else if (op.op === "updateBlock") {
      const block = blocks.get(op.id);
      const changes = op.changes as Record<string, unknown>;
      if (!block) continue;
      const changed = (["type", "content"] as const).some((k) => k in changes && JSON.stringify(changes[k]) !== JSON.stringify(block[k]));
      const typeChanged = "type" in changes && changes.type !== block.type;
      if (changed) consider(op.id, typeChanged ? undefined : changes.content);
    }
  }
  return out;
}

function describeViewContentTouches(touches: readonly ViewContentTouch[]): string[] {
  const lines: string[] = [];
  for (const kind of ["edited", "authored"] as const) {
    const views = [...new Set(touches.filter((t) => t.kind === kind).map((t) => t.view))];
    for (const view of views) {
      const n = touches.filter((t) => t.kind === kind && t.view === view).length;
      lines.push(
        `This changes content you ${kind === "edited" ? "edited" : "wrote"} in the ${VIEW_NAME[view]} view (${n} block${n === 1 ? "" : "s"}).`,
      );
    }
  }
  return lines;
}

/**
 * How risky a Change_Set is for the given document:
 *   additive         only adds blocks and relationships
 *   modifies-view    edits or moves non-original blocks, or edits relationships
 *   modifies-source  edits, retypes or moves original text, or renames the document
 *   destructive      deletes blocks (original or not)
 * The last two need explicit confirmation before they can be applied.
 */
export function classifyChangeSet(
  changeSet: ChangeSet,
  doc: Pick<OmniDocument, "blocks"> & { title?: string },
): ProposalAssessment {
  const sourceTouches = collectSourceTouches(changeSet, doc);
  const deleted = changeSet.operations.filter((op) => op.op === "deleteBlock").length;
  const sourceDeleted = sourceTouches.filter((t) => t.kind === "deleted").length;
  const otherDeleted = deleted - sourceDeleted;
  const viewContent = collectViewContentTouches(changeSet, doc);

  let risk: ProposalRisk = "additive";
  if (deleted > 0) risk = "destructive";
  else if (sourceTouches.length > 0 || viewContent.length > 0) risk = "modifies-source";
  else if (changeSet.operations.some((op) => op.op !== "addBlock" && op.op !== "addRelationship")) risk = "modifies-view";

  const notes = describeSourceTouches(sourceTouches);
  notes.push(...describeViewContentTouches(viewContent));
  if (otherDeleted > 0) notes.push(`Deletes ${otherDeleted} other block${otherDeleted === 1 ? "" : "s"}.`);
  return {
    risk,
    needsConfirmation: risk === "modifies-source" || risk === "destructive",
    sourceTouches,
    viewContentTouches: viewContent,
    notes,
    deletedBlockCount: deleted,
  };
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export interface PreviewBlock {
  id: string;
  type: string;
  text: string;
}
export interface PreviewUpdate extends PreviewBlock {
  before: string;
}
export interface ProposalPreview {
  added: PreviewBlock[];
  updated: PreviewUpdate[];
  deleted: PreviewBlock[];
  moved: number;
  relationshipsAdded: number;
  relationshipsRemoved: number;
  relationshipsUpdated: number;
  title?: { before: string; after: string };
  summary: ChangeSummary;
}

const PREVIEW_CLIP = 160;

function clip(text: string, max = PREVIEW_CLIP): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A short readable form of a block's content. Never changes the stored content. */
export function previewText(content: ContentBlock["content"]): string {
  if (typeof content === "string") return clip(content);
  if (Array.isArray(content)) return clip(content.join("; "));
  const record = content as Record<string, unknown>;
  if (Array.isArray(record.columns)) {
    const rows = Array.isArray(record.rows) ? record.rows.length : 0;
    return clip(`Table (${record.columns.join(", ")}) with ${rows} row${rows === 1 ? "" : "s"}`);
  }
  return clip(JSON.stringify(content));
}

export function buildProposalPreview(base: OmniDocument, changeSet: ChangeSet): ProposalPreview {
  const blocks = new Map(base.blocks.map((b) => [b.id, b]));
  const preview: ProposalPreview = {
    added: [],
    updated: [],
    deleted: [],
    moved: 0,
    relationshipsAdded: 0,
    relationshipsRemoved: 0,
    relationshipsUpdated: 0,
    summary: summarizeChangeSet(changeSet, base),
  };
  for (const op of changeSet.operations) {
    switch (op.op) {
      case "addBlock":
        preview.added.push({ id: op.block.id, type: op.block.type, text: previewText(op.block.content) });
        break;
      case "updateBlock": {
        const before = blocks.get(op.id);
        const merged = before ? { ...before, ...op.changes } : { ...op.changes };
        preview.updated.push({
          id: op.id,
          type: String(merged.type ?? before?.type ?? "block"),
          before: before ? previewText(before.content) : "",
          text: merged.content !== undefined ? previewText(merged.content) : "",
        });
        break;
      }
      case "deleteBlock": {
        const before = blocks.get(op.id);
        preview.deleted.push({ id: op.id, type: before?.type ?? op.expected.type, text: previewText(before?.content ?? op.expected.content) });
        break;
      }
      case "moveBlock":
        preview.moved++;
        break;
      case "addRelationship":
        preview.relationshipsAdded++;
        break;
      case "deleteRelationship":
        preview.relationshipsRemoved++;
        break;
      case "updateRelationship":
        preview.relationshipsUpdated++;
        break;
      case "setTitle":
        preview.title = { before: base.title, after: op.title };
        break;
    }
  }
  // Relationships removed with a deleted block are removed too.
  preview.relationshipsRemoved = Math.max(preview.relationshipsRemoved, preview.summary.relationshipsRemoved);
  return preview;
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

/** Existing blocks a Change_Set updates, deletes or moves that are not in the user's selection. */
export function blocksOutsideSelection(changeSet: ChangeSet, selectedIds: readonly string[]): string[] {
  if (selectedIds.length === 0) return [];
  const selected = new Set(selectedIds);
  const outside = new Set<string>();
  for (const op of changeSet.operations) {
    if ((op.op === "updateBlock" || op.op === "deleteBlock" || op.op === "moveBlock") && !selected.has(op.id)) {
      outside.add(op.id);
    }
  }
  return [...outside];
}
