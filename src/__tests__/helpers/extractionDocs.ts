/**
 * Shared test data for the extractor property tests (P12 extractor half, P15).
 * Fixtures come from the repo `fixtures/sandbox` folder only. Never server data.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import type { ContentBlock, OmniDocument } from "@shared/document/types";
import { extractFlowchart } from "../../core/views/extract/flowchart";
import { extractGrid } from "../../core/views/extract/grid";
import { extractMindMap } from "../../core/views/extract/mindmap";
import type { ExtractionResult } from "../../core/views/extract/types";

const dir = path.resolve(__dirname, "..", "..", "..", "fixtures", "sandbox");

export function loadFixtures(): { name: string; doc: OmniDocument }[] {
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()
    .map((name) => ({ name, doc: JSON.parse(readFileSync(path.join(dir, name), "utf8")) as OmniDocument }));
}

export const EXTRACTORS: { name: string; run: (doc: OmniDocument) => ExtractionResult }[] = [
  { name: "mindmap", run: extractMindMap },
  { name: "flowchart", run: extractFlowchart },
  { name: "grid", run: extractGrid },
];

const T0 = "2026-01-01T00:00:00.000Z";

// Words with no process cue and no sequence word.
const INFO_WORDS = ["tea", "leaf", "garden", "river", "stone", "market", "season", "colour", "flavour", "region", "history", "culture", "farm", "mountain"];
const CUE_WORDS = ["first", "then", "next", "after", "finally", "before", "once", "boil", "pour", "check", "open", "add", "wait", "send"];
const ALL_WORDS = [...INFO_WORDS, ...CUE_WORDS, "if", "otherwise", "because", "and", "of", "the"];

const phrase = (words: readonly string[], min: number, max: number) =>
  fc.array(fc.constantFrom(...words), { minLength: min, maxLength: max }).map((w) => w.join(" "));

const INFO_HEADINGS = ["Overview", "History of tea", "Regions", "Flavour notes", "Culture"];
const ANY_HEADINGS = [...INFO_HEADINGS, "Steps to brew", "How to serve", "Workflow", "Checklist"];

function blockOf(id: number, rest: Omit<ContentBlock, "id">): ContentBlock {
  return { id: `b${id}`, ...rest } as ContentBlock;
}

/** A text with optional bold spans. */
const richText = (words: readonly string[], min: number, max: number) =>
  fc
    .tuple(phrase(words, min, max), fc.option(phrase(words, 1, 3), { nil: undefined }))
    .map(([t, bold]) => (bold ? `${t} **${bold}** ${t}` : t));

const itemArb = (words: readonly string[], min: number, max: number) =>
  fc.oneof(
    richText(words, min, max),
    fc.tuple(phrase(words, 1, 3), phrase(words, min, max)).map(([t, d]) => `**${t}**: ${d}`),
    fc.tuple(phrase(words, 1, 3), phrase(words, min, max)).map(([t, d]) => `${t} - ${d}`),
  );

type Spec = { words: readonly string[]; headings: readonly string[]; decisions: boolean };

function blocksArb(spec: Spec): fc.Arbitrary<ContentBlock[]> {
  const heading = fc.tuple(fc.constantFrom(...spec.headings), fc.integer({ min: 1, max: 3 }));
  const paragraph = richText(spec.words, 1, 40);
  const longItem = phrase(spec.words, 26, 45);
  const listItems = fc.array(fc.oneof(itemArb(spec.words, 1, 8), itemArb(spec.words, 1, 30), longItem), { minLength: 0, maxLength: 7 });
  const decisionItem = fc
    .tuple(phrase(spec.words, 1, 4), phrase(spec.words, 1, 4), phrase(spec.words, 1, 4))
    .map(([c, y, n]) => `If ${c}, ${y}; otherwise ${n}.`);
  const items = spec.decisions ? fc.array(fc.oneof(itemArb(spec.words, 1, 8), decisionItem), { maxLength: 6 }) : listItems;
  const piece = fc.oneof(
    heading.map(([h, level]) => ({ type: "heading" as const, content: h, level })),
    paragraph.map((content) => ({ type: "paragraph" as const, content })),
    fc.tuple(items, fc.boolean()).map(([content, ordered]) => ({ type: "list" as const, content, ordered })),
    fc.tuple(items).map(([content]) => ({ type: "list" as const, content: content.join("\n") })),
  );
  return fc.array(piece, { minLength: 0, maxLength: 9 }).map((ps) => ps.map((p, i) => blockOf(i, p as Omit<ContentBlock, "id">)));
}

function docArb(spec: Spec): fc.Arbitrary<OmniDocument> {
  return fc.tuple(phrase(spec.words, 1, 4), blocksArb(spec)).map(
    ([title, blocks]) =>
      ({
        id: "gen-doc",
        title,
        schemaVersion: 1,
        createdAt: T0,
        updatedAt: T0,
        blocks,
        relationships: [],
        views: {},
      }) as OmniDocument,
  );
}

/** Headings, paragraphs with bold spans, lists with and without term/description. */
export const generatedDocArb: fc.Arbitrary<OmniDocument> = docArb({
  words: ALL_WORDS,
  headings: ANY_HEADINGS,
  decisions: false,
});

/** Same, with "If X, do Y; otherwise Z" items so decisions are exercised. */
export const decisionDocArb: fc.Arbitrary<OmniDocument> = docArb({
  words: ALL_WORDS,
  headings: ANY_HEADINGS,
  decisions: true,
});

/**
 * Informational notes: no process-cue heading, no sequence word anywhere, no ordered list, no
 * "If ..., otherwise ..." item.
 */
export const informationalDocArb: fc.Arbitrary<OmniDocument> = docArb({
  words: INFO_WORDS,
  headings: INFO_HEADINGS,
  decisions: false,
}).map((d) => ({ ...d, blocks: d.blocks.map((b) => (b.type === "list" ? { ...b, ordered: false } : b)) }) as OmniDocument);
