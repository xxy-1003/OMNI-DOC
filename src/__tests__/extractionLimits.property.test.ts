/**
 * T5.14: property test for the rule extractors (NR6.1, NR6.2, NR6.3, NR6.5, NR6.6).
 *
 * Feature: multi-view-ai-sync-formatting, Property 15: Extractors respect the limits and support rules.
 *
 * Inputs: every document in the repo `fixtures/sandbox` folder, plus generated documents. No server
 * data, no port, no model.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document/types";
import type { Operation } from "@shared/assistant/changeSet";
import { wordsMissingFrom, toPlainText } from "@shared/assistant/extractHelpers";
import { checkCell, checkCopy, checkHeader, checkLabel } from "@shared/assistant/limits";
import { applyChangeSet } from "../core/document/changeSet";
import { sourceItems } from "../core/views/linkStatus";
import {
  EXTRACTORS,
  decisionDocArb,
  generatedDocArb,
  informationalDocArb,
  loadFixtures,
} from "./helpers/extractionDocs";
import { extractFlowchart } from "../core/views/extract/flowchart";

const RUNS = { numRuns: 100 };

type AddedBlock = Extract<Operation, { op: "addBlock" }>["block"];

/** Every text inside a content value (string, string list, or table cells). */
function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (Array.isArray(content)) return content.flatMap(textsOf);
  return [];
}

/** Source texts a derived block cites. Block refs resolve to the cited block's current text. */
function citedTexts(doc: OmniDocument, block: AddedBlock): { support: string[]; copy: string[] } {
  const support: string[] = [];
  const copy: string[] = [];
  for (const ref of block.origin?.refs ?? []) {
    if (ref.kind === "title") {
      support.push(doc.title);
    } else if (ref.kind === "block") {
      const src = doc.blocks.find((b) => b.id === ref.blockId);
      if (!src) continue;
      const items = sourceItems(src);
      support.push(...items);
      if (src.type !== "heading") copy.push(...items);
    } else {
      support.push(ref.text);
      copy.push(ref.text);
    }
  }
  return { support, copy };
}

function tableParts(content: unknown): { title?: string; columns: string[]; rows: string[][] } {
  const c = content as { title?: string; columns?: string[]; rows?: string[][] };
  return { title: c.title, columns: c.columns ?? [], rows: c.rows ?? [] };
}

/** All P15 checks for one extractor result on one document. */
function checkResult(doc: OmniDocument, run: (d: OmniDocument) => ReturnType<typeof extractFlowchart>): void {
  const before = structuredClone(doc);
  const result = run(doc);
  expect(doc).toEqual(before); // the extractor never mutates its input

  const ops = result.changeSet.operations;
  const blocks = ops.flatMap((o) => (o.op === "addBlock" ? [o.block] : []));
  const rels = ops.flatMap((o) => (o.op === "addRelationship" ? [o.relationship] : []));
  expect(ops.every((o) => o.op === "addBlock" || o.op === "addRelationship")).toBe(true);

  for (const block of blocks) {
    const { support, copy } = citedTexts(doc, block);
    expect(block.origin?.method).toBe("rule");
    if (block.type === "table") {
      const { title, columns, rows } = tableParts(block.content);
      for (const h of columns) expect(checkHeader(h).status, `header ${h}`).not.toBe("reject");
      if (title !== undefined) {
        expect(checkHeader(title).status, `title ${title}`).not.toBe("reject");
        // The table title is the nearest earlier heading, not a cited source.
        const headings = doc.blocks.filter((b) => b.type === "heading").flatMap((b) => textsOf(b.content));
        expect(wordsMissingFrom(title, headings), `title ${title}`).toEqual([]);
      }
      for (const cell of rows.flat()) {
        expect(checkCell(cell).status, `cell ${cell}`).not.toBe("reject");
        expect(checkCopy(cell, copy).status, `copy ${cell}`).not.toBe("reject");
        expect(wordsMissingFrom(cell, support), `cell ${cell}`).toEqual([]);
      }
    } else {
      const text = textsOf(block.content).join(" ");
      expect(checkLabel(text).status, `label ${text}`).not.toBe("reject");
      expect(checkCopy(text, copy).status, `copy ${text}`).not.toBe("reject");
      expect(wordsMissingFrom(text, support), `label ${text}`).toEqual([]);
    }
  }

  // Branch labels come from the decision's cited source.
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const rel of rels) {
    if (rel.label === undefined) continue;
    const from = byId.get(rel.sourceBlockId);
    if (!from) continue;
    expect(checkLabel(rel.label).status, `rel label ${rel.label}`).not.toBe("reject");
    expect(wordsMissingFrom(rel.label, citedTexts(doc, from).support), `rel label ${rel.label}`).toEqual([]);
  }

  // The Change_Set applies cleanly and leaves every source as it was.
  const applied = applyChangeSet(doc, result.changeSet);
  expect(applied.ok, JSON.stringify(applied.ok ? "" : applied.error)).toBe(true);
  if (!applied.ok) return;
  const next = new Map(applied.document.blocks.map((b) => [b.id, b]));
  for (const original of before.blocks) expect(next.get(original.id)).toEqual(original);
  expect(applied.document.relationships.slice(0, before.relationships.length)).toEqual(before.relationships);
  expect(applied.document.title).toBe(before.title);
  expect(applied.document.blocks).toHaveLength(before.blocks.length + blocks.length);
  expect(applied.document.relationships).toHaveLength(before.relationships.length + rels.length);
}

// Feature: multi-view-ai-sync-formatting, Property 15
describe("Property 15: extractors on the sandbox fixtures", () => {
  const fixtures = loadFixtures();
  it("reads the fixture folder", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });
  for (const { name, doc } of fixtures) {
    for (const { name: view, run } of EXTRACTORS) {
      it(`${view} output for ${name} passes limits, support and apply checks`, () => {
        /** **Validates: Requirements 6.1, 6.2, 6.3, 6.5, 6.6** */
        checkResult(doc, run);
      });
    }
  }
});

describe("Property 15: extractors on generated documents", () => {
  for (const { name: view, run } of EXTRACTORS) {
    it(`${view} output passes limits, support and apply checks`, () => {
      /** **Validates: Requirements 6.1, 6.2, 6.3, 6.5, 6.6** */
      fc.assert(fc.property(fc.oneof(generatedDocArb, decisionDocArb), (doc) => checkResult(doc, run)), RUNS);
    });
  }

  it("an informational document yields no flowchart blocks", () => {
    /** **Validates: Requirements 6.3** */
    fc.assert(
      fc.property(informationalDocArb, (doc) => {
        const result = extractFlowchart(doc);
        expect(result.changeSet.operations).toEqual([]);
        expect(result.empty).toBeDefined();
      }),
      RUNS,
    );
  });

  it("a decision is created only for an item that states both outcomes", () => {
    /** **Validates: Requirements 6.6** */
    fc.assert(
      fc.property(fc.oneof(generatedDocArb, decisionDocArb), (doc) => {
        const blocks = extractFlowchart(doc).changeSet.operations.flatMap((o) => (o.op === "addBlock" ? [o.block] : []));
        for (const b of blocks.filter((x) => x.type === "decision")) {
          const text = toPlainText(b.origin?.refs[0] && "text" in b.origin.refs[0] ? b.origin.refs[0].text : "");
          expect(/^if\b/i.test(text) && /\b(otherwise|or else|else|if not)\b/i.test(text), text).toBe(true);
        }
      }),
      RUNS,
    );
  });
});
