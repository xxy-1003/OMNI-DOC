/**
 * Phase 3: pure helpers behind Proposals (risk, preview, freshness, scope).
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import {
  blocksOutsideSelection,
  buildProposalPreview,
  captureFreshness,
  checkFreshness,
  classifyChangeSet,
} from "../core/document";

const doc = (over: Partial<OmniDocument> = {}): OmniDocument => ({
  id: "d1",
  title: "Title",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "one" },
    { id: "p2", type: "paragraph", content: "two" },
    { id: "c1", type: "concept", content: "Idea", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [],
  views: {},
  ...over,
});

const snap = (d: OmniDocument, id: string) => {
  const b = d.blocks.find((x) => x.id === id)!;
  return { type: b.type, content: b.content };
};
const cs = (...operations: ChangeSet["operations"]): ChangeSet => ({ operations });

describe("classifyChangeSet", () => {
  const d = doc();
  it("classifies additions as additive, needing no confirmation", () => {
    const a = classifyChangeSet(cs({ op: "addBlock", block: { id: "n", type: "concept", content: "x" } }), d);
    expect(a).toMatchObject({ risk: "additive", needsConfirmation: false });
  });

  it("classifies edits to non-original blocks as modifies-view, needing no confirmation", () => {
    const a = classifyChangeSet(cs({ op: "updateBlock", id: "c1", expected: snap(d, "c1"), changes: { content: "Renamed" } }), d);
    expect(a).toMatchObject({ risk: "modifies-view", needsConfirmation: false });
  });

  it("requires confirmation to rewrite original text", () => {
    const a = classifyChangeSet(cs({ op: "updateBlock", id: "p1", expected: snap(d, "p1"), changes: { content: "new" } }), d);
    expect(a).toMatchObject({ risk: "modifies-source", needsConfirmation: true });
    expect(a.notes.join(" ")).toMatch(/Rewrites 1 original text block/);
  });

  it("requires confirmation to delete anything, and counts the deletions", () => {
    const a = classifyChangeSet(cs({ op: "deleteBlock", id: "p1", expected: snap(d, "p1") }, { op: "deleteBlock", id: "c1", expected: snap(d, "c1") }), d);
    expect(a).toMatchObject({ risk: "destructive", needsConfirmation: true, deletedBlockCount: 2 });
  });
});

describe("buildProposalPreview", () => {
  it("lists what is added, rewritten (before and after), deleted and renamed, without applying anything", () => {
    const d = doc();
    const before = structuredClone(d);
    const preview = buildProposalPreview(
      d,
      cs(
        { op: "addBlock", block: { id: "n", type: "concept", content: "New idea" } },
        { op: "updateBlock", id: "p1", expected: snap(d, "p1"), changes: { content: "one, rewritten" } },
        { op: "deleteBlock", id: "p2", expected: snap(d, "p2") },
        { op: "setTitle", title: "Renamed", expectedTitle: "Title" },
      ),
    );
    expect(preview.added).toEqual([{ id: "n", type: "concept", text: "New idea" }]);
    expect(preview.updated).toEqual([{ id: "p1", type: "paragraph", before: "one", text: "one, rewritten" }]);
    expect(preview.deleted).toEqual([{ id: "p2", type: "paragraph", text: "two" }]);
    expect(preview.title).toEqual({ before: "Title", after: "Renamed" });
    expect(preview.summary).toMatchObject({ blocksAdded: 1, blocksUpdated: 1, blocksDeleted: 1 });
    expect(d).toEqual(before);
  });
});

describe("proposal freshness (snapshot taken from the base document, checked against the current one)", () => {
  const base = doc();
  const edit = cs({ op: "updateBlock", id: "p1", expected: snap(base, "p1"), changes: { content: "new" } });
  const snapshot = captureFreshness(base, edit);
  const withBlock = (id: string, content: string) =>
    doc({ blocks: base.blocks.map((b) => (b.id === id ? { ...b, content } : b)) });

  it("is fresh when the content is unchanged, even if the timestamp moved", () => {
    expect(checkFreshness(snapshot, doc({ updatedAt: "2031-01-01T00:00:00.000Z" }))).toEqual({ state: "fresh" });
  });

  it("is stale, naming the block, when a block the proposal changes was edited meanwhile", () => {
    const result = checkFreshness(snapshot, withBlock("p1", "typed by hand"));
    expect(result.state).toBe("stale");
    if (result.state === "stale") expect(result.reasons).toMatchObject([{ kind: "target-changed", id: "p1" }]);
  });

  it("is stale when a block the proposal changes was deleted meanwhile", () => {
    const current = doc({ blocks: base.blocks.filter((b) => b.id !== "p1") });
    const result = checkFreshness(snapshot, current);
    expect(result.state).toBe("stale");
    if (result.state === "stale") expect(result.reasons).toMatchObject([{ kind: "target-deleted", id: "p1" }]);
  });

  it("stays fresh when the edit was elsewhere (only what the proposal depends on counts)", () => {
    expect(checkFreshness(snapshot, withBlock("p2", "typed elsewhere"))).toEqual({ state: "fresh" });
  });

  it("reports another document when a different one is open", () => {
    const result = checkFreshness(snapshot, doc({ id: "other" }));
    expect(result.state).toBe("stale");
    if (result.state === "stale") expect(result.reasons[0].kind).toBe("other-document");
  });
});
describe("blocksOutsideSelection", () => {
  const d = doc();
  const changes = cs(
    { op: "updateBlock", id: "p1", expected: snap(d, "p1"), changes: { content: "x" } },
    { op: "deleteBlock", id: "p2", expected: snap(d, "p2") },
    { op: "addBlock", block: { id: "n", type: "concept", content: "x" } },
  );
  it("lists existing blocks the change touches that are not selected", () => {
    expect(blocksOutsideSelection(changes, ["p1"])).toEqual(["p2"]);
  });
  it("is empty with no selection (nothing to be outside of) or when all are selected", () => {
    expect(blocksOutsideSelection(changes, [])).toEqual([]);
    expect(blocksOutsideSelection(changes, ["p1", "p2"])).toEqual([]);
  });
});
