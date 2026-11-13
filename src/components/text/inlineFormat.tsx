import type { ReactNode } from "react";

/**
 * Lightweight inline formatting for text blocks.
 *
 * The canonical document stores plain strings, so formatting is expressed
 * with Markdown-style markers that every view can carry unchanged:
 *   **bold**   *italic*   `code`
 * The Text view renders them; other views show the raw markers.
 * Rendering builds React nodes directly — no HTML is ever injected.
 */

export type InlineMarker = "**" | "*" | "`";

const TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*)/g;

export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;

  for (const match of text.matchAll(TOKEN)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));

    if (token.startsWith("`")) {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    last = start + token.length;
  }

  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/**
 * Wrap (or unwrap, if already wrapped) the selected range with a marker.
 * With an empty selection, inserts a marker pair and places the caret inside.
 */
export function toggleMarker(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  marker: InlineMarker
): { text: string; selectionStart: number; selectionEnd: number } {
  const m = marker.length;
  const before = text.slice(0, selectionStart);
  const selected = text.slice(selectionStart, selectionEnd);
  const after = text.slice(selectionEnd);

  const wrappedOutside =
    before.endsWith(marker) &&
    after.startsWith(marker) &&
    // "*" must not match the inner half of a "**" pair
    !(marker === "*" && before.endsWith("**") && after.startsWith("**"));

  if (wrappedOutside && selected.length > 0) {
    return {
      text: before.slice(0, -m) + selected + after.slice(m),
      selectionStart: selectionStart - m,
      selectionEnd: selectionEnd - m,
    };
  }

  return {
    text: before + marker + selected + marker + after,
    selectionStart: selectionStart + m,
    selectionEnd: selectionEnd + m,
  };
}
