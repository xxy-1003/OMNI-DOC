/**
 * Source support (validator V5, design §6.3, NR6.5). Pure and deterministic: no I/O, no model.
 *
 * A lexical check: what share of the content words of a derived block also occur in the sources it
 * cites. It cannot catch every semantic invention, so the Proposal preview stays the main defence.
 *
 * Bands (ratio = supported content words / content words):
 *   ratio >= SUPPORT_THRESHOLDS.pass                       full support, passes
 *   SUPPORT_THRESHOLDS.warn <= ratio < SUPPORT_THRESHOLDS.pass   partial support, passes with a warning
 *   ratio < SUPPORT_THRESHOLDS.warn                        low support, rejected
 *
 * These are the only support thresholds. They are separate from the conciseness numbers, which
 * live only in `limits.ts`.
 */
import { toPlain } from "../format/inline";

export const SUPPORT_THRESHOLDS = { pass: 0.7, warn: 0.5 } as const;

export type SupportBand = "pass" | "warn" | "reject";

export type SupportResult = {
  band: SupportBand;
  /** Supported content words divided by content words. 1 when there are no content words. */
  ratio: number;
  /** Content words that occur in none of the sources. */
  missing: string[];
};

/** Words that carry no claim. Kept small and plain on purpose. */
const STOP_WORDS = new Set(
  (
    "a an and are as at be been being but by can could do does did for from had has have how i if in into is it its " +
    "may might more most must no not of on or our over so such than that the their them then there these they this " +
    "those to up us was we were what when where which while who why will with would you your"
  ).split(" "),
);

/** Branch and answer labels. They are not claims about the source, so they are exempt. */
const EXEMPT_LABELS = new Set(["yes", "no", "other", "others", "otherwise", "else", "true", "false", "maybe", "n a", "none"]);

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** Lowercase content words of a text, markers and punctuation removed, stop words dropped. */
export function contentWords(text: string): string[] {
  const cleaned = toPlain(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "") return [];
  return cleaned
    .split(" ")
    .filter((w) => !STOP_WORDS.has(w))
    .map(stem);
}

/** True for "Yes", "No", "Other" and similar answer labels. */
export function isExemptLabel(text: string): boolean {
  const key = toPlain(text).toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
  return EXEMPT_LABELS.has(key);
}

export function checkSupport(candidate: string, sources: readonly string[]): SupportResult {
  if (isExemptLabel(candidate)) return { band: "pass", ratio: 1, missing: [] };
  const words = contentWords(candidate);
  if (words.length === 0) return { band: "pass", ratio: 1, missing: [] };
  const known = new Set(sources.flatMap((s) => contentWords(s)));
  const missing = [...new Set(words.filter((w) => !known.has(w)))];
  const supported = words.filter((w) => known.has(w)).length;
  const ratio = supported / words.length;
  const band: SupportBand =
    ratio >= SUPPORT_THRESHOLDS.pass ? "pass" : ratio >= SUPPORT_THRESHOLDS.warn ? "warn" : "reject";
  return { band, ratio, missing };
}
