/**
 * Phase 4: which view owns which blocks and relationships.
 */
import { describe, expect, it } from "vitest";
import type { OmniDocument } from "@shared/document";
import {
  blocksForView,
  canConnect,
  connectTypes,
  hiddenBlockCount,
  hiddenLinkCount,
  isOffTypeRelationship,
  isSourceBlock,
  ownerOf,
  relationshipOwner,
  relationshipsForView,
  visibleBlocksForView,
} from "../core/document";
import { OmniDocumentSchema } from "@shared/document/schema";
import { OWNED_TYPES, OWNER_VIEWS } from "@shared/document/ownership";
import { isSourceBlock as protectionIsSourceBlock, ownerOfType } from "@shared/assistant";

const doc: OmniDocument = {
  id: "d",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h", type: "heading", content: "Title", level: 1 },
    { id: "p", type: "paragraph", content: "Text" },
    { id: "l", type: "list", content: ["a", "b"] },
    { id: "t", type: "table", content: { columns: ["A"], rows: [["1"]] } },
    { id: "c1", type: "concept", content: "Idea" },
    { id: "c2", type: "concept", content: "Sub idea" },
    { id: "s1", type: "process", content: "Step one" },
    { id: "s2", type: "decision", content: "Is it ok?" },
  ],
  relationships: [
    { id: "r-mm", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" },
    { id: "r-mm-flow", sourceBlockId: "c1", targetBlockId: "c2", type: "next" },
    { id: "r-fc", sourceBlockId: "s1", targetBlockId: "s2", type: "next" },
    { id: "r-cross", sourceBlockId: "p", targetBlockId: "c1", type: "related" },
    { id: "r-text", sourceBlockId: "p", targetBlockId: "l", type: "related" },
  ],
  views: {},
};

describe("ownership by block type", () => {
  it("maps every block type to exactly one view", () => {
    expect(ownerOf("heading")).toBe("text");
    expect(ownerOf("paragraph")).toBe("text");
    expect(ownerOf("list")).toBe("text");
    expect(ownerOf("table")).toBe("grid");
    expect(ownerOf("concept")).toBe("mindmap");
    expect(ownerOf("process")).toBe("flowchart");
    expect(ownerOf("decision")).toBe("flowchart");
  });

  it("every block type in the schema enum has exactly one owner (a new type breaks this test)", () => {
    const schemaTypes = OmniDocumentSchema.shape.blocks.element.shape.type.options;
    for (const type of schemaTypes) {
      const claimingViews = OWNER_VIEWS.filter((v) => OWNED_TYPES[v].includes(type));
      expect(claimingViews, `block type "${type}"`).toHaveLength(1);
      expect(claimingViews[0]).toBe(ownerOf(type));
    }
    // No view claims a type the schema does not define.
    const all = OWNER_VIEWS.flatMap((v) => [...OWNED_TYPES[v]]);
    expect([...all].sort()).toEqual([...schemaTypes].sort());
  });

  it("original (source) text is what Text owns, and the Phase 3 helpers agree", () => {
    for (const b of doc.blocks) {
      expect(isSourceBlock(b)).toBe(ownerOf(b.type) === "text");
      expect(protectionIsSourceBlock(b)).toBe(isSourceBlock(b));
      expect(ownerOfType(b.type)).toBe(ownerOf(b.type));
    }
  });
});

describe("blocks per view", () => {
  it("each view owns only its own blocks, in document order, and nothing is lost", () => {
    expect(blocksForView(doc, "text").map((b) => b.id)).toEqual(["h", "p", "l"]);
    expect(blocksForView(doc, "grid").map((b) => b.id)).toEqual(["t"]);
    expect(blocksForView(doc, "mindmap").map((b) => b.id)).toEqual(["c1", "c2"]);
    expect(blocksForView(doc, "flowchart").map((b) => b.id)).toEqual(["s1", "s2"]);
    const all = (["text", "grid", "mindmap", "flowchart"] as const).flatMap((v) => blocksForView(doc, v));
    expect(all).toHaveLength(doc.blocks.length);
  });

  it("Text also shows tables, as a preview, but does not own them", () => {
    expect(visibleBlocksForView(doc, "text").map((b) => b.id)).toEqual(["h", "p", "l", "t"]);
    expect(blocksForView(doc, "text").some((b) => b.type === "table")).toBe(false);
    expect(visibleBlocksForView(doc, "grid").map((b) => b.id)).toEqual(["t"]);
    expect(hiddenBlockCount(doc, "text")).toBe(4);
    expect(hiddenBlockCount(doc, "mindmap")).toBe(6);
  });

  it("filtering does not change the document", () => {
    const before = structuredClone(doc);
    blocksForView(doc, "mindmap");
    visibleBlocksForView(doc, "text");
    expect(doc).toEqual(before);
  });
});

