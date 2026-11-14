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
import { blockEditText, parseBlockEditText } from "./gridModel";

export type EditTarget =
  | { kind: "block"; blockId: string }
  | { kind: "cell"; blockId: string; row: number; column: number; rows: number; columns: number }
  | { kind: "header"; blockId: string; column: number; rows: number; columns: number };

export function targetKey(target: EditTarget): string {
  switch (target.kind) {
    case "block":
      return `block:${target.blockId}`;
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

/** The value an edit starts from, read from canonical state. */
export function readTargetValue(documentId: string, target: EditTarget): string | null {
  const block = latestBlock(documentId, target.blockId);
  if (!block) return null;
  if (target.kind === "block") return blockEditText(block);
  if (!isCanonicalTable(block.content)) return null;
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

  if (target.kind === "block") {
    const current = blockEditText(block);
    if (current === null) {
      rejectDraft(
        "This block changed and its content can no longer be edited here. Your text was kept — press Escape to discard it."
      );
    }
    if (current !== original) {
      rejectDraft(
        "This block was changed elsewhere while you were editing, so your edit wasn't saved over the newer content. Your text was kept — press Escape to discard it."
      );
    }
    return commitBlockContent(documentId, block.id, parseBlockEditText(block, value));
  }

  if (!isCanonicalTable(block.content)) {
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
