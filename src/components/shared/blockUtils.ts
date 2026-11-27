import type { ContentBlock } from "../../core/document";
import { toPlain } from "../../core/format/inline";

/**
 * Returns a short display label for a block suitable for graph node labels.
 * Structured content (arrays/objects) is never coerced to a string in storage;
 * this function only produces a *display* string for rendering.
 * Markers are removed (toPlain) because a label is plain text. Callers that need
 * the stored string (tooltips, editing) read `block.content` directly.
 */
export function blockLabel(block: ContentBlock): string {
  const { content } = block;

  if (typeof content === "string") {
    const plain = toPlain(content);
    return plain.length > 60 ? plain.slice(0, 57) + "…" : plain;
  }

  if (Array.isArray(content)) {
    // list block: join first two items for preview
    const preview = content.slice(0, 2).map((item) => toPlain(String(item))).join(", ");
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
 * Returns the full searchable text of a block for search.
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

/**
 * Resolve a user-supplied ID (exact or unique prefix) against a list of items.
 *
 * Returns the full matched ID on success, or a descriptive error on failure:
 * - Empty input
 * - Not found
 * - Ambiguous prefix (multiple matches)
 */
export function resolveId<T extends { id: string }>(
  items: T[],
  input: string,
  label: string // e.g. "Block", "Relationship"
): { ok: true; id: string } | { ok: false; error: string } {
  if (!input) {
    return { ok: false, error: `${label} ID cannot be empty.` };
  }

  // Exact match first
  if (items.some((item) => item.id === input)) {
    return { ok: true, id: input };
  }

  // Prefix match
  const matches = items.filter((item) => item.id.startsWith(input));
  if (matches.length === 0) {
    return { ok: false, error: `${label} "${input}" not found.` };
  }
  if (matches.length > 1) {
    const ids = matches.map((m) => m.id.slice(0, 12)).join(", ");
    return {
      ok: false,
      error: `Prefix "${input}" is ambiguous: matches ${matches.length} ${label.toLowerCase()}s: ${ids}… Use more characters.`,
    };
  }
  return { ok: true, id: matches[0].id };
}
