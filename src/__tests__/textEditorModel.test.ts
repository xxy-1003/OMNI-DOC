/**
 * Person 2 â€” Text editor: canonical-model tests (pure functions only).
 *
 * Covers: backward compatibility of the extended schema (optional `level` /
 * `ordered`), block insertion and reordering, block type conversion, and
 * preservation of block IDs, relationships and view positions.
 */
import { describe, it, expect } from "vitest";

import {
  OmniDocumentSchema,
  addBlock,
  addRelationship,
  deleteBlock,
  insertBlockAt,
  moveBlock,
  setNodePosition,
  updateBlock,
  type ContentBlock,
  type OmniDocument,
} from "../core/document";
import { OmniDocumentSchema as SharedSchema } from "@shared/document";
import {
  blockKind,
  convertBlock,
  hasValidContentShape,
  listItemsToText,
  textToListItems,
} from "../core/document/blockConversion";
import { blockLabel, blockSearchText, isInlineEditable } from "../components/shared/blockUtils";
import { renderInlineText as renderInline, toggleMarker } from "../core/format/inline";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A document exactly as stored before `level` / `ordered` existed. */
const legacyJson = {
  id: "doc-1",
  title: "Legacy",
  schemaVersion: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  blocks: [
    { id: "h", type: "heading", content: "Intro" },
    { id: "p", type: "paragraph", content: "Hello" },
    { id: "l", type: "list", content: ["a", "b"] },
    { id: "t", type: "table", content: { columns: ["A"], rows: [["1"]] } },
    { id: "c", type: "concept", content: "Idea" },
  ],
  relationships: [
    { id: "r1", sourceBlockId: "h", targetBlockId: "p", type: "parent-child" },
    { id: "r2", sourceBlockId: "p", targetBlockId: "c", type: "related", label: "x" },
  ],
  views: {
    mindMap: { nodePositions: { h: { x: 1, y: 2 }, p: { x: 3, y: 4 } } },
    flowchart: { nodePositions: { c: { x: 5, y: 6 } } },
  },
};

function legacyDoc(): OmniDocument {
  return OmniDocumentSchema.parse(structuredClone(legacyJson));
}

const ids = (doc: OmniDocument) => doc.blocks.map((b) => b.id);
const block = (doc: OmniDocument, id: string) => doc.blocks.find((b) => b.id === id)!;

// ---------------------------------------------------------------------------
// Schema backward compatibility
// ---------------------------------------------------------------------------

describe("extended schema â€” backward compatibility", () => {
  it("client and server use the same schema object", () => {
    expect(OmniDocumentSchema).toBe(SharedSchema);
  });

  it("parses a legacy document unchanged (no level/ordered keys added)", () => {
    const doc = legacyDoc();
    expect(JSON.parse(JSON.stringify(doc))).toEqual(legacyJson);
    for (const b of doc.blocks) {
      expect("level" in b).toBe(false);
      expect("ordered" in b).toBe(false);
    }
  });

  it("accepts and round-trips level and ordered through JSON", () => {
    const doc = OmniDocumentSchema.parse({
      ...structuredClone(legacyJson),
      blocks: [
        { id: "h", type: "heading", content: "T", level: 2 },
        { id: "l", type: "list", content: ["x"], ordered: true },
      ],
      relationships: [],
    });
    const reparsed = OmniDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
    expect(block(reparsed, "h").level).toBe(2);
    expect(block(reparsed, "l").ordered).toBe(true);
  });

  it.each([0, 4, 1.5, "2", null])("rejects invalid heading level %p", (level) => {
    const result = OmniDocumentSchema.safeParse({
      ...structuredClone(legacyJson),
      blocks: [{ id: "h", type: "heading", content: "T", level }],
      relationships: [],
    });
    expect(result.success).toBe(false);
  });

  it.each(["yes", 1, null])("rejects non-boolean ordered %p", (ordered) => {
    const result = OmniDocumentSchema.safeParse({
      ...structuredClone(legacyJson),
      blocks: [{ id: "l", type: "list", content: ["a"], ordered }],
      relationships: [],
    });
    expect(result.success).toBe(false);
  });

  it("existing operations keep level/ordered (they re-parse the document)", () => {
    let doc = updateBlock(legacyDoc(), "h", { level: 3 });
    doc = updateBlock(doc, "l", { ordered: true });
    doc = addBlock(doc, "paragraph", "new");
    doc = setNodePosition(doc, "mindMap", "l", { x: 9, y: 9 });
    doc = deleteBlock(doc, "c");
    expect(block(doc, "h").level).toBe(3);
    expect(block(doc, "l").ordered).toBe(true);
  });

  it("clearing a field with undefined removes it from serialized JSON", () => {
    const doc = updateBlock(updateBlock(legacyDoc(), "h", { level: 2 }), "h", { level: undefined });
    const json = JSON.parse(JSON.stringify(doc));
    expect("level" in json.blocks[0]).toBe(false);
  });

  it("Person 3 display helpers work unchanged with the new fields", () => {
    const heading: ContentBlock = { id: "h", type: "heading", content: "Title", level: 2 };
    const list: ContentBlock = { id: "l", type: "list", content: ["a", "b"], ordered: true };
    expect(blockLabel(heading)).toBe("Title");
    expect(isInlineEditable(heading)).toBe(true);
    expect(blockLabel(list)).toBe("a, b");
    expect(blockSearchText(list)).toBe("a\nb");
  });
});

