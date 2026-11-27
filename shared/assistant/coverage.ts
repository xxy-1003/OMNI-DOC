import type { ContentBlock } from "../document/types";

const normalize = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
}

/**
 * Every non-empty text a Block carries: the string of a heading, paragraph or node,
 * list items, and table headers and cells. Other object content contributes its
 * string leaves.
 */
export function blockTexts(block: ContentBlock): string[] {
  const all: string[] = [];
  collectStrings(block.content, all);
  return all.map((t) => t.trim()).filter((t) => t.length > 0);
}

/**
 * Checks that each source text appears in a target Block or is named in the reply.
 * `missing` lists the source texts that appear in neither.
 */
export function checkConversionCoverage(
  sourceBlocks: ContentBlock[],
  targetBlocks: ContentBlock[],
  reply: string,
): { ok: boolean; missing: string[] } {
  const haystacks = targetBlocks.map((b) => normalize(blockTexts(b).join("\n")));
  haystacks.push(normalize(reply));
  const missing: string[] = [];
  for (const block of sourceBlocks) {
    for (const text of blockTexts(block)) {
      const needle = normalize(text);
      if (needle && !haystacks.some((h) => h.includes(needle))) missing.push(text);
    }
  }
  return { ok: missing.length === 0, missing };
}
