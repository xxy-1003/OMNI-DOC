/**
 * Feature: multi-view-ai-sync-formatting, Property 5
 * P5. Source edits never change derived blocks: for any document with derived blocks and any
 * sequence of source edits (Text edits, splits, merges, deletes, reorders, title edits, list item
 * edits) that contains no explicit update, every derived block is byte-identical before and after.
 * Only computed statuses (linkStatus) may differ.
 * **Validates: Requirements NR4.4, NR4.6, NR4.12, NR14.6**
 */
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ContentBlock, OmniDocument } from "@shared/document/types";
import { isSourceBlock } from "@shared/assistant";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { useDocumentStore } from "../store/documentStore";
import { linkStatus } from "../core/views/linkStatus";
import { EXTRACTORS, generatedDocArb, decisionDocArb } from "./helpers/extractionDocs";

const store = () => useDocumentStore.getState();

type Derived = Record<string, string>;
type Snapshot = { derived: Derived; relationships: string };

/** Derived or view-owned blocks: everything that is not original text. */
const isDerived = (b: ContentBlock) => !isSourceBlock(b);

function snapshot(doc: OmniDocument): Snapshot {
  return {
    derived: Object.fromEntries(doc.blocks.filter(isDerived).map((b) => [b.id, JSON.stringify(b)])),
    relationships: JSON.stringify(doc.relationships),
  };
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const textArb = fc.string({ minLength: 1, maxLength: 24 }).filter((s) => s.trim().length > 0);

type HandMade = { method: "rule" | "ai" | "ai-new" | "detached" | "authored"; pick: number; text: string; refText: string };

const handMadeArb: fc.Arbitrary<HandMade> = fc.record({
  method: fc.constantFrom("rule", "ai", "ai-new", "detached", "authored"),
  pick: fc.nat(30),
  text: textArb,
  refText: fc.string({ maxLength: 20 }),
});

function handMadeBlock(h: HandMade, i: number, sources: ContentBlock[]): ContentBlock {
  const id = `hm-${i}`;
  const src = sources.length > 0 ? sources[h.pick % sources.length] : undefined;
  const ref = src
    ? { kind: "block" as const, blockId: src.id, text: h.refText, aligned: h.refText }
    : { kind: "title" as const, text: h.refText, aligned: h.refText };
  switch (h.method) {
    case "authored":
      return { id, type: "concept", content: h.text } as ContentBlock;
    case "ai-new":
      return { id, type: "concept", content: h.text, origin: { method: "ai-new", refs: [] } } as ContentBlock;
    case "ai":
      return { id, type: "process", content: h.text, origin: { method: "ai", refs: [ref] } } as ContentBlock;
    case "detached":
      return {
        id,
        type: "concept",
        content: h.text,
        origin: { method: "rule", refs: [ref], generatedHash: "h-old", detached: true },
      } as ContentBlock;
    default:
      return { id, type: "concept", content: h.text, origin: { method: "rule", refs: [ref], generatedHash: "h-old" } } as ContentBlock;
  }
}

const fixtureArb = fc.tuple(
  fc.oneof(generatedDocArb, decisionDocArb),
  fc.subarray(EXTRACTORS.map((_, i) => i), { minLength: 0, maxLength: 3 }),
  fc.array(handMadeArb, { minLength: 0, maxLength: 5 }),
  fc.boolean(),
);

async function buildDocument(
  base: OmniDocument,
  extractorIdx: number[],
  hand: HandMade[],
  linkHand: boolean,
): Promise<OmniDocument> {
  const sources = base.blocks.filter(isSourceBlock);
  const doc0: OmniDocument = {
    ...base,
    id: "doc-p5",
    blocks: [...sources, ...hand.map((h, i) => handMadeBlock(h, i, sources))],
    relationships:
      linkHand && hand.length >= 2
        ? [{ id: "hr-0", sourceBlockId: "hm-0", targetBlockId: "hm-1", type: "related" } as OmniDocument["relationships"][number]]
        : [],
    views: {},
  };
  useDocumentStore.setState({ document: doc0, documents: [doc0], isLoading: false, isSaving: false, error: null, undoLog: [] });
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
  for (const idx of extractorIdx) {
    const result = EXTRACTORS[idx].run(store().document);
    if (result.empty || result.changeSet.operations.length === 0) continue;
    await store().applyAssistantChangeSet("doc-p5", result.changeSet);
  }
  return store().document;
}

// ---------------------------------------------------------------------------
// Source edit steps (real store actions only; there is no explicit update step)
// ---------------------------------------------------------------------------

type Step =
  | { kind: "text-edit"; pick: number; text: string }
  | { kind: "list-edit"; pick: number; item: number; text: string }
  | { kind: "split"; pick: number; at: number }
  | { kind: "merge"; pick: number }
  | { kind: "delete"; pick: number }
  | { kind: "reorder"; pick: number; to: number }
  | { kind: "title"; text: string };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("text-edit" as const), pick: fc.nat(30), text: textArb }),
  fc.record({ kind: fc.constant("list-edit" as const), pick: fc.nat(30), item: fc.nat(10), text: textArb }),
  fc.record({ kind: fc.constant("split" as const), pick: fc.nat(30), at: fc.nat(30) }),
  fc.record({ kind: fc.constant("merge" as const), pick: fc.nat(30) }),
  fc.record({ kind: fc.constant("delete" as const), pick: fc.nat(30) }),
  fc.record({ kind: fc.constant("reorder" as const), pick: fc.nat(30), to: fc.nat(40) }),
  fc.record({ kind: fc.constant("title" as const), text: textArb }),
);

let counter = 0;
const performed = { text: 0, list: 0, split: 0, merge: 0, delete: 0, reorder: 0, title: 0 };

