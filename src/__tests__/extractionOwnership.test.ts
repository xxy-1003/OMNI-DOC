// T5.8: ownership and extraction tests that replace the old conversion tests
// (referenceConverter, the coverage property and conversionDistinctness).
// The rule extractors give each view its own blocks, with short labels, never pasted source text.
// **Validates: Requirements NR14.3, NR2.1, NR2.2, NR2.3, NR2.4, NR6.2, NR6.3, NR6.4, NR6.10, NR3.9**
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { validateModeConformance } from "@shared/assistant/conformance";
import { toPlainText } from "@shared/assistant/extractHelpers";
import { checkCell, checkCopy, checkLabel } from "@shared/assistant/limits";
import { blocksForView, ownerOf, visibleBlocksForView } from "@shared/document/ownership";
import type { OwnerView } from "@shared/document/ownership";

import { applyChangeSet } from "../core/document/changeSet";
import type { ContentBlock, OmniDocument } from "../core/document/types";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import type { ExtractionResult } from "../core/views/extract/types";

const root = path.resolve(__dirname, "..", "..");
const fixture = (name: string) =>
  JSON.parse(readFileSync(path.join(root, "fixtures", "sandbox", name), "utf8")) as OmniDocument;

const EXTRACTORS: { view: "mindmap" | "flowchart" | "grid"; run: (d: OmniDocument) => ExtractionResult }[] = [
  { view: "mindmap", run: extractMindMap },
  { view: "flowchart", run: extractFlowchart },
  { view: "grid", run: extractGrid },
];

const added = (r: ExtractionResult): ContentBlock[] =>
  r.changeSet.operations.flatMap((o) => (o.op === "addBlock" ? [o.block as unknown as ContentBlock] : []));

/** Text a source block holds, one entry per paragraph, heading or list item. */
function sourceTexts(doc: OmniDocument): string[] {
  return doc.blocks.flatMap((b) => {
    if (b.type === "list") return (b.content as string[]).map(toPlainText);
    if (b.type === "paragraph" || b.type === "heading") return [toPlainText(b.content as string)];
    return [];
  });
}

/** Every label or cell a derived block shows. */
function shownTexts(block: ContentBlock): string[] {
  if (block.type === "table") {
    const t = block.content as { columns: string[]; rows: string[][] };
    return t.rows.flat();
  }
  return [String(block.content)];
}

const DOCS = ["cybersecurity.json", "ai-education.json"];

