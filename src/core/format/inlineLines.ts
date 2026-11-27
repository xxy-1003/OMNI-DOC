/**
 * Maps wrapped plain-text lines back to inline formatting (design §11, NR11.3).
 *
 * Graph labels are wrapped and shortened on their plain text (markers removed) so widths do not
 * depend on markers. The lines keep the formatting of the characters they show.
 */
import { parseInline, type InlineNode } from "./inline";

interface Styled {
  ch: string;
  strong: boolean;
  em: boolean;
  code: boolean;
}

function flatten(nodes: InlineNode[], strong: boolean, em: boolean, code: boolean, out: Styled[]): void {
  for (const n of nodes) {
    if (n.type === "text") for (const ch of n.value) out.push({ ch, strong, em, code });
    else if (n.type === "code") for (const ch of n.value) out.push({ ch, strong, em, code: true });
    else if (n.type === "strong") flatten(n.children, true, em, code, out);
    else flatten(n.children, strong, true, code, out);
  }
}

function sameStyle(a: Styled, b: Styled): boolean {
  return a.strong === b.strong && a.em === b.em && a.code === b.code;
}

function toNodes(chars: Styled[]): InlineNode[] {
  const result: InlineNode[] = [];
  let i = 0;
  while (i < chars.length) {
    let j = i + 1;
    while (j < chars.length && sameStyle(chars[i], chars[j])) j++;
    const value = chars.slice(i, j).map((c) => c.ch).join("");
    const { strong, em, code } = chars[i];
    let node: InlineNode = code ? { type: "code", value } : { type: "text", value };
    if (!code && em) node = { type: "em", children: [node] };
    if (!code && strong) node = { type: "strong", children: [node] };
    result.push(node);
    i = j;
  }
  return result;
}

/**
 * @param text stored string with markers
 * @param plainLines lines produced by wrapping the plain text of `text` (whitespace collapsed,
 *   long words split, last line possibly ending in an ellipsis that is not in the text)
 * @returns one inline AST per line
 */
export function formatLines(text: string, plainLines: string[]): InlineNode[][] {
  const chars: Styled[] = [];
  flatten(parseInline(text), false, false, false, chars);
  let p = 0;
  return plainLines.map((line) => {
    const out: Styled[] = [];
    for (const ch of line) {
      if (chars[p]?.ch === ch) {
        out.push(chars[p++]);
        continue;
      }
      if (ch === "…") {
        const prev = out[out.length - 1] ?? chars[p - 1];
        out.push({ ch, strong: prev?.strong ?? false, em: prev?.em ?? false, code: prev?.code ?? false });
        continue;
      }
      // Skip collapsed whitespace in the source.
      let q = p;
      while (q < chars.length && /\s/u.test(chars[q].ch) && chars[q].ch !== ch) q++;
      if (chars[q]?.ch === ch) {
        out.push(chars[q]);
        p = q + 1;
      } else if (ch === " " && out.length > 0) {
        out.push({ ...out[out.length - 1], ch });
      } else {
        out.push({ ch, strong: false, em: false, code: false });
      }
    }
    return toNodes(out);
  });
}
