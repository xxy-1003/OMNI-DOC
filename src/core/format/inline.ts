/**
 * Shared inline formatting for every view (design §11, NR11.3, NR11.4).
 *
 * The pure codec (`parseInline`, `toPlain`, `serializeInline`) lives in
 * `shared/format/inline.ts` so server and shared code can use it without React.
 * This file re-exports it and adds the React and SVG renderers. Output is
 * always React or SVG nodes; no HTML is ever injected.
 */
import { createElement, type ReactNode } from "react";

import { parseInline, type InlineNode } from "@shared/format/inline";

export { parseInline, toPlain, astToPlain, serializeInline } from "@shared/format/inline";
export type { InlineNode } from "@shared/format/inline";

function build(
  nodes: InlineNode[],
  tags: { strong: string; em: string; code: string },
  props: { strong?: object; em?: object; code?: object }
): ReactNode[] {
  return nodes.map((n, idx) => {
    switch (n.type) {
      case "text":
        return n.value;
      case "code":
        return createElement(tags.code, { key: idx, ...props.code }, n.value);
      case "strong":
        return createElement(tags.strong, { key: idx, ...props.strong }, ...build(n.children, tags, props));
      case "em":
        return createElement(tags.em, { key: idx, ...props.em }, ...build(n.children, tags, props));
    }
  });
}

export type InlineMarker = "**" | "*" | "`";

/**
 * Wrap (or unwrap, if already wrapped) the selected range with a marker.
 * With an empty selection, inserts a marker pair and places the caret inside.
 * Used by the plain Text editor shortcuts (Ctrl+B, Ctrl+I, Ctrl+E), NR11.6.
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

/** Render a stored string for display (markers become elements). */
export function renderInlineText(text: string): ReactNode[] {
  return renderReact(parseInline(text));
}

/** HTML-context nodes: strong, em, code elements and plain strings. */
export function renderReact(ast: InlineNode[]): ReactNode[] {
  return build(ast, { strong: "strong", em: "em", code: "code" }, {});
}

/** SVG-context nodes: `<tspan>` with weight, style and family attributes. */
export function renderSvg(ast: InlineNode[]): ReactNode[] {
  return build(
    ast,
    { strong: "tspan", em: "tspan", code: "tspan" },
    {
      strong: { fontWeight: 700 },
      em: { fontStyle: "italic" },
      code: { fontFamily: "monospace" },
    }
  );
}
