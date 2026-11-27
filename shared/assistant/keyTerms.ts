/**
 * Key-term warning for the `convert` intent (design §6.5, NR6.15).
 *
 * Key terms are the heading text and the **bold** spans of the cited sources. A term is missing
 * when it appears in neither the extracted content nor the reply, compared on normalized plain
 * text (markers removed, case-insensitive, whole words). The result only feeds a warning. Nothing
 * here rejects anything.
 *
 * Pure: no I/O.
 */
import { normalizeText, toPlainText } from "./extractHelpers";

/** A cited source as the warning needs it: its block type and its stored content. */
export interface CitedSource {
  type: string;
  content: unknown;
}

function leaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) leaves(v, out);
  else if (value && typeof value === "object") {
    for (const key of Object.keys(value).sort()) leaves((value as Record<string, unknown>)[key], out);
  }
  return out;
}

const BOLD = /\*\*(.+?)\*\*|__(.+?)__/g;

/** Key terms of the cited sources, as plain text, in first-seen order without duplicates. */
export function keyTermsOf(citedSources: readonly CitedSource[]): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  const add = (raw: string) => {
    const plain = toPlainText(raw);
    const key = normalizeText(plain);
    if (key === "" || seen.has(key)) return;
    seen.add(key);
    terms.push(plain);
  };
  for (const source of citedSources) {
    const texts = leaves(source.content);
    if (source.type === "heading") for (const t of texts) add(t);
    for (const t of texts) {
      for (const m of t.matchAll(BOLD)) add(m[1] ?? m[2] ?? "");
    }
  }
  return terms;
}

/**
 * The key terms that appear in neither `extractedText` (every added block text) nor `reply`.
 * Returns a warning message list: empty when nothing is missing, otherwise one message.
 */
export function warnKeyTerms(
  citedSources: readonly CitedSource[],
  extractedText: string | readonly string[],
  reply: string,
): string[] {
  const missing = missingKeyTerms(citedSources, extractedText, reply);
  if (missing.length === 0) return [];
  return [`Key terms from your text are not in the result or the reply: ${missing.map((t) => `"${t}"`).join(", ")}.`];
}

/** The missing key terms themselves (plain text). */
export function missingKeyTerms(
  citedSources: readonly CitedSource[],
  extractedText: string | readonly string[],
  reply: string,
): string[] {
  const parts = typeof extractedText === "string" ? [extractedText] : extractedText;
  const haystack = ` ${normalizeText([...parts, reply].join("\n"))} `;
  return keyTermsOf(citedSources).filter((term) => !haystack.includes(` ${normalizeText(term)} `));
}
