/**
 * Grid commits (Person 2 — Grid editor).
 *
 * Every function here reads the LATEST canonical block from the store at
 * commit time and applies only the edited value to it, then writes through
 * the existing store action via commitBlockContent (loading guard, schema
 * validation, save queue, post-condition check). Nothing is applied from a
 * snapshot taken when editing started.
 *
 * Results follow commitBlockContent: "committed" | "unchanged" | "skipped"
 * (block or document gone → the draft no longer applies). A draft that would
 * land in the wrong place, or whose starting value has since been changed by
 * something else, is rejected (rejectDraft: store error + throw), so the
 * caller keeps it and nothing newer is overwritten.
 */
import type { ContentBlock } from "../../core/document";
import {
  isCanonicalTable,
  setCell,
  setHeader,
  type CanonicalTable,
} from "../../core/document/tableUtils";
import { useDocumentStore } from "../../store/documentStore";
import { commitBlockContent, rejectDraft, type CommitResult } from "../text/draftCommit";

/**
 * What the Grid edits: a table cell or a column header. The Grid owns tables only, so there is no
 * target for another owner's block (the old "block" target was retired with the block-list Grid).
 */
export type EditTarget =
  | { kind: "cell"; blockId: string; row: number; column: number; rows: number; columns: number }
  | { kind: "header"; blockId: string; column: number; rows: number; columns: number };

export function targetKey(target: EditTarget): string {
  switch (target.kind) {
    case "cell":
      return `cell:${target.blockId}:${target.row}:${target.column}`;
    case "header":
      return `header:${target.blockId}:${target.column}`;
  }
}

function latestBlock(documentId: string, blockId: string): ContentBlock | null {
  const { document } = useDocumentStore.getState();
  if (document.id !== documentId) return null;
  return document.blocks.find((b) => b.id === blockId) ?? null;
}

/**
 * Commit a multi-cell change (clear a range, fill down) in ONE write.
 *
 * `edit` receives the LATEST canonical table and returns the next one, or null for "nothing to
 * change". `shape` is the table size the user was looking at; if it differs now, the positions
 * may point at other cells, so the change is rejected (nothing written). Unknown fields, `rowKeys`
 * and `origin` come from the latest table untouched, because `edit` builds on it. One write means
 * one save and one undo step.
 */
export function commitGridTableEdit(
  documentId: string,
  blockId: string,
  shape: { rows: number; columns: number },
  edit: (table: CanonicalTable) => CanonicalTable | null
): CommitResult {
  const block = latestBlock(documentId, blockId);
  if (!block) return "skipped";
  if (!isCanonicalTable(block.content)) {
    rejectDraft("This table is no longer in the standard format, so nothing was changed.");
  }
  const table: CanonicalTable = block.content;
  if (table.rows.length !== shape.rows || table.columns.length !== shape.columns) {
    rejectDraft("The table's rows or columns changed, so nothing was changed. Select the cells again.");
  }
  const next = edit(table);
  if (next === null) return "unchanged";
  return commitBlockContent(documentId, block.id, next);
}

/** The value an edit starts from, read from canonical state. */
export function readTargetValue(documentId: string, target: EditTarget): string | null {
  const block = latestBlock(documentId, target.blockId);
  if (!block) return null;
  if (block.type !== "table" || !isCanonicalTable(block.content)) return null;
  const table = block.content;
  if (target.kind === "header") return table.columns[target.column] ?? null;
  return table.rows[target.row]?.[target.column] ?? null;
}

/**
 * Commit a Grid edit.
 * @param original the value when editing started; if the draft still equals
 *        it, nothing is written (so an untouched cell can never overwrite a
 *        newer canonical value).
 */
export function commitGridEdit(
  documentId: string,
  target: EditTarget,
  original: string,
  value: string
): CommitResult {
  if (value === original) return "unchanged";

  const block = latestBlock(documentId, target.blockId);
  if (!block) return "skipped";

  if (block.type !== "table" || !isCanonicalTable(block.content)) {
    rejectDraft("This table is no longer in the standard format. Your edit was kept — press Escape to discard it.");
  }
  const table: CanonicalTable = block.content;

  // Cells are addressed by position. Row/column operations flush pending
  // edits first, so the shape should match; if it doesn't, the cell may have
  // moved, so refuse rather than write into the wrong cell.
  if (table.rows.length !== target.rows || table.columns.length !== target.columns) {
    rejectDraft("The table's rows or columns changed while you were editing. Your edit was kept — press Escape to discard it.");
  }

  const current = target.kind === "header" ? table.columns[target.column] : table.rows[target.row]?.[target.column];
  if (current !== original) {
    rejectDraft(
      "This cell was changed elsewhere while you were editing, so your edit wasn't saved over the newer value. Your text was kept — press Escape to discard it."
    );
  }

  const next =
    target.kind === "header"
      ? setHeader(table, target.column, value)
      : setCell(table, target.row, target.column, value);

  return commitBlockContent(documentId, block.id, next);
}
