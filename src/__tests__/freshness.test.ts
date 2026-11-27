/**
 * T3.11: shared freshness module (design 6.4, NR5.5, NR5.8 to NR5.13).
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import {
  captureFreshness,
  checkFreshness,
  type FreshnessSnapshot,
  type StaleReason,
} from "../core/document";

type Ref = Parameters<typeof captureFreshness>[2] extends readonly (infer R)[] | undefined ? R : never;

const doc = (over: Partial<OmniDocument> = {}): OmniDocument => ({
  id: "d1",
  title: "Refunds",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "Check the account. Check the account again." },
    { id: "l1", type: "list", content: ["Verify", "Refund", "Verify"], ordered: true },
    { id: "p2", type: "paragraph", content: "Unrelated text." },
    {
      id: "c1",
      type: "concept",
      content: "Verify",
      origin: {
        method: "rule",
        generatedHash: "g",
        refs: [{ kind: "item", blockId: "l1", text: "Verify", aligned: "Verify" }],
      },
    },
  ],
  relationships: [{ id: "r1", sourceBlockId: "c1", targetBlockId: "c1x", type: "related", label: "a" }],
  views: { mindMap: { nodePositions: { c1: { x: 1, y: 2 } } } },
  ...over,
});

const none: ChangeSet = { operations: [] };
const snap = (d: OmniDocument, refs: Ref[] = [], cs: ChangeSet = none) => captureFreshness(d, cs, refs);
const kinds = (r: ReturnType<typeof checkFreshness>): string[] =>
  r.state === "fresh" ? [] : r.reasons.map((x: StaleReason) => x.kind);
const withBlock = (d: OmniDocument, id: string, patch: Record<string, unknown>): OmniDocument => ({
  ...d,
  blocks: d.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as typeof b) : b)),
});

const blockRef: Ref = { kind: "block", blockId: "p2", text: "Unrelated text.", aligned: "Unrelated text." };
const itemRef: Ref = { kind: "item", blockId: "l1", text: "Verify", aligned: "Verify", occurrence: 1 };
const spanRef: Ref = { kind: "span", blockId: "p1", text: "Check the account", aligned: "x", occurrence: 1 };
const titleRef: Ref = { kind: "title", text: "Refunds", aligned: "Refunds" };

describe("freshness: each item kind", () => {
  it("is fresh on the same document and when nothing is cited", () => {
    const d = doc();
    expect(checkFreshness(snap(d), d).state).toBe("fresh");
    expect(checkFreshness(snap(d, [blockRef, itemRef, spanRef, titleRef]), d).state).toBe("fresh");
  });

  it("title: stale when the title changes", () => {
    const d = doc();
    expect(kinds(checkFreshness(snap(d, [titleRef]), { ...d, title: "Returns" }))).toEqual(["title-changed"]);
    const rename: ChangeSet = { operations: [{ op: "setTitle", title: "X", expectedTitle: "Refunds" }] };
    expect(kinds(checkFreshness(snap(d, [], rename), { ...d, title: "Returns" }))).toEqual(["title-changed"]);
  });

  it("block source: stale when edited, source-deleted when removed", () => {
    const d = doc();
    const s = snap(d, [blockRef]);
    expect(kinds(checkFreshness(s, withBlock(d, "p2", { content: "Changed." })))).toEqual(["source-changed"]);
    expect(kinds(checkFreshness(s, { ...d, blocks: d.blocks.filter((b) => b.id !== "p2") }))).toEqual([
      "source-deleted",
    ]);
  });

  it("block target: target-changed and target-deleted", () => {
    const d = doc();
    const cs: ChangeSet = {
      operations: [
        { op: "moveBlock", id: "p2", toIndex: 0 },
        { op: "deleteBlock", id: "p1", expected: { type: "paragraph", content: "x" } },
      ],
    };
    const s = snap(d, [], cs);
    expect(s.items.map((i) => i.kind === "block" && i.role)).toEqual(["target", "target"]);
    expect(kinds(checkFreshness(s, withBlock(d, "p2", { content: "Changed." })))).toEqual(["target-changed"]);
    const gone = { ...d, blocks: d.blocks.filter((b) => b.id !== "p1") };
    expect(kinds(checkFreshness(s, gone))).toEqual(["target-deleted"]);
  });

  it("derived: update of a derived block records derived, ref and source items", () => {
    const d = doc();
    const cs: ChangeSet = {
      operations: [{ op: "updateBlock", id: "c1", expected: { type: "concept", content: "Verify" }, changes: { content: "V" } }],
    };
    const s = snap(d, [], cs);
    expect(s.items.map((i) => i.kind).sort()).toEqual(["block", "block", "item", "ref"]);
    expect(s.items.filter((i) => i.kind === "block").map((i) => (i as { role: string }).role).sort()).toEqual(["derived", "source"]);
    expect(checkFreshness(s, d).state).toBe("fresh");
    expect(kinds(checkFreshness(s, withBlock(d, "c1", { content: "Hand edited" })))).toEqual(["derived-changed"]);
  });

  it("ref: stale when the ref text or aligned text changes, or the ref disappears", () => {
    const d = doc();
    const cs: ChangeSet = {
      operations: [{ op: "updateBlock", id: "c1", expected: { type: "concept", content: "Verify" }, changes: { content: "V" } }],
    };
    const s = snap(d, [], cs);
    const origin = d.blocks[3].origin!;
    const changedRef = withBlock(d, "c1", { origin: { ...origin, refs: [{ ...origin.refs[0], aligned: "Other" }] } });
    expect(kinds(checkFreshness(s, changedRef))).toEqual(["source-changed"]);
    const noRefs = withBlock(d, "c1", { origin: undefined });
    expect(kinds(checkFreshness(s, noRefs))).toContain("derived-changed");
  });

  it("item and span: stale when the text no longer occurs the occurrence-th time", () => {
    const d = doc();
    const s = snap(d, [itemRef, spanRef]);
    expect(s.items).toHaveLength(2);
    // second "Verify" removed, first remains: occurrence 1 no longer resolves
    const fewer = withBlock(d, "l1", { content: ["Verify", "Refund"] });
    expect(kinds(checkFreshness(s, fewer))).toEqual(["ref-unresolved"]);
    const spanGone = withBlock(d, "p1", { content: "Check the account." });
    expect(kinds(checkFreshness(s, spanGone))).toEqual(["ref-unresolved"]);
    // a text edit that keeps the occurrences is not stale
    const still = withBlock(d, "p1", { content: "Hello. Check the account. Check the account again. Bye." });
    expect(checkFreshness(s, still).state).toBe("fresh");
  });

  it("relationship: relationship-changed when edited or deleted", () => {
    const d = doc();
    const cs: ChangeSet = {
      operations: [
        {
          op: "updateRelationship",
          id: "r1",
          expected: { sourceBlockId: "c1", targetBlockId: "c1x", type: "related", label: "a" },
          changes: { label: "b" },
        },
      ],
    };
    const s = snap(d, [], cs);
    expect(checkFreshness(s, d).state).toBe("fresh");
    expect(kinds(checkFreshness(s, { ...d, relationships: [{ ...d.relationships[0], label: "z" }] }))).toEqual([
      "relationship-changed",
    ]);
    expect(kinds(checkFreshness(s, { ...d, relationships: [] }))).toEqual(["relationship-changed"]);
  });
});

describe("freshness: StaleReason kinds and messages", () => {
  it("other-document", () => {
    const d = doc();
    const r = checkFreshness(snap(d, [blockRef]), { ...d, id: "other" });
    expect(r.state).toBe("stale");
    expect(kinds(r)).toEqual(["other-document"]);
    if (r.state === "stale") expect(r.reasons[0].message.length).toBeGreaterThan(0);
  });

  it("every reason carries a plain-language message and the id", () => {
    const d = doc();
    const r = checkFreshness(snap(d, [blockRef, itemRef]), {
      ...withBlock(withBlock(d, "p2", { content: "n" }), "l1", { content: ["Verify"] }),
    });
    expect(r.state).toBe("stale");
    if (r.state === "stale") {
      expect(r.reasons.map((x) => x.id).sort()).toEqual(["l1", "p2"]);
      for (const x of r.reasons) expect(x.message).toMatch(/\w+ \w+/);
    }
  });
});

describe("freshness: moved or split source", () => {
  it("a list item moved to another block gives ref-unresolved", () => {
    const d = doc();
    const s = snap(d, [itemRef]);
    const moved: OmniDocument = {
      ...d,
      blocks: [
        ...withBlock(d, "l1", { content: ["Refund"] }).blocks,
        { id: "l2", type: "list", content: ["Verify", "Verify"] },
      ],
    };
    expect(kinds(checkFreshness(s, moved))).toEqual(["ref-unresolved"]);
  });

  it("a span split across two blocks gives ref-unresolved", () => {
    const d = doc();
    const s = snap(d, [spanRef]);
    const split = {
      ...withBlock(d, "p1", { content: "Check the" }),
      blocks: [
        ...withBlock(d, "p1", { content: "Check the" }).blocks,
        { id: "p3", type: "paragraph" as const, content: "account. Check the account again." },
      ],
    };
    expect(kinds(checkFreshness(s, split))).toEqual(["ref-unresolved"]);
  });
});

describe("freshness: what never makes a snapshot stale", () => {
  const cs: ChangeSet = { operations: [{ op: "moveBlock", id: "p2", toIndex: 0 }] };

  it("reordering other items, other edits and additions", () => {
    const d = doc();
    const s = snap(d, [blockRef, itemRef], cs);
    const reordered: OmniDocument = { ...d, blocks: [d.blocks[3], d.blocks[2], d.blocks[0], d.blocks[1]] };
    expect(checkFreshness(s, reordered).state).toBe("fresh");
    expect(checkFreshness(s, withBlock(d, "p1", { content: "Totally different." })).state).toBe("fresh");
    const added: OmniDocument = { ...d, blocks: [...d.blocks, { id: "n", type: "paragraph", content: "New" }] };
    expect(checkFreshness(s, added).state).toBe("fresh");
    expect(checkFreshness(s, { ...d, title: "Another title" }).state).toBe("fresh");
  });

  it("node drags, nodePositions and the save timestamp", () => {
    const d = doc();
    const s = snap(d, [blockRef, titleRef], cs);
    const dragged: OmniDocument = {
      ...d,
      updatedAt: "2030-01-01T00:00:00.000Z",
      views: { mindMap: { nodePositions: { c1: { x: 500, y: 9 } } }, flowchart: { nodePositions: { z: { x: 1, y: 1 } } } },
    };
    expect(checkFreshness(s, dragged).state).toBe("fresh");
  });

  it("an edit of an unrelated derived block or relationship", () => {
    const d = doc();
    const s = snap(d, [blockRef]);
    expect(checkFreshness(s, withBlock(d, "c1", { content: "edited" })).state).toBe("fresh");
    expect(checkFreshness(s, { ...d, relationships: [] }).state).toBe("fresh");
  });
});

describe("freshness: determinism and shape", () => {
  it("captureFreshness is deterministic, order-independent and carries no timestamps", () => {
    const d = doc();
    const a: FreshnessSnapshot = snap(d, [blockRef, itemRef, spanRef, titleRef, blockRef]);
    const b: FreshnessSnapshot = snap({ ...d, updatedAt: "2031-01-01T00:00:00.000Z" }, [
      titleRef,
      spanRef,
      itemRef,
      blockRef,
    ]);
    expect(b).toEqual(a);
    expect(JSON.stringify(a)).toEqual(JSON.stringify(snap(d, [blockRef, itemRef, spanRef, titleRef])));
    expect(a.documentId).toBe("d1");
    expect(a.items).toHaveLength(4);
    expect(JSON.stringify(a)).not.toMatch(/updatedAt|createdAt|20\d\d-/);
  });

  it("does not mutate the document or the snapshot when checking", () => {
    const d = doc();
    const s = snap(d, [blockRef, itemRef]);
    const before = JSON.stringify([d, s]);
    checkFreshness(s, withBlock(d, "p2", { content: "x" }));
    expect(JSON.stringify([d, s])).toBe(before);
  });
});
