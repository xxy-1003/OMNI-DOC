/**
 * Grid ↔ canonical block mapping (pure, no React).
 *
 * Each canonical block is one Grid row. The Content cell edits the block's
 * content through a plain-text representation chosen so that a round trip
 * (content → text → content) is lossless:
 *
 *   heading / paragraph / concept / process / decision  string, as-is
 *                                                       (headings single-line)
 *   list                                                one item per line;
 *                                                       blank lines kept
 *   table (canonical)                                   inline table editor
 *   anything else                                       read-only
 */
import type { ContentBlock } from "../../core/document";
import { hasValidContentShape, isTextBlockType } from "../../core/document/blockConversion";
import { isCanonicalTable, normalizeTable } from "../../core/document/tableUtils";

export type GridContentKind =
  | "text" // editable string content
  | "list" // editable, one item per line
  | "table" // canonical table → inline table editor
  | "table-convertible" // table in another shape that can be converted with confirmation
  | "readonly"; // can't be edited safely in the Grid

export function gridContentKind(block: ContentBlock): GridContentKind {
  if (block.type === "table") {
    if (isCanonicalTable(block.content)) return "table";
    return normalizeTable(block.content).ok ? "table-convertible" : "readonly";
  }
  if (!hasValidContentShape(block)) return "readonly";
  if (isTextBlockType(block.type)) return "text";
  if (block.type === "list") {
    // An item containing a line break can't be edited one-item-per-line
    // without changing it, so such lists are read-only in the Grid.
    return (block.content as string[]).some((item) => item.includes("\n")) ? "readonly" : "list";
  }
  return "readonly";
}

/** Text shown in the Content cell editor, or null if not editable as text. */
export function blockEditText(block: ContentBlock): string | null {
  switch (gridContentKind(block)) {
    case "text":
      return block.content as string;
    case "list":
      return (block.content as string[]).join("\n");
    default:
      return null;
  }
}

/** Inverse of blockEditText for the block's current type. */
export function parseBlockEditText(block: ContentBlock, text: string): ContentBlock["content"] {
  const kind = gridContentKind(block);
  if (kind === "text") return block.type === "heading" ? text.replace(/\r?\n/g, " ") : text;
  if (kind === "list") return text.split("\n");
  throw new Error(`${block.type} content can't be edited as text in the Grid.`);
}

/** Whether Enter inserts a line break (instead of committing) by default. */
export function isSingleLine(block: ContentBlock): boolean {
  return block.type === "heading";
}

/** Short, readable form of a block ID for the ID column. */
export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}
