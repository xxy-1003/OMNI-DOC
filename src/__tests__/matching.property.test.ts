/**
 * T6.23: property tests P10 and P11 for source matching and link statuses.
 * Design §17 P10, P11. Requirements NR4.7, NR4.8, NR4.9.
 */
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { ContentBlock } from "../core/document/types";
import { contentHash, linkStatus } from "../core/views/linkStatus";
import { ANCHOR_PAIR_MIN, MATCH_MARGIN, SIMILAR_MIN, resolveRef, similarity, type MatchDoc } from "../core/views/matching";

const WORDS = ["alpha", "bravo", "cargo", "delta", "echo", "fable", "garnet", "harbor", "ivory", "jungle", "kernel", "lumen"];
const OTHER = ["quartz", "raven", "saffron", "tundra", "umber", "velvet", "willow", "xenon", "yonder", "zephyr"];

const sentence = (pool: string[]) => fc.array(fc.constantFrom(...pool), { minLength: 3, maxLength: 6 }).map((w) => w.join(" "));
const uniqueItems = (pool: string[], min: number, max: number) =>
  fc.uniqueArray(sentence(pool), { minLength: min, maxLength: max });

type Op = "keep" | "edit" | "rewrite" | "delete";
const opArb = fc.constantFrom<Op>("keep", "keep", "edit", "rewrite", "delete");

const source = (id: string, items: string[]): ContentBlock => ({ id, type: "list", content: items }) as unknown as ContentBlock;
const doc = (blocks: ContentBlock[]): MatchDoc => ({ title: "T", blocks });

function derived(id: string, blockId: string, texts: string[], content: string): ContentBlock {
  return {
    id,
    type: "concept",
    content,
    origin: {
      method: "rule",
      refs: texts.map((text) => ({ kind: "item", blockId, text, aligned: text })),
      generatedHash: contentHash(content),
    },
  } as unknown as ContentBlock;
}

const itemsOf = (b: ContentBlock) => b.content as string[];

