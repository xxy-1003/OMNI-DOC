import type { ContentBlock } from "../../core/document";

/**
 * Returns a short display label for a block suitable for graph node labels.
 * Structured content (arrays/objects) is never coerced to a string in storage;
 * this function only produces a *display* string for rendering.
 */
export function blockLabel(block: ContentBlock): string {
  const { content } = block;

  if (typeof content === "string") {
    return content.length > 60 ? content.slice(0, 57) + "…" : content;
  }

  if (Array.isArray(content)) {
    // list block: join first two items for preview
    const preview = content.slice(0, 2).join(", ");
    return content.length > 2 ? `${preview}, …` : preview;
  }

  // table or other record block: show key count
  const keys = Object.keys(content);
  if (keys.length === 0) return "(empty table)";
  return keys.slice(0, 3).join(", ") + (keys.length > 3 ? ", …" : "");
}

/**
 * Returns true if a block's content can be edited inline as plain text.
 * Lists and tables have structured content that must be edited through
 * dedicated operations, not via a simple text input.
 */
export function isInlineEditable(block: ContentBlock): boolean {
  return typeof block.content === "string";
}

/** Human-readable block type label */
export function blockTypeLabel(type: ContentBlock["type"]): string {
  const labels: Record<ContentBlock["type"], string> = {
    heading: "Heading",
    paragraph: "Paragraph",
    list: "List",
    table: "Table",
    concept: "Concept",
    process: "Process",
    decision: "Decision",
  };
  return labels[type] ?? type;
}

/** Returns a CSS class suffix for a block type for visual styling */
export function blockTypeClass(type: ContentBlock["type"]): string {
  return `block-type-${type}`;
}

/**
 * Returns the full searchable text of a block for REPL search.
 * Never truncates. Structured content is serialised for search only —
 * the stored data is never modified.
 */
export function blockSearchText(block: ContentBlock): string {
  const { content } = block;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.join("\n");
  // Record/table: search all leaf values recursively
  return extractValues(content).join("\n");
}

function extractValues(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  if (Array.isArray(value)) return value.flatMap(extractValues);
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(extractValues);
  }
  return [];
}