describe("relationships per view", () => {
  it("a relationship belongs to a view only when it owns both endpoints", () => {
    expect(relationshipOwner(doc, doc.relationships[0])).toBe("mindmap");
    expect(relationshipOwner(doc, doc.relationships[2])).toBe("flowchart");
    expect(relationshipOwner(doc, doc.relationships[3])).toBeNull();
    expect(relationshipOwner(doc, { sourceBlockId: "c1", targetBlockId: "ghost" })).toBeNull();
  });

  it("Mind Map and Flowchart draw their own relationships; Text and Grid draw none", () => {
    expect(relationshipsForView(doc, "mindmap").map((r) => r.id)).toEqual(["r-mm", "r-mm-flow"]);
    expect(relationshipsForView(doc, "flowchart").map((r) => r.id)).toEqual(["r-fc"]);
    expect(relationshipsForView(doc, "text")).toEqual([]);
    expect(relationshipsForView(doc, "grid")).toEqual([]);
  });

  it("counts the links a view keeps but does not draw", () => {
    // Mind Map: the cross-view link to the paragraph
    expect(hiddenLinkCount(doc, "mindmap")).toBe(1);
    expect(hiddenLinkCount(doc, "flowchart")).toBe(0);
    // Text shows p, l (and the table): the cross-view link and the text-to-text link
    expect(hiddenLinkCount(doc, "text")).toBe(2);
    expect(hiddenLinkCount(doc, "grid")).toBe(0);
  });

  it("a relationship of a type the view does not offer is kept and flagged as off-type", () => {
    const offType = doc.relationships.find((r) => r.id === "r-mm-flow")!;
    expect(isOffTypeRelationship(offType, "mindmap")).toBe(true);
    expect(isOffTypeRelationship(doc.relationships[0], "mindmap")).toBe(false);
  });
});

describe("connecting nodes", () => {
  const c1 = doc.blocks.find((b) => b.id === "c1")!;
  const c2 = doc.blocks.find((b) => b.id === "c2")!;
  const p = doc.blocks.find((b) => b.id === "p")!;
  const s1 = doc.blocks.find((b) => b.id === "s1")!;
  const s2 = doc.blocks.find((b) => b.id === "s2")!;

  it("offers only each view's own relationship types", () => {
    expect(connectTypes("mindmap")).toEqual(["parent-child", "related"]);
    expect(connectTypes("flowchart")).toEqual(["next", "branch"]);
    expect(connectTypes("text")).toEqual([]);
    expect(connectTypes("grid")).toEqual([]);
  });

  it("allows owned nodes with an offered type", () => {
    expect(canConnect(c1, c2, "parent-child", "mindmap")).toEqual({ ok: true });
    expect(canConnect(s1, s2, "branch", "flowchart")).toEqual({ ok: true });
  });

  it("refuses source blocks, other views' nodes, other types and self links", () => {
    expect(canConnect(c1, p, "related", "mindmap")).toEqual({ ok: false, reason: "not-owned" });
    expect(canConnect(c1, s1, "related", "mindmap")).toEqual({ ok: false, reason: "not-owned" });
    expect(canConnect(c1, c2, "next", "mindmap")).toEqual({ ok: false, reason: "type-not-offered" });
    expect(canConnect(s1, s2, "parent-child", "flowchart")).toEqual({ ok: false, reason: "type-not-offered" });
    expect(canConnect(c1, c1, "related", "mindmap")).toEqual({ ok: false, reason: "self" });
  });
});