const sourceBlocks = () => store().document.blocks.filter(isSourceBlock);

async function perform(step: Step): Promise<void> {
  const sources = sourceBlocks();
  switch (step.kind) {
    case "title":
      await store().updateTitle(step.text);
      performed.title++;
      return;
    case "text-edit": {
      const strings = sources.filter((b) => typeof b.content === "string");
      if (strings.length === 0) return;
      await store().updateContentBlock(strings[step.pick % strings.length].id, { content: step.text });
      performed.text++;
      return;
    }
    case "list-edit": {
      const lists = sources.filter((b) => Array.isArray(b.content) && b.content.length > 0);
      if (lists.length === 0) return;
      const block = lists[step.pick % lists.length];
      const items = [...(block.content as string[])];
      items[step.item % items.length] = step.text;
      await store().updateContentBlock(block.id, { content: items });
      performed.list++;
      return;
    }
    case "split": {
      // Same actions the Text editor's splitText uses: shorten the block, insert the rest after it.
      const strings = sources.filter((b) => typeof b.content === "string");
      if (strings.length === 0) return;
      const block = strings[step.pick % strings.length];
      const content = block.content as string;
      const cut = step.at % (content.length + 1);
      const index = store().document.blocks.findIndex((b) => b.id === block.id);
      await store().updateContentBlock(block.id, { content: content.slice(0, cut) });
      await store().insertContentBlock(index + 1, { id: `split-${counter++}`, type: "paragraph", content: content.slice(cut) });
      performed.split++;
      return;
    }
    case "merge": {
      // Same actions as mergeWithPrevious: append to the previous source text block, delete this one.
      const strings = sources.filter((b) => typeof b.content === "string");
      if (strings.length < 2) return;
      const at = 1 + (step.pick % (strings.length - 1));
      const previous = strings[at - 1];
      const block = strings[at];
      await store().updateContentBlock(previous.id, { content: (previous.content as string) + (block.content as string) });
      await store().deleteContentBlock(block.id);
      performed.merge++;
      return;
    }
    case "delete": {
      if (sources.length === 0) return;
      await store().deleteContentBlock(sources[step.pick % sources.length].id);
      performed.delete++;
      return;
    }
    case "reorder": {
      if (sources.length === 0) return;
      await store().moveContentBlock(sources[step.pick % sources.length].id, step.to);
      performed.reorder++;
      return;
    }
  }
}

function expectStable(before: Snapshot, doc: OmniDocument): void {
  const now = snapshot(doc);
  expect(now.derived).toEqual(before.derived); // every derived block byte-identical, none added or removed
  expect(now.relationships).toBe(before.relationships);
  // Statuses are computed from the document and may change, but computing them must not touch it.
  const frozen = JSON.stringify(doc);
  for (const b of doc.blocks.filter(isDerived)) linkStatus(b, doc);
  expect(JSON.stringify(doc)).toBe(frozen);
}

describe("Feature: multi-view-ai-sync-formatting, Property 5", () => {
  it("source edits never change derived blocks, relationships or what is saved for them", async () => {
    let withDerived = 0;
    await fc.assert(
      fc.asyncProperty(fixtureArb, fc.array(stepArb, { minLength: 1, maxLength: 10 }), async ([base, extractorIdx, hand, linkHand], steps) => {
        counter = 0;
        const start = await buildDocument(base, extractorIdx, hand, linkHand);
        const before = snapshot(start);
        if (Object.keys(before.derived).length > 0) withDerived++;
        mockSave.mockClear();

        for (const step of steps) {
          await perform(step);
          expectStable(before, store().document);
        }

        expectStable(before, store().document);
        // Every document handed to saveDocument has the same derived blocks.
        for (const [saved] of mockSave.mock.calls) {
          expect(snapshot(saved).derived).toEqual(before.derived);
          expect(snapshot(saved).relationships).toBe(before.relationships);
        }
      }),
      { numRuns: 120 },
    );
    expect(withDerived).toBeGreaterThan(50);
    expect(performed.text + performed.list).toBeGreaterThan(20);
    expect(performed.split).toBeGreaterThan(5);
    expect(performed.merge).toBeGreaterThan(5);
    expect(performed.delete).toBeGreaterThan(5);
    expect(performed.reorder).toBeGreaterThan(5);
    expect(performed.title).toBeGreaterThan(5);
  }, 120_000);
});

describe("P5: stored source <-> view relationships", () => {
  const build = (withLink: boolean): OmniDocument =>
    ({
      id: "doc-x",
      title: "T",
      schemaVersion: 1,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      blocks: [
        { id: "s1", type: "paragraph", content: "Source text" },
        { id: "s2", type: "list", content: ["one", "two"] },
        { id: "d1", type: "concept", content: "Derived", origin: { method: "rule", refs: [{ kind: "block", blockId: "s1", text: "t", aligned: "t" }], generatedHash: "h" } },
      ],
      relationships: withLink ? [{ id: "x1", sourceBlockId: "s1", targetBlockId: "d1", type: "related" }] : [],
      views: {},
    }) as unknown as OmniDocument;
  for (const withLink of [true, false]) {
    it(`a source-to-view relationship is ${withLink ? "preserved" : "not created"} by source edits (no deletes)`, async () => {
      const doc = build(withLink);
      useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
      mockSave.mockReset();
      mockSave.mockImplementation(async (d) => d);
      const before = snapshot(doc);
      await store().updateContentBlock("s1", { content: "Edited source" });
      await store().updateContentBlock("s2", { content: ["one", "2"] });
      await store().moveContentBlock("s1", 1);
      await store().updateTitle("New title");
      expectStable(before, store().document);
      expect(store().document.relationships).toHaveLength(withLink ? 1 : 0);
    });
  }
});
