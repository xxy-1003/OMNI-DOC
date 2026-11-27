// Task T5.2: rule-based Mind Map extractor (design §7; NR6.2, NR3.7). Fixtures only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant/changeSet";
import { validateModeConformance } from "@shared/assistant/conformance";
import { EXTRACTION_LIMITS, checkLabel } from "@shared/assistant/limits";
import { findCrossOwnerRelationships } from "@shared/document/relationshipRules";
import { OmniDocumentSchema } from "@shared/document/schema";
import { applyChangeSet } from "../core/document/changeSet";
import type { ContentBlock, OmniDocument } from "../core/document/types";
import { extractMindMap } from "../core/views/extract/mindmap";
import { linkStatus } from "../core/views/linkStatus";

function fixture(name: string): OmniDocument {
  const raw = readFileSync(resolve(__dirname, `../../fixtures/sandbox/${name}.json`), "utf8");
  return OmniDocumentSchema.parse(JSON.parse(raw));
}

function doc(blocks: ContentBlock[], title = "Sample Title"): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "d1",
    title,
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks,
    relationships: [],
    views: {},
  });
}

const h = (id: string, content: string, level?: 1 | 2 | 3): ContentBlock => ({ id, type: "heading", content, ...(level ? { level } : {}) });
const p = (id: string, content: string): ContentBlock => ({ id, type: "paragraph", content });
const l = (id: string, content: string[]): ContentBlock => ({ id, type: "list", content });

function apply(d: OmniDocument, cs: ChangeSet): OmniDocument {
  const r = applyChangeSet(d, cs);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.document;
}

function addedBlocks(cs: ChangeSet) {
  return cs.operations.flatMap((o) => (o.op === "addBlock" ? [o.block] : []));
}
function addedRels(cs: ChangeSet) {
  return cs.operations.flatMap((o) => (o.op === "addRelationship" ? [o.relationship] : []));
}
const labelOf = (cs: ChangeSet, id: string) => addedBlocks(cs).find((b) => b.id === id)?.content;

/** Every structural guarantee that holds for any extractor output. */
function expectSound(before: OmniDocument, cs: ChangeSet): OmniDocument {
  const blocks = addedBlocks(cs);
  for (const b of blocks) {
    expect(b.type).toBe("concept");
    expect(b.origin?.method).toBe("rule");
    expect(checkLabel(b.content as string).status).not.toBe("reject");
  }
  expect(cs.operations.every((o) => o.op === "addBlock" || o.op === "addRelationship")).toBe(true);
  expect(findCrossOwnerRelationships(before, cs.operations)).toEqual([]);
  const after = apply(before, cs);
  const conformance = validateModeConformance(cs, "mindmap", after);
  expect(conformance).toEqual({ ok: true });
  // Source blocks are unchanged and no relationship joins a derived block to its source.
  for (const b of before.blocks) expect(after.blocks.find((x) => x.id === b.id)).toEqual(b);
  const newIds = new Set(blocks.map((b) => b.id));
  const sourceIds = new Set(before.blocks.filter((b) => b.type !== "concept").map((b) => b.id));
  for (const r of addedRels(cs)) {
    expect(r.type).toBe("parent-child");
    expect(sourceIds.has(r.sourceBlockId) || sourceIds.has(r.targetBlockId)).toBe(false);
    expect(newIds.has(r.targetBlockId)).toBe(true);
  }
  for (const b of after.blocks.filter((x) => newIds.has(x.id))) expect(linkStatus(b, after)).toBe("in-sync");
  return after;
}

describe("extractMindMap on the sandbox fixtures", () => {
  it("AI-in-education: root, one branch, four term leaves; empty sections dropped", () => {
    const d = fixture("ai-education");
    const r = extractMindMap(d);
    expect(r.view).toBe("mindmap");
    expect(r.empty).toBeUndefined();
    const labels = addedBlocks(r.changeSet).map((b) => b.content);
    expect(labels).toEqual([
      "The Benefits of Artificial Intelligence in Education",
      "Key Benefits of AI in Education",
      "Personalized Learning",
      "Automated Administrative Tasks",
      "Intelligent Tutoring Systems",
      "Accessibility Improvements",
    ]);
    expect(r.stats).toEqual({ sourcesUsed: 3, blocksAdded: 6, relationshipsAdded: 5, dropped: 0 });
    expectSound(d, r.changeSet);
  });

  it("cybersecurity: three branches with their leaves; Introduction and Conclusion dropped", () => {
    const d = fixture("cybersecurity");
    const r = extractMindMap(d);
    const labels = addedBlocks(r.changeSet).map((b) => b.content as string);
    expect(labels).toContain("Key Cybersecurity Risks and Examples");
    expect(labels).toContain("Best Practices for Students");
    expect(labels).toContain("What to Do If Your Account Is Hacked");
    expect(labels).toContain("Phishing Scams");
    expect(labels).not.toContain("Introduction");
    expect(labels).not.toContain("Conclusion");
    expect(r.stats.blocksAdded).toBe(1 + 3 + 12);
    expect(r.stats.relationshipsAdded).toBe(15);
    expectSound(d, r.changeSet);
  });

  it("is deterministic and does not change the input", () => {
    const d = fixture("cybersecurity");
    const copy = JSON.parse(JSON.stringify(d));
    expect(extractMindMap(d)).toEqual(extractMindMap(d));
    expect(d).toEqual(copy);
  });
});

