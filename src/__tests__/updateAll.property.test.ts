// T6.21, P8: "Update all unedited" selects only eligible blocks. Design 17 P8.
// **Validates: Requirements NR4.4, NR4.5, NR4.15, NR4.16**
// Pure: no server, no Gemini, no store.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isVisibleIn, type OwnerView } from "../core/document/ownership";
import type { ContentBlock, OmniDocument } from "../core/document/types";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import { contentHash } from "../core/views/linkStatus";
import { planUpdate, planUpdateAllUnedited, type SyncContext } from "../core/views/sync";

const CONFIDENT = new Set(["exact", "anchored", "relocated"]);

function sourceDoc(l1: string[], s1: string[], g1: string[]): OmniDocument {
  return {
    id: "doc-1",
    title: "Tea and plants",
    schemaVersion: 1,
    createdAt: "x",
    updatedAt: "x",
    relationships: [],
    views: {},
    blocks: [
      { id: "h1", type: "heading", level: 1, content: "Photosynthesis" },
      { id: "L1", type: "list", content: l1 },
      { id: "h2", type: "heading", level: 2, content: "Steps to brew tea" },
      { id: "S1", type: "list", ordered: true, content: s1 },
      { id: "h3", type: "heading", level: 2, content: "Glossary" },
      { id: "G1", type: "list", content: g1 },
    ],
  } as unknown as OmniDocument;
}

const L1 = ["Light reactions capture energy from sunlight", "Calvin cycle builds sugar from carbon dioxide"];
const S1 = ["Boil the water", "Add tea leaves", "Pour the water and wait"];
const G1 = ["Stomata: pores for gas exchange", "Xylem: carries water upward", "Phloem: carries sugar around"];

const added = (r: { changeSet: { operations: Array<{ op: string; block?: ContentBlock }> } }) =>
  r.changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block] : []));

function derivedDoc(): OmniDocument {
  const src = sourceDoc(L1, S1, G1);
  return { ...src, blocks: [...src.blocks, ...added(extractMindMap(src)), ...added(extractFlowchart(src)), ...added(extractGrid(src))] };
}

const BASE = derivedDoc();
const DERIVED_IDS = BASE.blocks.filter((b) => b.origin).map((b) => b.id);

type Mutation = "none" | "edit" | "dropHash" | "detach" | "aiNew" | "ai" | "pending";
const MUTATIONS: Mutation[] = ["none", "edit", "dropHash", "detach", "aiNew", "ai", "pending"];

// Source edits change item text, order or presence, so refs end up exact, relocated, similar, unresolved or missing.
const POOL = [...L1, ...S1, ...G1, "Calvin cycle builds glucose from carbon dioxide", "Add the tea leaves", "Light reactions store energy", "Brand new item"];
const itemsArb = (base: string[]) => fc.oneof(fc.constant(base), fc.array(fc.constantFrom(...POOL), { minLength: 0, maxLength: 4 }));

const scenario = fc.record({
  l1: itemsArb(L1),
  s1: itemsArb(S1),
  g1: itemsArb(G1),
  mutations: fc.array(fc.constantFrom(...MUTATIONS), { minLength: DERIVED_IDS.length, maxLength: DERIVED_IDS.length }),
  view: fc.constantFrom<OwnerView>("text", "grid", "mindmap", "flowchart"),
  titleChanged: fc.boolean(),
});

