import type { BlockType, ContentBlock } from "./types";

/**
 * Block compatibility and conversion rules (Person 2 — Text editor).
 *
 * Content shapes per block type:
 *   heading, paragraph, concept, process, decision → string
 *   list                                           → string[]
 *   table                                          → object (Grid editor)
 *
 * Conversions never change the block ID, so relationships and saved
 * Mind Map / Flowchart positions are preserved.
 */

/** Block types whose content is a single string. */
export const TEXT_BLOCK_TYPES = [
  "heading",
  "paragraph",
  "concept",
  "process",
  "decision",
] as const satisfies readonly BlockType[];

export type TextBlockType = (typeof TEXT_BLOCK_TYPES)[number];

export function isTextBlockType(type: BlockType): type is TextBlockType {
  return (TEXT_BLOCK_TYPES as readonly BlockType[]).includes(type);
}

/** The options offered by the Text editor's block type selector. */
export type TextBlockKind =
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "paragraph"
  | "bulleted-list"
  | "numbered-list"
  | "concept"
  | "process"
  | "decision";

export const TEXT_BLOCK_KINDS: { kind: TextBlockKind; label: string }[] = [
  { kind: "paragraph", label: "Paragraph" },
  { kind: "heading-1", label: "Heading 1" },
  { kind: "heading-2", label: "Heading 2" },
  { kind: "heading-3", label: "Heading 3" },
  { kind: "bulleted-list", label: "Bulleted list" },
  { kind: "numbered-list", label: "Numbered list" },
  { kind: "concept", label: "Concept" },
  { kind: "process", label: "Process" },
  { kind: "decision", label: "Decision" },
];

export type HeadingLevel = 1 | 2 | 3;

/** Heading level with the documented default (absent = 1). */
export function headingLevel(block: ContentBlock): HeadingLevel {
  return block.level ?? 1;
}

/** Whether the block's content matches the shape its type requires. */
export function hasValidContentShape(block: ContentBlock): boolean {
  const { type, content } = block;
  if (isTextBlockType(type)) return typeof content === "string";
  if (type === "list") return Array.isArray(content);
  if (type === "table") {
    return typeof content === "object" && content !== null && !Array.isArray(content);
  }
  return false;
}

/** The selector value for a block, or null if the Text editor can't convert it. */
export function blockKind(block: ContentBlock): TextBlockKind | null {
  if (!hasValidContentShape(block)) return null;
  switch (block.type) {
    case "heading":
      return `heading-${headingLevel(block)}` as TextBlockKind;
    case "paragraph":
    case "concept":
    case "process":
    case "decision":
      return block.type;
    case "list":
      return block.ordered ? "numbered-list" : "bulleted-list";
    default:
      return null;
  }
}

/** Split multi-line text into list items, ignoring whitespace-only lines. */
export function textToListItems(text: string): string[] {
  const items = text.split("\n").filter((line) => line.trim() !== "");
  return items.length > 0 ? items : [""];
}

/** Join list items into multi-line text (one item per line). */
export function listItemsToText(items: string[]): string {
  return items.join("\n");
}

export type BlockUpdates = Partial<Omit<ContentBlock, "id">>;

export type ConversionResult =
  | { ok: true; updates: BlockUpdates }
  | { ok: false; reason: string };

/**
 * Compute the updates needed to convert a block to another Text editor kind.
 * Fields that no longer apply (`level`, `ordered`) are explicitly cleared.
 * Tables and blocks whose content doesn't match their type are rejected so
 * that no information is silently discarded.
 */
export function convertBlock(
  block: ContentBlock,
  kind: TextBlockKind
): ConversionResult {
  if (block.type === "table") {
    return { ok: false, reason: "Tables can only be edited in the Grid view." };
  }
  if (!hasValidContentShape(block)) {
    return {
      ok: false,
      reason: `This ${block.type} block has content in an unexpected format and can't be converted safely.`,
    };
  }

  const text =
    typeof block.content === "string"
      ? block.content
      : listItemsToText(block.content as string[]);

  const items = Array.isArray(block.content)
    ? (block.content as string[])
    : textToListItems(block.content as string);

  switch (kind) {
    case "heading-1":
    case "heading-2":
    case "heading-3":
      return {
        ok: true,
        updates: {
          type: "heading",
          content: text,
          level: Number(kind.slice(-1)) as HeadingLevel,
          ordered: undefined,
        },
      };
    case "paragraph":
    case "concept":
    case "process":
    case "decision":
      return {
        ok: true,
        updates: { type: kind, content: text, level: undefined, ordered: undefined },
      };
    case "bulleted-list":
    case "numbered-list":
      return {
        ok: true,
        updates: {
          type: "list",
          content: items,
          ordered: kind === "numbered-list",
          level: undefined,
        },
      };
  }
}