describe.each(DOCS)("extractors on %s", (name) => {
  const doc = fixture(name);
  const results = EXTRACTORS.map((e) => ({ ...e, result: e.run(doc) }));

  it("each extractor adds only blocks its own view owns", () => {
    for (const { view, result } of results) {
      for (const b of added(result)) expect(ownerOf(b.type)).toBe(view);
    }
  });

  it("block types differ by view: no type appears in two extractor outputs", () => {
    const typeSets = results.map(({ result }) => new Set(added(result).map((b) => b.type)));
    for (let i = 0; i < typeSets.length; i++) {
      for (let j = i + 1; j < typeSets.length; j++) {
        for (const t of typeSets[i]) expect(typeSets[j].has(t)).toBe(false);
      }
    }
  });

  it("each view shows only its own blocks after all three extractions are applied", () => {
    let current = doc;
    for (const { result } of results) {
      const out = applyChangeSet(current, result.changeSet);
      if (!out.ok) throw new Error(JSON.stringify(out.error));
      current = out.document;
    }
    const sourceIds = new Set(doc.blocks.map((b) => b.id));
    for (const view of ["text", "grid", "mindmap", "flowchart"] as OwnerView[]) {
      for (const b of blocksForView(current, view)) expect(ownerOf(b.type)).toBe(view);
      for (const b of visibleBlocksForView(current, view)) {
        // The only block shown outside its owner is a table in Text, as a read-only preview.
        if (ownerOf(b.type) !== view) expect([view, b.type]).toEqual(["text", "table"]);
      }
    }
    // Text owns no derived block, and the source blocks are all still there and unchanged.
    for (const b of blocksForView(current, "text")) expect(sourceIds.has(b.id)).toBe(true);
    for (const b of doc.blocks) expect(current.blocks.find((x) => x.id === b.id)).toEqual(b);
  });

  it("each output passes its own view's conformance rules", () => {
    for (const { view, result } of results) {
      if (result.empty) continue;
      const out = applyChangeSet(doc, result.changeSet);
      if (!out.ok) throw new Error(JSON.stringify(out.error));
      expect(validateModeConformance(result.changeSet, view, out.document, { tabular: view === "grid" })).toEqual({ ok: true });
    }
  });

  it("labels and cells are not copies: they pass checkCopy and checkLabel/checkCell", () => {
    const sources = sourceTexts(doc);
    for (const { result } of results) {
      for (const b of added(result)) {
        for (const text of shownTexts(b)) {
          expect(checkCopy(text, sources).status).not.toBe("reject");
          const verdict = b.type === "table" ? checkCell(text) : checkLabel(text);
          expect(verdict.status).not.toBe("reject");
        }
      }
    }
  });

  it("derived text is shorter than the source it comes from", () => {
    const sources = sourceTexts(doc);
    const sourceChars = sources.reduce((n, s) => n + s.length, 0);
    for (const { result } of results) {
      const shown = added(result).flatMap(shownTexts).map(toPlainText);
      expect(shown.reduce((n, s) => n + s.length, 0)).toBeLessThan(sourceChars);
      // No label equals a whole source paragraph or list item that is longer than 25 words.
      for (const text of shown) {
        const long = sources.filter((s) => s.split(/\s+/).length > 25);
        expect(long).not.toContain(text);
      }
    }
  });
});

describe("extractors with long source text", () => {
  const long =
    "Organisations that train staff to recognise phishing messages see far fewer successful attacks because employees learn to check the sender, the link target and the tone of every unexpected request before acting on it.";
  const doc: OmniDocument = {
    id: "d",
    title: "Security",
    schemaVersion: 1,
    createdAt: "x",
    updatedAt: "x",
    blocks: [
      { id: "h", type: "heading", content: "Training", level: 1 },
      { id: "p", type: "paragraph", content: long },
      { id: "l", type: "list", content: [`Phishing: attackers send convincing messages that pretend to come from a bank or a colleague and ask the reader to click a link, open an attachment or share a password, so every unexpected request needs a second check`, "Patching: install updates promptly to close known holes."] },
    ],
    relationships: [],
    views: {},
  } as OmniDocument;

  it("no derived block holds a long source text whole", () => {
    const sources = sourceTexts(doc);
    for (const { run } of EXTRACTORS) {
      for (const b of added(run(doc))) {
        for (const text of shownTexts(b)) {
          expect(checkCopy(text, sources).status, `${b.type}: ${text}`).not.toBe("reject");
        }
      }
    }
  });

  it("checkCopy rejects a pasted source paragraph and accepts a short label", () => {
    expect(checkCopy(long, [long]).status).toBe("reject");
    expect(checkCopy("Phishing training", [long]).status).toBe("ok");
  });
});

describe("conversion coverage is not an acceptance rule (NR3.9)", () => {
  const skip = new Set([path.join("shared", "assistant", "coverage.ts")]);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === "__tests__" || entry === "data") continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) files.push(full);
    }
  };
  for (const dir of ["src", "shared", path.join("server", "src")]) walk(path.join(root, dir));

  it("no pipeline or application code calls checkConversionCoverage", () => {
    expect(files.length).toBeGreaterThan(20);
    const users = files
      .filter((f) => !skip.has(path.relative(root, f)))
      .filter((f) => readFileSync(f, "utf8").includes("checkConversionCoverage"))
      .map((f) => path.relative(root, f));
    expect(users).toEqual([]);
  });
});