// ---------------------------------------------------------------------------
// insertBlockAt
// ---------------------------------------------------------------------------

describe("insertBlockAt", () => {
  it("inserts at the given index and returns the new ID", () => {
    const { document, blockId } = insertBlockAt(legacyDoc(), 1, {
      type: "paragraph",
      content: "middle",
    });
    expect(ids(document)).toEqual(["h", blockId, "p", "l", "t", "c"]);
    expect(block(document, blockId).content).toBe("middle");
  });

  it("uses a caller-supplied ID", () => {
    const { document, blockId } = insertBlockAt(legacyDoc(), 0, {
      id: "mine",
      type: "heading",
      content: "",
      level: 2,
    });
    expect(blockId).toBe("mine");
    expect(document.blocks[0]).toEqual({ id: "mine", type: "heading", content: "", level: 2 });
  });

  it("only sets level/ordered when given", () => {
    const { document, blockId } = insertBlockAt(legacyDoc(), 0, { type: "paragraph", content: "x" });
    expect(Object.keys(block(document, blockId)).sort()).toEqual(["content", "id", "type"]);
  });

  it.each([
    [-5, 0],
    [999, 5],
    [Number.NaN, 5],
    [2.7, 2],
  ])("clamps index %p to %p", (index, expected) => {
    const { document, blockId } = insertBlockAt(legacyDoc(), index, { type: "paragraph", content: "" });
    expect(ids(document).indexOf(blockId)).toBe(expected);
  });

  it("inserts into an empty document", () => {
    const empty = { ...legacyDoc(), blocks: [], relationships: [], views: {} };
    const { document, blockId } = insertBlockAt(empty, 3, { type: "paragraph", content: "" });
    expect(ids(document)).toEqual([blockId]);
  });

  it("rejects a duplicate ID without changing the document", () => {
    const doc = legacyDoc();
    expect(() => insertBlockAt(doc, 0, { id: "p", type: "paragraph", content: "" })).toThrow(
      /already exists/
    );
    expect(ids(doc)).toEqual(["h", "p", "l", "t", "c"]);
  });

  it("rejects content the schema doesn't allow", () => {
    expect(() =>
      insertBlockAt(legacyDoc(), 0, { type: "paragraph", content: 42 as unknown as string })
    ).toThrow();
  });

  it("does not touch other blocks, relationships or view positions", () => {
    const before = legacyDoc();
    const { document } = insertBlockAt(before, 2, { type: "paragraph", content: "" });
    for (const b of before.blocks) expect(block(document, b.id)).toEqual(b);
    expect(document.relationships).toEqual(before.relationships);
    expect(document.views).toEqual(before.views);
  });
});

// ---------------------------------------------------------------------------
// moveBlock
// ---------------------------------------------------------------------------

describe("moveBlock", () => {
  it("moves a block down and up", () => {
    const down = moveBlock(legacyDoc(), "h", 2);
    expect(ids(down)).toEqual(["p", "l", "h", "t", "c"]);
    const up = moveBlock(down, "c", 0);
    expect(ids(up)).toEqual(["c", "p", "l", "h", "t"]);
  });

  it("clamps the target index", () => {
    expect(ids(moveBlock(legacyDoc(), "p", 99))).toEqual(["h", "l", "t", "c", "p"]);
    expect(ids(moveBlock(legacyDoc(), "c", -3))).toEqual(["c", "h", "p", "l", "t"]);
  });

  it("returns the same document object when the position doesn't change", () => {
    const doc = legacyDoc();
    expect(moveBlock(doc, "l", 2)).toBe(doc);
  });

  it("throws for an unknown block", () => {
    expect(() => moveBlock(legacyDoc(), "missing", 0)).toThrow(/not found/);
  });

  it("preserves block objects, relationships and positions; no duplicates", () => {
    const before = legacyDoc();
    const after = moveBlock(before, "p", 4);
    expect(new Set(ids(after)).size).toBe(after.blocks.length);
    expect([...ids(after)].sort()).toEqual([...ids(before)].sort());
    for (const b of before.blocks) expect(block(after, b.id)).toEqual(b);
    expect(after.relationships).toEqual(before.relationships);
    expect(after.views).toEqual(before.views);
  });
});

// ---------------------------------------------------------------------------
// Block type conversion
// ---------------------------------------------------------------------------

