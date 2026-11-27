/**
 * Shared Limits module (design §6.5, NR6.10 to NR6.16).
 *
 * The single place that defines the extraction conciseness numbers. No other source file may
 * declare them (a static test enforces it). Pure: no I/O, no clock.
 *
 * All checks measure plain text from `toPlain()`, so inline markers do not count (NR6.14). The
 * limits do not apply to Text blocks, to authored blocks (no `origin`) or to hand edits; callers
 * ask `appliesTo(block)` first.
 *
 * Not wired into the validator here (that is T5.6).
 */
import type { ContentBlock } from "../document/types";
import { isSourceType } from "../document/ownership";
import { toPlain } from "../format/inline";

export const EXTRACTION_LIMITS = {
  /** Mind Map and Flowchart labels. */
  label: { targetWords: 12, hardWords: 25, hardChars: 160 },
  cell: { targetChars: 80, hardChars: 200, hardSentences: 3 },
  header: { hardChars: 60 },
  /**
   * `minSourceWords`: only a whole source paragraph or item longer than this is protected.
   * `nearCopyRatio`: share of the source that a candidate may reproduce before it is a copy.
   * `minPrefixWords`: a candidate that is only the start of a source counts as a copy from this
   * many words (a one or two word label that happens to start a paragraph is not a copy).
   */
  copy: { minSourceWords: 25, nearCopyRatio: 0.9, minPrefixWords: 8 },
  /** Structure caps, enforced by validator V6. */
  size: { mindMapDepth: 4, mindMapChildren: 10, mindMapNodes: 60, tableRows: 100, tableColumns: 12 },
} as const;

export type LimitResult =
  | { status: "ok" }
  | { status: "warn"; message: string }
  | { status: "reject"; reason: string };

const OK: LimitResult = { status: "ok" };

/** True when the limits apply: a derived block (it has `origin`) that Text does not own. */
export function appliesTo(block: Pick<ContentBlock, "type"> & { origin?: unknown }): boolean {
  return block.origin != null && !isSourceType(block.type);
}

function plainOf(text: string): string {
  return toPlain(text).replace(/\s+/g, " ").trim();
}

function wordsOf(plain: string): string[] {
  return plain === "" ? [] : plain.split(" ");
}

// ---------------------------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------------------------

const ABBREVIATIONS = [
  "e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "no", "fig",
  "approx", "inc", "ltd", "co", "cf", "al",
];
const ABBR_RE = new RegExp(`\\b(${ABBREVIATIONS.map((a) => a.replace(/\./g, "\\.")).join("|")})\\.`, "gi");
const DOT = "\u0001";

/**
 * Count sentences. A sentence ends at `.`, `!` or `?` followed by whitespace or the end of the
 * text. Decimals ("3.5") and common abbreviations ("e.g.", "Dr.") do not end one.
 */
export function countSentences(plain: string): number {
  const text = plain.trim();
  if (text === "") return 0;
  const masked = text.replace(ABBR_RE, (m) => m.slice(0, -1) + DOT);
  const parts = masked.split(/[.!?]+(?:\s+|$)/).filter((p) => /[\p{L}\p{N}]/u.test(p));
  return parts.length;
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

export function checkLabel(text: string): LimitResult {
  const L = EXTRACTION_LIMITS.label;
  const plain = plainOf(text);
  const words = wordsOf(plain).length;
  if (words > L.hardWords) {
    return { status: "reject", reason: `Label has ${words} words; the limit is ${L.hardWords}. Use a short phrase.` };
  }
  if (plain.length > L.hardChars) {
    return { status: "reject", reason: `Label has ${plain.length} characters; the limit is ${L.hardChars}. Use a short phrase.` };
  }
  if (words > L.targetWords) {
    return { status: "warn", message: `Long label (${words} words). Shorter labels, about ${L.targetWords} words, read better.` };
  }
  return OK;
}

export function checkCell(text: string): LimitResult {
  const C = EXTRACTION_LIMITS.cell;
  const plain = plainOf(text);
  if (plain.length > C.hardChars) {
    return { status: "reject", reason: `Table cell has ${plain.length} characters; the limit is ${C.hardChars}. Shorten it.` };
  }
  const sentences = countSentences(plain);
  if (sentences > C.hardSentences) {
    return { status: "reject", reason: `Table cell has ${sentences} sentences; the limit is ${C.hardSentences}. Shorten it.` };
  }
  if (plain.length > C.targetChars) {
    return { status: "warn", message: `Long table cell (${plain.length} characters). Cells of about ${C.targetChars} characters read better.` };
  }
  return OK;
}

export function checkHeader(text: string): LimitResult {
  const H = EXTRACTION_LIMITS.header;
  const plain = plainOf(text);
  if (plain.length > H.hardChars) {
    return { status: "reject", reason: `Table header has ${plain.length} characters; the limit is ${H.hardChars}. Use a short name.` };
  }
  return OK;
}

/** Lowercase, markers and punctuation removed, whitespace collapsed. */
function normalize(text: string): string[] {
  const plain = toPlain(text).toLowerCase();
  const cleaned = plain.replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
  return cleaned === "" ? [] : cleaned.split(" ");
}

function lcsLength(a: string[], b: string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Reject a derived label or cell that equals, starts, or reproduces at least 90 percent of a whole
 * source paragraph or list item longer than 25 words. Shorter sources are never protected.
 */
export function checkCopy(text: string, sourceTexts: readonly string[]): LimitResult {
  const K = EXTRACTION_LIMITS.copy;
  const cand = normalize(text);
  if (cand.length === 0) return OK;
  for (const source of sourceTexts) {
    const src = normalize(source);
    if (src.length <= K.minSourceWords) continue;
    const isPrefix = cand.length <= src.length && cand.every((w, i) => w === src[i]);
    const copied = lcsLength(cand, src) / src.length >= K.nearCopyRatio;
    if (copied || (isPrefix && cand.length >= K.minPrefixWords)) {
      return {
        status: "reject",
        reason: "This repeats a source paragraph or list item. Summarise it in your own short words instead of copying it.",
      };
    }
  }
  return OK;
}