function build(s: { l1: string[]; s1: string[]; g1: string[]; mutations: Mutation[]; titleChanged: boolean }) {
  const mutationOf = new Map(DERIVED_IDS.map((id, i) => [id, s.mutations[i]]));
  const pending = new Set<string>();
  const blocks = BASE.blocks.map((b): ContentBlock => {
    if (b.id === "L1") return { ...b, content: s.l1 };
    if (b.id === "S1") return { ...b, content: s.s1 };
    if (b.id === "G1") return { ...b, content: s.g1 };
    const m = mutationOf.get(b.id);
    if (!m || !b.origin) return b;
    const isTable = b.type === "table";
    switch (m) {
      case "edit":
        return isTable ? b : ({ ...b, content: `${String(b.content)} (edited)` } as ContentBlock);
      case "dropHash": {
        const { generatedHash: _g, ...origin } = b.origin;
        void _g;
        return { ...b, origin };
      }
      case "detach":
        return { ...b, origin: { ...b.origin, detached: true } };
      case "aiNew":
        return { ...b, origin: { ...b.origin, method: "ai-new" } } as ContentBlock;
      case "ai":
        return isTable ? b : ({ ...b, origin: { ...b.origin, method: "ai" } } as ContentBlock);
      case "pending":
        pending.add(b.id);
        return b;
      default:
        return b;
    }
  });
  const doc = { ...BASE, title: s.titleChanged ? "A different title" : BASE.title, blocks } as OmniDocument;
  const ctx: SyncContext = { hasPendingDraft: (id) => pending.has(id) };
  return { doc, ctx, pending };
}

describe("P8: Update all unedited selects only eligible blocks", () => {
  it("the plan holds exactly the eligible blocks, never edited, baseline-unknown, ai-new, detached, pending or low-confidence ones", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { doc, ctx, pending } = build(s);
        const result = planUpdateAllUnedited(doc, s.view, ctx);
        const planned = new Set(result.plans.map((p) => p.blockId));
        const skipped = new Map(result.skipped.map((x) => [x.blockId, x.reason]));

        for (const b of doc.blocks) {
          const visible = !!b.origin && isVisibleIn(b, s.view);
          if (!visible) {
            // Blocks the view does not show are not considered at all.
            expect(planned.has(b.id) || skipped.has(b.id)).toBe(false);
            continue;
          }
          const origin = b.origin!;
          const isTable = b.type === "table";
          const hash = origin.generatedHash;
          const unedited = isTable || (hash !== undefined && hash === contentHash(b.content));
          const preconditions =
            !origin.detached &&
            origin.method !== "ai-new" &&
            !pending.has(b.id) &&
            hash !== undefined &&
            unedited;

          if (planned.has(b.id)) {
            // Included: every precondition holds and every ref is exact, anchored or relocated.
            expect(preconditions).toBe(true);
            const plan = result.plans.find((p) => p.blockId === b.id)!;
            if (!isTable) expect(plan.refs.every((r) => CONFIDENT.has(r.status))).toBe(true);
            expect(skipped.has(b.id)).toBe(false);
            continue;
          }

          // Not included: a failed precondition always carries its reason (never silently dropped).
          if (origin.detached) expect(skipped.get(b.id)).toBe("detached");
          else if (origin.method === "ai-new") expect(skipped.get(b.id)).toBe("ai-new");
          else if (pending.has(b.id)) expect(skipped.get(b.id)).toBe("pending-draft");
          else if (hash === undefined) expect(skipped.get(b.id)).toBe("baseline-unknown");
          else if (!unedited) expect(skipped.get(b.id)).toBe("edited");

          // Completeness: a block that passes the preconditions and would update with confident
          // refs only is in the plan. "no-change" blocks are neither planned nor listed.
          if (preconditions && !isTable) {
            const single = planUpdate([b.id], doc, { ...ctx, view: s.view })[0];
            if (single.ok) expect(single.refs.some((r) => !CONFIDENT.has(r.status))).toBe(true);
            else if (!skipped.has(b.id)) expect(single.reason).toBe("no-change");
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it("an untouched derived document with a changed source plans every confident block and nothing is edited", () => {
    const doc = sourceDoc(
      ["Light reactions capture energy from sunlight", "Calvin cycle builds glucose from carbon dioxide"],
      S1,
      G1,
    );
    const changed = { ...BASE, blocks: BASE.blocks.map((b) => (b.id === "L1" ? { ...b, content: doc.blocks[1].content } : b)) } as OmniDocument;
    const r = planUpdateAllUnedited(changed, "mindmap");
    expect(r.plans.length).toBeGreaterThan(0);
    expect(r.skipped.some((x) => x.reason === "edited")).toBe(false);
  });
});