describe("extractMindMap rules", () => {
  it("heading levels give the hierarchy", () => {
    const d = doc([
      h("a", "Alpha", 1),
      h("b", "Beta", 2),
      l("lb", ["Leaf B"]),
      h("c", "Gamma", 3),
      l("lc", ["Leaf C"]),
      h("d", "Delta", 2),
      l("ld", ["Leaf D"]),
      h("e", "Epsilon", 1),
      l("le", ["Leaf E"]),
    ]);
    const r = extractMindMap(d);
    const blocks = addedBlocks(r.changeSet);
    const id = (label: string) => blocks.find((b) => b.content === label)?.id as string;
    const parentOf = (label: string) => {
      const rel = addedRels(r.changeSet).find((x) => x.targetBlockId === id(label));
      return rel ? labelOf(r.changeSet, rel.sourceBlockId) : undefined;
    };
    expect(parentOf("Alpha")).toBe("Sample Title");
    expect(parentOf("Beta")).toBe("Alpha");
    expect(parentOf("Gamma")).toBe("Beta");
    expect(parentOf("Delta")).toBe("Alpha");
    expect(parentOf("Epsilon")).toBe("Sample Title");
    expect(parentOf("Leaf C")).toBe("Gamma");
    expect(parentOf("Leaf D")).toBe("Delta");
    expectSound(d, r.changeSet);
  });

  it("drops headings with nothing under them, including a parent whose only child is empty", () => {
    const d = doc([h("a", "Empty one", 1), h("b", "Parent", 1), h("c", "Empty child", 2), h("d", "Real", 1), l("ld", ["X: y"])]);
    const labels = addedBlocks(extractMindMap(d).changeSet).map((b) => b.content);
    expect(labels).toEqual(["Sample Title", "Real", "X"]);
  });

  it("keeps headings when the document has no leaves at all", () => {
    const d = doc([h("a", "One", 1), h("b", "Two", 2)]);
    const r = extractMindMap(d);
    expect(addedBlocks(r.changeSet).map((b) => b.content)).toEqual(["Sample Title", "One", "Two"]);
    expectSound(d, r.changeSet);
  });

  it("bold terms of up to 5 words in paragraphs become leaves; longer ones and repeats do not", () => {
    const d = doc([
      h("a", "Topic", 1),
      p("p", "Use **multi-factor authentication** and a **password manager**. Again **Password Manager**. Not **this one is far too long to be a term** ok."),
    ]);
    const r = extractMindMap(d);
    const labels = addedBlocks(r.changeSet).map((b) => b.content);
    expect(labels).toEqual(["Sample Title", "Topic", "multi-factor authentication", "password manager"]);
    const span = addedBlocks(r.changeSet)[2].origin?.refs[0];
    expect(span).toMatchObject({ kind: "span", blockId: "p", text: "multi-factor authentication", occurrence: 0 });
    expectSound(d, r.changeSet);
  });

  it("list items without a short term use a leading phrase of at most 6 words, and the cut is warned", () => {
    const d = doc([h("a", "Topic", 1), l("l", ["Enable the second factor on every university and personal account today"])]);
    const r = extractMindMap(d);
    const leaf = addedBlocks(r.changeSet)[2].content as string;
    expect(leaf.split(" ").length).toBeLessThanOrEqual(6);
    expect("Enable the second factor on every university and personal account today".startsWith(leaf)).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/shortened/);
    expectSound(d, r.changeSet);
  });

  it("returns an empty result with a reason when there is no usable structure", () => {
    const d = doc([p("p", "Just a plain paragraph with no key terms."), { id: "e", type: "list", content: [] }]);
    const r = extractMindMap(d);
    expect(r.changeSet.operations).toEqual([]);
    expect(r.empty?.reason).toMatch(/no headings/i);
    expect(extractMindMap(fixture("empty")).empty).toBeDefined();
  });

  it("generates ids that do not collide with the document", () => {
    const base = doc([h("a", "Topic", 1), l("l", ["One: 1"])]);
    const first = addedBlocks(extractMindMap(base).changeSet).map((b) => b.id);
    const firstRel = addedRels(extractMindMap(base).changeSet).map((x) => x.id);
    const blocked = doc([
      h("a", "Topic", 1),
      l("l", ["One: 1"]),
      p(first[0], "taken"),
      p(first[2], "taken"),
      p(firstRel[0], "taken"),
    ]);
    const r = extractMindMap(blocked);
    const ids = addedBlocks(r.changeSet).map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(blocked.blocks.some((b) => b.id === id)).toBe(false);
    expectSound(blocked, r.changeSet);
  });
});

