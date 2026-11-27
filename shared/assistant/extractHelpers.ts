/**
 * Shared helpers for extractors and the support validator (design §7, §6.5; NR6.10, NR6.14).
 *
 * Pure: no I/O, no clock, no React. Every numeric limit comes from `EXTRACTION_LIMITS`; this file
 * declares none. Measurement is on plain text from `toPlain()` (markers removed).
 *
 * Contents: plain-text stripping, `deriveLabel`, `splitTermDescription`, `hashText`, and word
 * helpers for support checks ("adds no word that is absent from the source").
 */
import { toPlain } from "../format/inline";
import { EXTRACTION_LIMITS } from "./limits";

// ---------------------------------------------------------------------------------------------
// Plain-text stripping
// ---------------------------------------------------------------------------------------------

// Block-level Markdown at the start of a line: heading, quote, bullet, ordered item, task box.
const BLOCK_PREFIXES: RegExp[] = [
  /^#{1,6}(?:\s+|$)/,
  /^>\s*/,
  /^[-*+](?:\s+|$)/,
  /^\d+[.)](?:\s+|$)/,
  /^\[[ xX]\]\s+/,
];

/** Remove leading block-level Markdown ("# ", "- ", "* ", "1. ", "> ", "[ ] ") and a closing "#" run. */
export function stripBlockMarkdown(line: string): string {
  let s = line.trim();
  for (let guard = 0; guard < 20; guard++) {
    let changed = false;
    for (const re of BLOCK_PREFIXES) {
      const next = s.replace(re, "");
      if (next !== s) {
        s = next.trimStart();
        changed = true;
      }
    }
    if (!changed) break;
  }
  return s.replace(/\s+#+\s*$/, "").trim();
}

/**
 * Plain text of a stored string: block-level Markdown removed per line, inline markers removed,
 * lines joined with one space, whitespace collapsed.
 */
export function toPlainText(text: string): string {
  const joined = text
    .split(/\r?\n/)
    .map(stripBlockMarkdown)
    .filter((l) => l !== "")
    .join(" ");
  return toPlain(joined).replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------------------------
// Words and normalization
// ---------------------------------------------------------------------------------------------

/** Whitespace-separated words of a plain string (no empty entries). */
export function splitWords(plain: string): string[] {
  const t = plain.trim();
  return t === "" ? [] : t.split(/\s+/);
}

/** Lowercase and strip everything but letters and digits (inner apostrophes and hyphens removed). */
export function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Normalized words of any stored text: markers stripped, lowercase, punctuation-only words dropped. */
export function normalizedWords(text: string): string[] {
  return splitWords(toPlainText(text))
    .map(normalizeWord)
    .filter((w) => w !== "");
}

/** Normalized text: `normalizedWords` joined by one space. */
export function normalizeText(text: string): string {
  return normalizedWords(text).join(" ");
}

/** True when every word of `candidate` appears in `source` in the same order (gaps allowed). */
export function isWordSubsequence(candidate: string, source: string): boolean {
  const c = normalizedWords(candidate);
  const s = normalizedWords(source);
  let i = 0;
  for (const w of s) {
    if (i < c.length && c[i] === w) i++;
  }
  return i === c.length;
}

/** Words of `candidate` (normalized, de-duplicated) that appear in none of the sources. */
export function wordsMissingFrom(candidate: string, sources: readonly string[]): string[] {
  const known = new Set<string>();
  for (const s of sources) for (const w of normalizedWords(s)) known.add(w);
  const missing: string[] = [];
  for (const w of normalizedWords(candidate)) {
    if (!known.has(w) && !missing.includes(w)) missing.push(w);
  }
  return missing;
}

// ---------------------------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------------------------

const ABBREVIATIONS = [
  "e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "no", "fig",
  "approx", "inc", "ltd", "co", "cf", "al",
];
const ABBR_RE = new RegExp(`\\b(${ABBREVIATIONS.map((a) => a.replace(/\./g, "\\.")).join("|")})\\.`, "gi");
const INITIAL_RE = /\b(\p{Lu})\.(?=\s+\p{Lu})/gu;
const DOT = "\u0001";

/**
 * Split plain text into sentences. A sentence ends at `.`, `!` or `?` followed by whitespace or
 * the end. Decimals, common abbreviations and single-letter initials do not end one. The
 * punctuation stays on the sentence. Concatenating the results with single spaces gives the
 * input (whitespace collapsed).
 */
export function splitSentences(plain: string): string[] {
  const text = plain.replace(/\s+/g, " ").trim();
  if (text === "") return [];
  const masked = text.replace(ABBR_RE, (m) => m.slice(0, -1) + DOT).replace(INITIAL_RE, (m) => m.slice(0, -1) + DOT);
  const out: string[] = [];
  let start = 0;
  const re = /[.!?]+(?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const end = m.index + m[0].length;
    out.push(text.slice(start, end).trim());
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest !== "") out.push(rest);
  return out.filter((s) => s !== "");
}

// ---------------------------------------------------------------------------------------------
// deriveLabel
// ---------------------------------------------------------------------------------------------

export interface DeriveLabelOptions {
  /** Word budget. Default: the label target. Clamped to the label hard limit. */
  maxWords?: number;
  /** Character budget. Default and ceiling: the label hard limit. */
  maxChars?: number;
}

export interface DerivedLabel {
  /** Plain text. Never contains a word that is absent from the source. */
  label: string;
  /** True when words were dropped. A cut label must not be pushed back to Text (§8.4). */
  cut: boolean;
}

// Words that must not end a shortened label ("... and", "... of the").
const DANGLING = new Set([
  "a", "an", "the", "of", "to", "in", "on", "at", "by", "for", "with", "from", "and", "or", "but",
  "that", "which", "who", "whom", "whose", "as", "if", "than", "then", "so", "is", "are", "was",
  "were", "be", "been", "into", "onto", "about", "because", "while", "when", "whether",
]);
const TRAILING_PUNCT = /[\s,;:\-–—([{"'“‘]+$/u;
const CLAUSE_BREAK = /[,;:]$|[—–]$/;

function trimEnd(words: string[]): string[] {
  const w = [...words];
  while (w.length > 1) {
    const last = w[w.length - 1].replace(TRAILING_PUNCT, "");
    if (last === "" || DANGLING.has(normalizeWord(last))) w.pop();
    else break;
  }
  if (w.length > 0) w[w.length - 1] = w[w.length - 1].replace(TRAILING_PUNCT, "");
  return w;
}

function fits(words: string[], maxWords: number, maxChars: number): boolean {
  return words.length <= maxWords && words.join(" ").length <= maxChars;
}

/**
 * A deterministic, shortened plain-text label.
 *
 * 1. Plain text: block Markdown and inline markers removed.
 * 2. A source within the budget is returned unchanged (`cut: false`), so the function is
 *    idempotent on its own output.
 * 3. Otherwise: the first sentence when it fits; else the longest prefix that ends at a clause
 *    boundary (`,` `;` `:` dash); else the longest word prefix. A cut never ends on a dangling
 *    word such as "and" or "of", and never adds a word.
 *
 * The result obeys `EXTRACTION_LIMITS.label` hard limits whatever the options say.
 */
export function deriveLabel(text: string, opts: DeriveLabelOptions = {}): DerivedLabel {
  const L = EXTRACTION_LIMITS.label;
  const maxWords = Math.max(1, Math.min(opts.maxWords ?? L.targetWords, L.hardWords));
  const maxChars = Math.max(1, Math.min(opts.maxChars ?? L.hardChars, L.hardChars));

  const plain = toPlainText(text);
  const words = splitWords(plain);
  if (fits(words, maxWords, maxChars)) return { label: plain, cut: false };

  // Largest prefix of `ws` within the budget.
  const prefixWithin = (ws: string[]): string[] => {
    let n = Math.min(ws.length, maxWords);
    while (n > 1 && ws.slice(0, n).join(" ").length > maxChars) n--;
    return ws.slice(0, n);
  };

  // First sentence, when it fits whole.
  const first = splitSentences(plain)[0] ?? plain;
  const firstWords = splitWords(first);
  if (firstWords.length < words.length && fits(firstWords, maxWords, maxChars)) {
    const w = trimEnd(firstWords.map((x, i) => (i === firstWords.length - 1 ? x.replace(/[.!?]+$/, "") : x)));
    if (w.length > 0 && w.join(" ") !== "") return { label: w.join(" "), cut: true };
  }

  const head = prefixWithin(words);
  // Longest clause-boundary prefix of at least 3 words (or at least half of the head).
  const minClause = Math.min(3, head.length);
  for (let n = head.length; n >= minClause; n--) {
    if (CLAUSE_BREAK.test(head[n - 1])) {
      const w = trimEnd(head.slice(0, n));
      if (w.length > 0) return { label: w.join(" "), cut: true };
    }
  }

  const w = trimEnd(head);
  let label = w.join(" ");
  if (label.length > maxChars) label = label.slice(0, maxChars).trimEnd(); // one very long word
  return { label, cut: true };
}

// ---------------------------------------------------------------------------------------------
// Term and description
// ---------------------------------------------------------------------------------------------

export interface TermDescription {
  /** Plain term text. */
  term: string;
  /** Plain description text, never empty. */
  description: string;
  /** The delimiter as it should be written back: ": ", " - ", " – " or " — ". */
  delimiter: string;
}

const DELIMITERS = [": ", " - ", " – ", " — "] as const;

/**
 * Split an item into term and description on the first usable delimiter.
 *
 * Rules: the delimiter is ":" followed by a space, or a dash with a space on each side (so "10:30",
 * "http://x" and "well-known" never split). The term is non-empty, has a letter or digit, and is
 * at most the table header limit in characters. The description is non-empty. Returns null when no
 * delimiter qualifies. Works on plain text, so "**Term**: text" and "**Term:** text" both split.
 */
export function splitTermDescription(text: string): TermDescription | null {
  const plain = toPlainText(text);
  const maxTerm = EXTRACTION_LIMITS.header.hardChars;
  const found: { index: number; delimiter: string }[] = [];
  for (const d of DELIMITERS) {
    const index = plain.indexOf(d);
    if (index >= 0) found.push({ index, delimiter: d });
  }
  found.sort((a, b) => a.index - b.index);
  for (const { index, delimiter } of found) {
    const term = plain.slice(0, index).trim();
    const description = plain.slice(index + delimiter.length).trim();
    if (term === "" || description === "") continue;
    if (!/[\p{L}\p{N}]/u.test(term) || term.length > maxTerm) continue;
    if (!/[\p{L}\p{N}]/u.test(description)) continue;
    return { term, description, delimiter };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------------------------

/**
 * Deterministic content hash of a string. Same algorithm and format as `hashValue` in
 * `src/core/document/hash.ts` for a string value (that module lives under `src/`, which `shared/`
 * must not import), so `hashText(s) === hashValue(s)`. Not cryptographic.
 */
export function hashText(text: string): string {
  const json = JSON.stringify(text);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${json.length}-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)}`;
}