describe("block conversion", () => {
  const apply = (doc: OmniDocument, id: string, kind: Parameters<typeof convertBlock>[1]) => {
    const result = convertBlock(block(doc, id), kind);
    if (!result.ok) throw new Error(result.reason);
    return updateBlock(doc, id, result.updates);
  };

  it("paragraph â†’ heading 2 keeps text, ID and relationships", () => {
    const doc = apply(legacyDoc(), "p", "heading-2");
    expect(block(doc, "p")).toEqual({ id: "p", type: "heading", content: "Hello", level: 2 });
    expect(doc.relationships).toEqual(legacyDoc().relationships);
    expect(doc.views).toEqual(legacyDoc().views);
  });

  it("heading â†’ paragraph clears the level", () => {
    const withLevel = updateBlock(legacyDoc(), "h", { level: 3 });
    const doc = apply(withLevel, "h", "paragraph");
    expect(JSON.parse(JSON.stringify(block(doc, "h")))).toEqual({
      id: "h",
      type: "paragraph",
      content: "Intro",
    });
  });

  it("multi-line paragraph â†’ numbered list splits lines, ignoring blank lines", () => {
    const doc = apply(updateBlock(legacyDoc(), "p", { content: "one\n\ntwo\n  \nthree" }), "p", "numbered-list");
    expect(block(doc, "p")).toMatchObject({ type: "list", content: ["one", "two", "three"], ordered: true });
  });

  it("list â†’ paragraph joins items with newlines and clears ordered", () => {
    const doc = apply(updateBlock(legacyDoc(), "l", { ordered: true }), "l", "paragraph");
    expect(JSON.parse(JSON.stringify(block(doc, "l")))).toEqual({
      id: "l",
      type: "paragraph",
      content: "a\nb",
    });
  });

  it("list â†” paragraph round trip keeps all non-empty items", () => {
    const items = ["first", "second **bold**", "third"];
    expect(textToListItems(listItemsToText(items))).toEqual(items);
  });

  it("bulleted â†” numbered toggles only the ordered flag", () => {
    const doc = apply(legacyDoc(), "l", "numbered-list");
    expect(block(doc, "l")).toMatchObject({ content: ["a", "b"], ordered: true });
    expect(blockKind(block(doc, "l"))).toBe("numbered-list");
  });

  it("concept â†’ process keeps text", () => {
    expect(block(apply(legacyDoc(), "c", "process"), "c")).toMatchObject({
      type: "process",
      content: "Idea",
    });
  });

  it("refuses to convert tables", () => {
    const result = convertBlock(block(legacyDoc(), "t"), "paragraph");
    expect(result.ok).toBe(false);
  });

  it("refuses to convert blocks whose content doesn't match their type", () => {
    const odd: ContentBlock = { id: "x", type: "paragraph", content: { a: 1 } };
    expect(hasValidContentShape(odd)).toBe(false);
    expect(blockKind(odd)).toBeNull();
    expect(convertBlock(odd, "heading-1").ok).toBe(false);
  });

  it("empty text â†’ list gives one empty item", () => {
    expect(textToListItems("")).toEqual([""]);
  });

  it("headings without a level default to level 1", () => {
    expect(blockKind(block(legacyDoc(), "h"))).toBe("heading-1");
  });
});

// ---------------------------------------------------------------------------
// Inline formatting
// ---------------------------------------------------------------------------

describe("inline formatting", () => {
  it("wraps and unwraps a selection", () => {
    const wrapped = toggleMarker("hello world", 6, 11, "**");
    expect(wrapped).toEqual({ text: "hello **world**", selectionStart: 8, selectionEnd: 13 });
    expect(toggleMarker(wrapped.text, 8, 13, "**")).toEqual({
      text: "hello world",
      selectionStart: 6,
      selectionEnd: 11,
    });
  });

  it("does not treat the inside of ** as an italic marker", () => {
    expect(toggleMarker("**bold**", 2, 6, "*").text).toBe("***bold***");
  });

  it("renders markers as elements and keeps other text as strings", () => {
    const nodes = renderInline("a **b** *c* `d` e");
    const types = nodes.map((n) => (typeof n === "string" ? "text" : (n as { type: string }).type));
    expect(types).toEqual(["text", "strong", "text", "em", "text", "code", "text"]);
  });

  it("leaves HTML-like text as plain strings", () => {
    expect(renderInline("<b>x</b>")).toEqual(["<b>x</b>"]);
  });
});

// ---------------------------------------------------------------------------
// Relationship integrity after Text editor style edits
// ---------------------------------------------------------------------------

describe("ID and relationship preservation", () => {
  it("a sequence of edits keeps IDs unique and relationships valid", () => {
    let doc = legacyDoc();
    doc = insertBlockAt(doc, 1, { id: "n1", type: "paragraph", content: "new" }).document;
    doc = moveBlock(doc, "n1", 4);
    doc = updateBlock(doc, "p", { content: "Edited" });
    const linked = addRelationship(doc, "n1", "h", "related");
    expect(linked.ok).toBe(true);
    if (linked.ok) doc = linked.document;
    doc = moveBlock(doc, "h", 5);

    const blockIds = new Set(ids(doc));
    expect(blockIds.size).toBe(doc.blocks.length);
    for (const r of doc.relationships) {
      expect(blockIds.has(r.sourceBlockId)).toBe(true);
      expect(blockIds.has(r.targetBlockId)).toBe(true);
    }
    expect(doc.relationships.map((r) => r.id)).toEqual(["r1", "r2", linked.ok ? linked.relationshipId : ""]);
    expect(OmniDocumentSchema.safeParse(doc).success).toBe(true);
  });
});