describe("extractMindMap caps", () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => `Term${i}: description ${i}`);

  it("limits children per node and counts what was cut", () => {
    const d = doc([h("a", "Topic", 1), l("l", items(15))]);
    const r = extractMindMap(d);
    const S = EXTRACTION_LIMITS.size;
    expect(r.stats.blocksAdded).toBe(2 + S.mindMapChildren);
    expect(r.stats.dropped).toBe(5);
    expect(r.warnings.join(" ")).toMatch(/limited/);
    expectSound(d, r.changeSet);
  });

  it("limits new nodes to the cap and counts the rest", () => {
    const blocks: ContentBlock[] = [];
    for (let i = 0; i < 8; i++) blocks.push(h(`h${i}`, `Section ${i}`, 1), l(`l${i}`, items(10).map((t) => `${t} s${i}`)));
    const d = doc(blocks);
    const r = extractMindMap(d);
    // 1 root + 8 headings + 80 leaves = 89 planned. Two headings end up with no leaf and are omitted.
    expect(r.stats.blocksAdded).toBeLessThanOrEqual(EXTRACTION_LIMITS.size.mindMapNodes);
    expect(r.stats.blocksAdded).toBe(58);
    expect(r.stats.blocksAdded + r.stats.dropped).toBe(89);
    expect(r.warnings.length).toBeGreaterThan(0);
    expectSound(d, r.changeSet);
  });

  it("drops a heading whose leaves were all cut by the node cap without adding an empty branch", () => {
    const blocks: ContentBlock[] = [];
    for (let i = 0; i < 6; i++) blocks.push(h(`h${i}`, `Section ${i}`, 1), l(`l${i}`, items(10).map((t) => `${t} s${i}`)));
    blocks.push(h("last", "Last", 1), l("ll", ["Only: one"]));
    const d = doc(blocks);
    const r = extractMindMap(d);
    expectSound(d, r.changeSet);
    expect(r.stats.blocksAdded).toBeLessThanOrEqual(EXTRACTION_LIMITS.size.mindMapNodes);
    expect(addedBlocks(r.changeSet).some((b) => b.content === "Last")).toBe(false);
  });
});

describe("extractMindMap re-run (additions only)", () => {
  it("adds nothing when everything is already present", () => {
    const d = fixture("cybersecurity");
    const once = apply(d, extractMindMap(d).changeSet);
    const again = extractMindMap(once);
    expect(again.changeSet.operations).toEqual([]);
    expect(again.empty?.reason).toMatch(/already/i);
  });

  it("adds only new content, attached to the existing blocks, and changes nothing else", () => {
    const d = doc([h("a", "Topic", 1), l("l", ["Alpha: first", "Beta: second"])]);
    const once = apply(d, extractMindMap(d).changeSet);
    // The user edited an existing node; the source then gains an item and a new section.
    const edited = {
      ...once,
      blocks: once.blocks.map((b) => (b.type === "concept" && b.content === "Alpha" ? { ...b, content: "Alpha (mine)" } : b)),
    };
    const grown = {
      ...edited,
      blocks: [...edited.blocks.filter((b) => b.id !== "l"), l("l", ["Alpha: first", "Beta: second", "Gamma: third"]), h("n", "More", 1), l("n1", ["Delta: 4"])],
    } as OmniDocument;

    const r = extractMindMap(grown);
    const labels = addedBlocks(r.changeSet).map((b) => b.content);
    expect(labels).toEqual(["Gamma", "More", "Delta"]);
    expect(r.changeSet.operations.every((o) => o.op === "addBlock" || o.op === "addRelationship")).toBe(true);

    const topicId = grown.blocks.find((b) => b.type === "concept" && b.content === "Topic")?.id;
    const gamma = addedBlocks(r.changeSet).find((b) => b.content === "Gamma")?.id;
    expect(addedRels(r.changeSet).find((x) => x.targetBlockId === gamma)?.sourceBlockId).toBe(topicId);

    const after = expectSound(grown, r.changeSet);
    for (const b of grown.blocks) expect(after.blocks.find((x) => x.id === b.id)).toEqual(b);
    for (const rel of grown.relationships) expect(after.relationships.find((x) => x.id === rel.id)).toEqual(rel);
  });

  it("running twice on the result of a first run never duplicates", () => {
    const d = fixture("ai-education");
    const one = apply(d, extractMindMap(d).changeSet);
    const two = apply(one, extractMindMap(one).changeSet);
    expect(two).toEqual(one);
    expect(one.blocks.filter((b) => b.type === "concept").length).toBe(6);
  });
});
