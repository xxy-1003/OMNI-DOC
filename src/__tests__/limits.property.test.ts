// Feature: multi-view-ai-sync-formatting, Property 14
// Property 14: check* verdicts follow EXTRACTION_LIMITS on plain text; inline markers do not
// change them; Text and authored blocks are never limited.
// **Validates: Requirements NR6.10, NR6.11, NR6.12, NR6.13, NR6.14, NR14.8**
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { EXTRACTION_LIMITS, appliesTo, countSentences, checkCell, checkHeader, checkLabel } from "../../shared/assistant/limits";

const RUNS = { numRuns: 200 };

type Verdict = "ok" | "warn" | "reject";

// Local copy of the abbreviation list in shared/assistant/limits.ts. countSentences does not
// count a sentence at "<abbr>.", so generated words must never equal one of these (the test
// oracle counts a sentence at every generated '.').
const ABBREVIATIONS = [
  "e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "no", "fig",
  "approx", "inc", "ltd", "co", "cf", "al",
];
const word = fc
  .stringMatching(/^[a-z]{1,12}$/)
  .filter((w) => !ABBREVIATIONS.includes(w.toLowerCase()));
const wrapper = fc.constantFrom("", "", "**", "*");
/** Wrap a plain word in an inline marker pair (or none). */
const mark = (w: string, m: string) => `${m}${w}${m}`;

/** Words plus a parallel marker choice per word. */
const markedWords = (min: number, max: number) =>
  fc.array(fc.tuple(word, wrapper), { minLength: min, maxLength: max });

const plainOf = (ws: [string, string][]) => ws.map(([w]) => w).join(" ");
const markedOf = (ws: [string, string][]) => ws.map(([w, m]) => mark(w, m)).join(" ");

function expectedLabel(plain: string): Verdict {
  const L = EXTRACTION_LIMITS.label;
  const n = plain.split(" ").length;
  if (n > L.hardWords || plain.length > L.hardChars) return "reject";
  return n > L.targetWords ? "warn" : "ok";
}

function expectedCell(plain: string, sentences: number): Verdict {
  const C = EXTRACTION_LIMITS.cell;
  if (plain.length > C.hardChars || sentences > C.hardSentences) return "reject";
  return plain.length > C.targetChars ? "warn" : "ok";
}

function expectedHeader(plain: string): Verdict {
  return plain.length > EXTRACTION_LIMITS.header.hardChars ? "reject" : "ok";
}

describe("Property 14: Limits verdicts follow the constants", () => {
  it("checkLabel matches the expected verdict, with or without markers", () => {
    fc.assert(
      fc.property(markedWords(1, 40), (ws) => {
        const expected = expectedLabel(plainOf(ws));
        expect(checkLabel(plainOf(ws)).status).toBe(expected);
        expect(checkLabel(markedOf(ws)).status).toBe(expected);
      }),
      RUNS,
    );
  });

  it("checkLabel hard character limit applies to few long words", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 260 }), wrapper, (len, m) => {
        const plain = "a".repeat(len);
        const expected = expectedLabel(plain);
        expect(checkLabel(mark(plain, m)).status).toBe(expected);
      }),
      RUNS,
    );
  });

  it("checkCell matches the expected verdict, with or without markers", () => {
    const sentence = markedWords(1, 14);
    fc.assert(
      fc.property(fc.array(sentence, { minLength: 1, maxLength: 6 }), (sentences) => {
        const plain = sentences.map((s) => `${plainOf(s)}.`).join(" ");
        const marked = sentences.map((s) => `${markedOf(s)}.`).join(" ");
        const expected = expectedCell(plain, sentences.length);
        expect(checkCell(plain).status).toBe(expected);
        expect(checkCell(marked).status).toBe(expected);
      }),
      RUNS,
    );
  });

  it("an abbreviation does not end a sentence (example)", () => {
    expect(countSentences("See Dr. Smith")).toBe(1);
  });

  it("checkHeader matches the expected verdict, with or without markers", () => {
    fc.assert(
      fc.property(markedWords(1, 14), (ws) => {
        const expected = expectedHeader(plainOf(ws));
        expect(checkHeader(plainOf(ws)).status).toBe(expected);
        expect(checkHeader(markedOf(ws)).status).toBe(expected);
      }),
      RUNS,
    );
  });

  it("warn carries a message and reject carries a reason", () => {
    fc.assert(
      fc.property(markedWords(1, 40), (ws) => {
        const r = checkLabel(markedOf(ws));
        if (r.status === "warn") expect(r.message.length).toBeGreaterThan(0);
        if (r.status === "reject") expect(r.reason.length).toBeGreaterThan(0);
      }),
      RUNS,
    );
  });

  it("limits apply only to derived blocks that Text does not own", () => {
    const types = ["heading", "paragraph", "list", "table", "concept", "node", "callout"] as const;
    const textOwned = new Set<string>(["heading", "paragraph", "list"]);
    fc.assert(
      fc.property(fc.constantFrom(...types), fc.boolean(), (type, hasOrigin) => {
        const block = hasOrigin ? { type, origin: { kind: "derived" } } : { type };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const actual = appliesTo(block as any);
        expect(actual).toBe(hasOrigin && !textOwned.has(type));
      }),
      RUNS,
    );
  });
});