describe("Property 10: matching never guesses and never uses position alone", () => {
  // Feature: multi-view-ai-sync-formatting, Property 10
  it("a ref resolves only through exact text, the anchored diff or a unique clearly better similarity match", () => {
    fc.assert(
      fc.property(
        uniqueItems(WORDS, 2, 7),
        fc.array(opArb, { minLength: 7, maxLength: 7 }),
        uniqueItems(OTHER, 0, 3),
        fc.integer({ min: 0, max: 6 }),
        fc.boolean(),
        (prevItems, ops, inserts, refPick, moveInsertsToOtherBlock) => {
          const next: string[] = [];
          prevItems.forEach((t, i) => {
            const op = ops[i];
            if (op === "keep") next.push(t);
            else if (op === "edit") next.push(`${t} extra`);
            else if (op === "rewrite") next.push(`${OTHER[i % OTHER.length]} ${OTHER[(i + 3) % OTHER.length]} ${OTHER[(i + 5) % OTHER.length]}`);
          });
          const own = moveInsertsToOtherBlock ? next : [...next, ...inserts];
          const prevDoc = doc([source("src", prevItems), source("other", ["zzz unrelated"])]);
          const nextOther = moveInsertsToOtherBlock ? ["zzz unrelated", ...inserts] : ["zzz unrelated"];
          const nextDoc = doc([source("src", own), source("other", nextOther)]);
          const text = prevItems[refPick % prevItems.length];
          const ref = { kind: "item" as const, blockId: "src", text, aligned: text };
          const snapshot = JSON.stringify({ ref, prevDoc, nextDoc });

          const m = resolveRef(ref, prevDoc, nextDoc);

          expect(JSON.stringify({ ref, prevDoc, nextDoc })).toBe(snapshot); // nothing mutated, text unchanged
          const occursInNext = own.includes(text);
          if (occursInNext) {
            expect(m.status).toBe("exact");
            expect(m.target?.text).toBe(text);
          }
          if (!m.confident) {
            expect(["unresolved", "missing"]).toContain(m.status);
            expect(m.target).toBeUndefined();
            return;
          }
          const target = m.target!;
          const targetBlock = target.blockId === "src" ? own : nextOther;
          expect(targetBlock[target.itemIndex!]).toBe(target.text);
          switch (m.status) {
            case "exact":
              expect(occursInNext).toBe(true);
              break;
            case "relocated": {
              expect(occursInNext).toBe(false);
              expect(target.text).toBe(text);
              expect(target.blockId).toBe("other");
              expect(nextOther.filter((t) => t === text)).toHaveLength(1);
              break;
            }
            case "anchored":
              expect(occursInNext).toBe(false);
              expect(target.blockId).toBe("src");
              expect(prevItems.includes(target.text)).toBe(false);
              expect(similarity(text, target.text)).toBeGreaterThanOrEqual(ANCHOR_PAIR_MIN);
              break;
            case "similar": {
              expect(occursInNext).toBe(false);
              expect(target.blockId).toBe("src");
              const added = own.filter((t) => !prevItems.includes(t));
              const s = similarity(text, target.text);
              expect(s).toBeGreaterThanOrEqual(SIMILAR_MIN);
              for (const other of added) {
                if (other !== target.text) expect(s - similarity(text, other)).toBeGreaterThanOrEqual(MATCH_MARGIN);
              }
              break;
            }
            default:
              throw new Error(`unexpected confident status ${m.status}`);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Feature: multi-view-ai-sync-formatting, Property 10
  it("reordering never makes a ref resolve to a DIFFERENT source item; it may become unresolved; matching is not made more aggressive", () => {
    fc.assert(
      fc.property(
        uniqueItems(WORDS, 2, 7),
        fc.array(opArb, { minLength: 7, maxLength: 7 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 1000 }),
        (prevItems, ops, refPick, seed) => {
          const next: string[] = [];
          prevItems.forEach((t, i) => {
            if (ops[i] === "keep") next.push(t);
            else if (ops[i] === "edit") next.push(`${t} extra`);
          });
          fc.pre(new Set(next).size === next.length && next.length > 0);
          // Deterministic permutation of `next` from the seed.
          const perm = [...next];
          for (let i = perm.length - 1; i > 0; i--) {
            const j = (seed * (i + 7) + i) % (i + 1);
            [perm[i], perm[j]] = [perm[j], perm[i]];
          }
          const text = prevItems[refPick % prevItems.length];
          const ref = { kind: "item" as const, blockId: "src", text, aligned: text };
          const prevDoc = doc([source("src", prevItems)]);
          const a = resolveRef(ref, prevDoc, doc([source("src", next)]));
          const b = resolveRef(ref, prevDoc, doc([source("src", perm)]));
          // A reorder never moves a ref to a different text. An edited item can lose its anchored
          // match when the order changes (it then falls back to unresolved, never to another text).
          if (a.confident && b.confident) expect(b.target?.text).toBe(a.target?.text);
          if (a.status === "exact") {
            expect(b.status).toBe("exact");
            expect(b.target?.text).toBe(a.target?.text);
          }
          if (ops.slice(0, prevItems.length).every((o) => o === "keep" || o === "delete")) {
            expect(b.confident).toBe(a.confident);
            expect(b.target?.text).toBe(a.target?.text);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("Property 11: unresolved and missing statuses", () => {
  // Feature: multi-view-ai-sync-formatting, Property 11
  it("a deleted source leaves every derived block intact and shows missing", () => {
    fc.assert(
      fc.property(uniqueItems(WORDS, 1, 6), fc.integer({ min: 1, max: 3 }), (items, count) => {
        const derivedBlocks = Array.from({ length: count }, (_, i) => derived(`d${i}`, "src", [items[i % items.length]], `content ${i}`));
        const before = [source("src", items), ...derivedBlocks];
        const after = before.filter((b) => b.id !== "src");
        const snapshot = JSON.stringify(derivedBlocks);
        const d = { title: "T", blocks: after } as unknown as Parameters<typeof linkStatus>[1];
        for (const b of derivedBlocks) expect(linkStatus(b, d)).toBe("missing");
        expect(after.filter((b) => b.origin)).toHaveLength(count);
        expect(JSON.stringify(after.filter((b) => b.origin))).toBe(snapshot);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: multi-view-ai-sync-formatting, Property 11
  it("a source change with no confident match keeps the derived block and shows missing or unresolved", () => {
    fc.assert(
      fc.property(uniqueItems(WORDS, 1, 5), uniqueItems([...WORDS, ...OTHER], 0, 5), fc.integer({ min: 0, max: 4 }), (items, nextItems, pick) => {
        const text = items[pick % items.length];
        fc.pre(!nextItems.includes(text));
        const d = derived("d", "src", [text], "derived content");
        const snapshot = JSON.stringify(d);
        const blocks = [source("src", nextItems), d];
        const documentNow = { title: "T", blocks } as unknown as Parameters<typeof linkStatus>[1];
        // The ref's own text is the previous version, as in linkStatus.
        const m = resolveRef(d.origin!.refs[0], doc([source("src", [text])]), doc(blocks));
        const status = linkStatus(d, documentNow);
        if (!m.confident) {
          expect(["missing", "unresolved"]).toContain(status);
          expect(status).toBe(m.status);
        } else {
          expect(status).toBe("source-changed");
        }
        expect(JSON.stringify(d)).toBe(snapshot);
        expect(blocks.filter((b) => b.origin)).toHaveLength(1);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: multi-view-ai-sync-formatting, Property 11
  it("an emptied source (no items) is missing, and the derived block stays", () => {
    fc.assert(
      fc.property(uniqueItems(WORDS, 1, 4), (items) => {
        const d = derived("d", "src", items, "kept");
        const snapshot = JSON.stringify(d);
        const documentNow = { title: "T", blocks: [source("src", []), d] } as unknown as Parameters<typeof linkStatus>[1];
        expect(linkStatus(d, documentNow)).toBe("missing");
        expect(JSON.stringify(d)).toBe(snapshot);
        expect(itemsOf(documentNow.blocks[0])).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
