// Shared fast-check generators and helpers for the omni-ai-assistant tests.
//
// Id conventions keep generated content from colliding:
//   Document items        b<N>, r<N>
//   arbValidChangeSet     new-b<N>, new-r<N>
//   arbManualEdit         manual-b<N>, manual-r<N>
//   arbViewContent        gen-b<N>, gen-r<N>
//   arbModelOutput        tmp-b<N>, tmp-r<N> (temporary ids, rewritten by assignIds)
import fc from "fast-check";
import type { ChangeSet, ModelResponse, Operation, ViewId } from "@shared/assistant/changeSet";
import { relationshipOwner } from "@shared/document/ownership";
import type {
  BlockType,
  ContentBlock,
  NodePosition,
  OmniDocument,
  Relationship,
} from "@shared/document/types";
import {
  addRelationship,
  deleteRelationship,
  insertBlockAt,
  setNodePosition,
  updateBlock,
  updateRelationship,
} from "../../core/document/operations";

// ---------------------------------------------------------------------------
// Primitives and content seeds
// ---------------------------------------------------------------------------

const BLOCK_TYPES: readonly BlockType[] = [
  "heading",
  "paragraph",
  "list",
  "table",
  "concept",
  "process",
  "decision",
];
const REL_TYPES: readonly Relationship["type"][] = ["parent-child", "related", "next", "branch"];

const arbWord = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const arbText = fc
  .array(arbWord, { minLength: 1, maxLength: 3 })
  .map((words) => words.join(" "));
const arbBlockType = fc.constantFrom(...BLOCK_TYPES);
const arbRelType = fc.constantFrom(...REL_TYPES);
const arbLevel = fc.constantFrom<1 | 2 | 3>(1, 2, 3);

/** Raw material from which content of any Block type is built deterministically. */
type ContentSeed = {
  text: string;
  items: string[];
  cols: number;
  rowCount: number;
  cells: string[];
  level: 1 | 2 | 3;
  ordered: boolean;
};

const arbContentSeed: fc.Arbitrary<ContentSeed> = fc.record({
  text: arbText,
  items: fc.array(arbText, { minLength: 1, maxLength: 3 }),
  cols: fc.integer({ min: 1, max: 3 }),
  rowCount: fc.integer({ min: 1, max: 3 }),
  cells: fc.array(arbWord, { minLength: 12, maxLength: 12 }),
  level: arbLevel,
  ordered: fc.boolean(),
});

function tableContent(seed: ContentSeed): { columns: string[]; rows: string[][] } {
  const columns = Array.from({ length: seed.cols }, (_, i) => `${seed.cells[i]}-h${i}`);
  const rows = Array.from({ length: seed.rowCount }, (_, r) =>
    Array.from({ length: seed.cols }, (_, c) => seed.cells[(r * seed.cols + c) % seed.cells.length]),
  );
  return { columns, rows };
}

function contentFor(type: BlockType, seed: ContentSeed): ContentBlock["content"] {
  if (type === "list") return seed.items;
  if (type === "table") return tableContent(seed);
  return seed.text;
}

function blockFields(
  type: BlockType,
  seed: ContentSeed,
): Pick<ContentBlock, "type" | "content" | "level" | "ordered"> {
  return {
    type,
    content: contentFor(type, seed),
    ...(type === "heading" ? { level: seed.level } : {}),
    ...(type === "list" ? { ordered: seed.ordered } : {}),
  };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Returns `next`, altered when it equals `previous` so an update is a real change. */
function differing(previous: unknown, next: ContentBlock["content"]): ContentBlock["content"] {
  if (!sameJson(previous, next)) return next;
  if (typeof next === "string") return `${next}!`;
  if (Array.isArray(next)) return [...next, "!"];
  return { columns: ["changed"], rows: [] };
}

// ---------------------------------------------------------------------------
// arbDocument
// ---------------------------------------------------------------------------

const arbIso = fc.integer({ min: 0, max: 4_000_000_000_000 }).map((ms) => new Date(ms).toISOString());
const arbPosition: fc.Arbitrary<NodePosition> = fc.record({
  x: fc.integer({ min: -500, max: 500 }),
  y: fc.integer({ min: -500, max: 500 }),
});

/** Valid Documents (they satisfy `OmniDocumentSchema`) with 0 to 8 Blocks and valid Relationships. */
export const arbDocument: fc.Arbitrary<OmniDocument> = fc
  .record({
    title: arbText,
    createdAt: arbIso,
    updatedAt: arbIso,
    blocks: fc.array(fc.record({ type: arbBlockType, seed: arbContentSeed }), { maxLength: 8 }),
    relSeeds: fc.array(
      fc.record({
        s: fc.nat(),
        t: fc.nat(),
        type: arbRelType,
        label: fc.option(arbWord, { nil: undefined }),
      }),
      { maxLength: 8 },
    ),
    positioned: fc.array(fc.record({ mindMap: fc.option(arbPosition, { nil: undefined }), flowchart: fc.option(arbPosition, { nil: undefined }) }), { maxLength: 8 }),
    withViews: fc.boolean(),
  })
  .map(({ title, createdAt, updatedAt, blocks, relSeeds, positioned, withViews }): OmniDocument => {
    const docBlocks: ContentBlock[] = blocks.map((b, i) => ({ id: `b${i}`, ...blockFields(b.type, b.seed) }));

    const relationships: Relationship[] = [];
    const seen = new Set<string>();
    if (docBlocks.length >= 2) {
      for (const seed of relSeeds) {
        const source = docBlocks[seed.s % docBlocks.length].id;
        const target = docBlocks[seed.t % docBlocks.length].id;
        const key = `${source}|${target}|${seed.type}`;
        if (source === target || seen.has(key)) continue;
        seen.add(key);
        relationships.push({
          id: `r${relationships.length}`,
          sourceBlockId: source,
          targetBlockId: target,
          type: seed.type,
          ...(seed.label !== undefined ? { label: seed.label } : {}),
        });
      }
    }

    const views: OmniDocument["views"] = {};
    if (withViews) {
      const mindMap: Record<string, NodePosition> = {};
      const flowchart: Record<string, NodePosition> = {};
      docBlocks.forEach((block, i) => {
        const p = positioned[i];
        if (p?.mindMap) mindMap[block.id] = p.mindMap;
        if (p?.flowchart) flowchart[block.id] = p.flowchart;
      });
      views.mindMap = { nodePositions: mindMap };
      views.flowchart = { nodePositions: flowchart };
    }

    return {
      id: "doc-1",
      title,
      schemaVersion: 1,
      createdAt,
      updatedAt,
      blocks: docBlocks,
      relationships,
      views,
    };
  });

// ---------------------------------------------------------------------------
// arbValidChangeSet
// ---------------------------------------------------------------------------

type BlockRole = "none" | "update" | "delete" | "move";
type RelRole = "none" | "update" | "delete";

function blockSnapshotOf(block: ContentBlock) {
  return {
    type: block.type,
    content: block.content,
    ...(block.level !== undefined ? { level: block.level } : {}),
    ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
  };
}

function relationshipSnapshotOf(rel: Relationship) {
  return {
    sourceBlockId: rel.sourceBlockId,
    targetBlockId: rel.targetBlockId,
    type: rel.type,
    ...(rel.label !== undefined ? { label: rel.label } : {}),
  };
}

/**
 * Change_Sets that `applyChangeSet` accepts for `doc`: every referenced id exists, every
 * `expected` matches `doc`, no item is targeted twice, Relationships touched by an
 * update or delete are not cascaded away by a Block deletion, and new Relationships
 * are valid (no self link, no duplicate, endpoints exist).
 */
export function arbValidChangeSet(doc: OmniDocument): fc.Arbitrary<ChangeSet> {
  const nB = doc.blocks.length;
  const nR = doc.relationships.length;
  const sized = <T>(a: fc.Arbitrary<T>, n: number) => fc.array(a, { minLength: n, maxLength: n });

  return fc
    .record({
      blockRoles: sized(
        fc.constantFrom<BlockRole>("none", "none", "update", "update", "delete", "move"),
        nB,
      ),
      blockSeeds: sized(arbContentSeed, nB),
      moveTargets: sized(fc.nat({ max: 12 }), nB),
      relRoles: sized(fc.constantFrom<RelRole>("none", "update", "delete"), nR),
      relLabels: sized(arbWord, nR),
      newBlocks: fc.array(
        fc.record({
          type: arbBlockType,
          seed: arbContentSeed,
          index: fc.option(fc.nat({ max: 12 }), { nil: undefined }),
        }),
        { maxLength: 3 },
      ),
      newRels: fc.array(
        fc.record({
          s: fc.nat(),
          t: fc.nat(),
          type: arbRelType,
          label: fc.option(arbWord, { nil: undefined }),
        }),
        { maxLength: 3 },
      ),
      title: fc.option(arbText, { nil: undefined }),
    })
    .map((g): ChangeSet => {
      const updates: Operation[] = [];
      const deletedBlockOps: Operation[] = [];
      const moves: Operation[] = [];
      const deletedIds = new Set<string>();

      doc.blocks.forEach((block, i) => {
        const role = g.blockRoles[i];
        if (role === "update") {
          const seed = g.blockSeeds[i];
          updates.push({
            op: "updateBlock",
            id: block.id,
            expected: blockSnapshotOf(block),
            changes: {
              content: differing(block.content, contentFor(block.type, seed)),
              ...(block.type === "heading" ? { level: seed.level } : {}),
            },
          });
        } else if (role === "delete") {
          deletedIds.add(block.id);
          deletedBlockOps.push({
            op: "deleteBlock",
            id: block.id,
            expected: blockSnapshotOf(block),
          });
        } else if (role === "move") {
          moves.push({ op: "moveBlock", id: block.id, toIndex: g.moveTargets[i] });
        }
      });

      const relUpdates: Operation[] = [];
      const relDeletes: Operation[] = [];
      doc.relationships.forEach((rel, i) => {
        if (deletedIds.has(rel.sourceBlockId) || deletedIds.has(rel.targetBlockId)) return;
        let role = g.relRoles[i];
        // A stored cross-owner relationship is kept as it is and never updated (NR3.8).
        if (role === "update" && relationshipOwner(doc, rel) === null) role = "none";
        if (role === "update") {
          const word = g.relLabels[i];
          relUpdates.push({
            op: "updateRelationship",
            id: rel.id,
            expected: relationshipSnapshotOf(rel),
            changes: { label: rel.label === word ? `${word}x` : word },
          });
        } else if (role === "delete") {
          relDeletes.push({
            op: "deleteRelationship",
            id: rel.id,
            expected: relationshipSnapshotOf(rel),
          });
        }
      });

      const adds: Operation[] = [];
      const poolIds = doc.blocks.map((b) => b.id).filter((id) => !deletedIds.has(id));
      const poolBlocks = doc.blocks.map((b) => ({ id: b.id, type: b.type }));
      g.newBlocks.forEach((nb, k) => {
        const id = `new-b${k}`;
        poolIds.push(id);
        poolBlocks.push({ id, type: nb.type });
        adds.push({
          op: "addBlock",
          block: { id, ...blockFields(nb.type, nb.seed) },
          ...(nb.index !== undefined ? { index: nb.index } : {}),
        });
      });

      const usedKeys = new Set(
        doc.relationships.map((r) => `${r.sourceBlockId}|${r.targetBlockId}|${r.type}`),
      );
      let relCount = 0;
      if (poolIds.length >= 2) {
        for (const nr of g.newRels) {
          const source = poolIds[nr.s % poolIds.length];
          const target = poolIds[nr.t % poolIds.length];
          const key = `${source}|${target}|${nr.type}`;
          if (source === target || usedKeys.has(key)) continue;
          // A relationship joins blocks of one view only (NR3.7).
          if (relationshipOwner({ blocks: poolBlocks }, { sourceBlockId: source, targetBlockId: target }) === null) continue;
          usedKeys.add(key);
          adds.push({
            op: "addRelationship",
            relationship: {
              id: `new-r${relCount++}`,
              sourceBlockId: source,
              targetBlockId: target,
              type: nr.type,
              ...(nr.label !== undefined ? { label: nr.label } : {}),
            },
          });
        }
      }

      const titleOps: Operation[] = [];
      if (g.title !== undefined) {
        titleOps.push({
          op: "setTitle",
          title: g.title === doc.title ? `${g.title}x` : g.title,
          expectedTitle: doc.title,
        });
      }

      return {
        operations: [
          ...updates,
          ...relUpdates,
          ...relDeletes,
          ...deletedBlockOps,
          ...adds,
          ...moves,
          ...titleOps,
        ],
      };
    });
}

// ---------------------------------------------------------------------------
// arbManualEdit
// ---------------------------------------------------------------------------

export type ManualEdit =
  | { kind: "updateBlock"; id: string; content: string }
  | { kind: "addBlock"; id: string; type: BlockType; content: ContentBlock["content"] }
  | { kind: "updateRelationship"; id: string; label: string }
  | { kind: "deleteRelationship"; id: string }
  | {
      kind: "addRelationship";
      id: string;
      sourceBlockId: string;
      targetBlockId: string;
      type: Relationship["type"];
    }
  | {
      kind: "setNodePosition";
      view: "mindMap" | "flowchart";
      blockId: string;
      position: NodePosition;
    };

/**
 * Manual edits made after a Change_Set was applied. `doc` is the Document after the
 * apply; `touchedKeys` are the `UndoRecord.touched` keys ("block:<id>", "rel:<id>",
 * "title"). Edits never target a touched item. They update string content of untouched
 * Blocks, add Blocks (appended), change or delete untouched Relationships, add
 * Relationships that have a new manual Block as one endpoint, and set node positions.
 * Untouched Blocks are never deleted, so Relationships that an undo restores keep
 * their endpoints. The array may be empty.
 */
export function arbManualEdit(
  doc: OmniDocument,
  touchedKeys: Iterable<string>,
): fc.Arbitrary<ManualEdit[]> {
  const touched = new Set(touchedKeys);
  const blocks = doc.blocks.filter((b) => !touched.has(`block:${b.id}`));
  const rels = doc.relationships.filter((r) => !touched.has(`rel:${r.id}`));
  const sized = <T>(a: fc.Arbitrary<T>, n: number) => fc.array(a, { minLength: n, maxLength: n });

  return fc
    .record({
      blockRoles: sized(fc.constantFrom("none", "update", "position"), blocks.length),
      blockText: sized(arbText, blocks.length),
      positions: sized(arbPosition, blocks.length),
      positionViews: sized(fc.constantFrom<"mindMap" | "flowchart">("mindMap", "flowchart"), blocks.length),
      relRoles: sized(fc.constantFrom("none", "update", "delete"), rels.length),
      relLabels: sized(arbWord, rels.length),
      newBlocks: fc.array(fc.record({ type: arbBlockType, seed: arbContentSeed }), { maxLength: 2 }),
      newRels: fc.array(
        fc.record({ m: fc.nat(), other: fc.nat(), type: arbRelType, reverse: fc.boolean() }),
        { maxLength: 2 },
      ),
    })
    .map((g): ManualEdit[] => {
      const edits: ManualEdit[] = [];
      blocks.forEach((block, i) => {
        const role = g.blockRoles[i];
        // Only string content is edited inline, as in the editors.
        if (role === "update" && typeof block.content === "string") {
          const text = g.blockText[i];
          edits.push({ kind: "updateBlock", id: block.id, content: text === block.content ? `${text}!` : text });
        } else if (role === "position") {
          edits.push({
            kind: "setNodePosition",
            view: g.positionViews[i],
            blockId: block.id,
            position: g.positions[i],
          });
        }
      });
      rels.forEach((rel, i) => {
        const role = g.relRoles[i];
        if (role === "update") {
          const word = g.relLabels[i];
          edits.push({ kind: "updateRelationship", id: rel.id, label: rel.label === word ? `${word}x` : word });
        } else if (role === "delete") {
          edits.push({ kind: "deleteRelationship", id: rel.id });
        }
      });
      const manualIds: string[] = [];
      g.newBlocks.forEach((nb, k) => {
        const id = `manual-b${k}`;
        manualIds.push(id);
        edits.push({ kind: "addBlock", id, type: nb.type, content: contentFor(nb.type, nb.seed) });
      });
      if (manualIds.length > 0) {
        const others = [...blocks.map((b) => b.id), ...manualIds];
        const used = new Set<string>();
        g.newRels.forEach((nr, k) => {
          const manual = manualIds[nr.m % manualIds.length];
          const other = others[nr.other % others.length];
          if (manual === other) return;
          const [source, target] = nr.reverse ? [other, manual] : [manual, other];
          const key = `${source}|${target}|${nr.type}`;
          if (used.has(key)) return;
          used.add(key);
          edits.push({
            kind: "addRelationship",
            id: `manual-r${k}`,
            sourceBlockId: source,
            targetBlockId: target,
            type: nr.type,
          });
        });
      }
      return edits;
    });
}

/** Applies manual edits with the core operations the editors use. */
export function applyManualEdits(doc: OmniDocument, edits: ManualEdit[]): OmniDocument {
  let cur = doc;
  for (const edit of edits) {
    switch (edit.kind) {
      case "updateBlock":
        cur = updateBlock(cur, edit.id, { content: edit.content });
        break;
      case "addBlock":
        cur = insertBlockAt(cur, cur.blocks.length, {
          id: edit.id,
          type: edit.type,
          content: edit.content,
        }).document;
        break;
      case "updateRelationship":
        cur = updateRelationship(cur, edit.id, { label: edit.label });
        break;
      case "deleteRelationship":
        cur = deleteRelationship(cur, edit.id);
        break;
      case "addRelationship": {
        const result = addRelationship(
          cur,
          edit.sourceBlockId,
          edit.targetBlockId,
          edit.type,
          undefined,
          edit.id,
        );
        if (result.ok) cur = result.document;
        break;
      }
      case "setNodePosition":
        cur = setNodePosition(cur, edit.view, edit.blockId, edit.position);
        break;
    }
  }
  return cur;
}

// ---------------------------------------------------------------------------
// arbViewContent
// ---------------------------------------------------------------------------

type ContentOptions = {
  /** Grid only: the generated content is tabular and must include a table. */
  tabular?: boolean;
};

const addBlockOp = (id: string, fields: ReturnType<typeof blockFields>): Operation => ({
  op: "addBlock",
  block: { id, ...fields },
});

const addRelOp = (
  id: string,
  sourceBlockId: string,
  targetBlockId: string,
  type: Relationship["type"],
  label?: string,
): Operation => ({
  op: "addRelationship",
  relationship: {
    id,
    sourceBlockId,
    targetBlockId,
    type,
    ...(label !== undefined ? { label } : {}),
  },
});

const arbSeeds = (min: number, max: number) =>
  fc.array(arbContentSeed, { minLength: min, maxLength: max });

function textOrGridContent(view: "text" | "grid", opts: ContentOptions): fc.Arbitrary<ChangeSet> {
  const types: BlockType[] =
    view === "grid" ? ["heading", "paragraph", "list", "table"] : ["heading", "paragraph", "list"];
  return fc
    .record({
      seeds: arbSeeds(1, 5),
      types: fc.array(fc.constantFrom(...types), { minLength: 5, maxLength: 5 }),
    })
    .map(({ seeds, types: picked }): ChangeSet => {
      const kinds = seeds.map((_, i) => picked[i]);
      // Several sections need a heading (text.heading-present).
      if (kinds.length >= 2 && !kinds.includes("heading")) kinds[0] = "heading";
      if (view === "grid" && opts.tabular && !kinds.includes("table")) kinds[kinds.length - 1] = "table";
      return {
        operations: kinds.map((type, i) => addBlockOp(`gen-b${i}`, blockFields(type, seeds[i]))),
      };
    });
}

function mindMapContent(): fc.Arbitrary<ChangeSet> {
  return fc
    .record({
      seeds: arbSeeds(2, 6),
      parents: fc.array(fc.nat(), { minLength: 6, maxLength: 6 }),
      links: fc.array(fc.record({ a: fc.nat(), b: fc.nat() }), { maxLength: 2 }),
    })
    .map(({ seeds, parents, links }): ChangeSet => {
      const ops: Operation[] = seeds.map((seed, i) => addBlockOp(`gen-b${i}`, blockFields("concept", seed)));
      let n = 0;
      for (let j = 1; j < seeds.length; j++) {
        ops.push(addRelOp(`gen-r${n++}`, `gen-b${parents[j] % j}`, `gen-b${j}`, "parent-child"));
      }
      const used = new Set<string>();
      for (const link of links) {
        const a = link.a % seeds.length;
        const b = link.b % seeds.length;
        const key = `${a}|${b}`;
        if (a === b || used.has(key)) continue;
        used.add(key);
        ops.push(addRelOp(`gen-r${n++}`, `gen-b${a}`, `gen-b${b}`, "related"));
      }
      return { operations: ops };
    });
}

function flowchartContent(): fc.Arbitrary<ChangeSet> {
  return fc
    .record({
      seeds: arbSeeds(2, 6),
      decision: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
      parents: fc.array(fc.nat(), { minLength: 6, maxLength: 6 }),
      labels: fc.array(arbWord, { minLength: 12, maxLength: 12 }),
    })
    .map(({ seeds, decision, parents, labels }): ChangeSet => {
      const n = seeds.length;
      // A decision needs two later blocks to branch to.
      const isDecision = seeds.map((_, i) => decision[i] && i + 2 < n);
      const ops: Operation[] = seeds.map((seed, i) =>
        addBlockOp(`gen-b${i}`, blockFields(isDecision[i] ? "decision" : "process", seed)),
      );
      const edges = new Map<string, { s: number; t: number }>();
      const addEdge = (s: number, t: number) => edges.set(`${s}|${t}`, { s, t });
      // Every block after the first has an incoming edge from an earlier block.
      for (let j = 1; j < n; j++) addEdge(parents[j] % j, j);
      for (let i = 0; i < n; i++) {
        if (isDecision[i]) {
          addEdge(i, i + 1);
          addEdge(i, i + 2);
        }
      }
      let k = 0;
      for (const { s, t } of edges.values()) {
        if (isDecision[s]) {
          ops.push(addRelOp(`gen-r${k}`, `gen-b${s}`, `gen-b${t}`, "branch", labels[k % labels.length]));
        } else {
          ops.push(addRelOp(`gen-r${k}`, `gen-b${s}`, `gen-b${t}`, "next"));
        }
        k++;
      }
      return { operations: ops };
    });
}

/**
 * Change_Sets that add content satisfying the structural rules of `view`
 * (`validateModeConformance` returns ok for them). They contain only `addBlock` and
 * `addRelationship` operations with ids `gen-b<N>` / `gen-r<N>`, so they apply to any
 * `arbDocument`.
 */
export function arbViewContent(view: ViewId, opts: ContentOptions = {}): fc.Arbitrary<ChangeSet> {
  switch (view) {
    case "text":
    case "grid":
      return textOrGridContent(view, opts);
    case "mindmap":
      return mindMapContent();
    case "flowchart":
      return flowchartContent();
  }
}

// ---------------------------------------------------------------------------
// arbModelOutput
// ---------------------------------------------------------------------------

/**
 * Valid model outputs (`ModelResponseSchema`) that add content with temporary ids
 * `tmp-b<N>` / `tmp-r<N>`. Relationships reference only temporary Block ids. May include a
 * `setTitle`.
 */
export const arbModelOutput: fc.Arbitrary<ModelResponse> = fc
  .record({
    reply: arbText,
    intent: fc.option(fc.constantFrom("generate", "edit", "explain", "convert"), { nil: undefined }),
    tabular: fc.option(fc.boolean(), { nil: undefined }),
    blocks: fc.array(fc.record({ type: arbBlockType, seed: arbContentSeed }), { maxLength: 5 }),
    rels: fc.array(
      fc.record({ s: fc.nat(), t: fc.nat(), type: arbRelType, label: fc.option(arbWord, { nil: undefined }) }),
      { maxLength: 4 },
    ),
    title: fc.option(arbText, { nil: undefined }),
  })
  .map((g): ModelResponse => {
    const operations: ModelResponse["operations"] = g.blocks.map((b, i) => ({
      op: "addBlock" as const,
      block: { id: `tmp-b${i}`, ...blockFields(b.type, b.seed) },
    }));
    if (g.blocks.length >= 2) {
      const used = new Set<string>();
      let k = 0;
      for (const r of g.rels) {
        const s = r.s % g.blocks.length;
        const t = r.t % g.blocks.length;
        const key = `${s}|${t}|${r.type}`;
        if (s === t || used.has(key)) continue;
        used.add(key);
        operations.push({
          op: "addRelationship",
          relationship: {
            id: `tmp-r${k++}`,
            sourceBlockId: `tmp-b${s}`,
            targetBlockId: `tmp-b${t}`,
            type: r.type,
            ...(r.label !== undefined ? { label: r.label } : {}),
          },
        });
      }
    }
    if (g.title !== undefined) operations.push({ op: "setTitle", title: g.title });
    return {
      reply: g.reply,
      operations,
      ...(g.intent !== undefined ? { intent: g.intent } : {}),
      ...(g.tabular !== undefined ? { tabular: g.tabular } : {}),
    };
  });

// ---------------------------------------------------------------------------
// documentsEqualIgnoringTimestamps
// ---------------------------------------------------------------------------

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => deepEqual(item, b[i]))
    );
  }
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
    for (const key of keys) {
      if (!deepEqual(ra[key], rb[key])) return false;
    }
    return true;
  }
  return false;
}

/**
 * Deep equality of two Documents with `updatedAt` excluded (every core operation stamps a
 * new one). `createdAt` is compared. Keys whose value is `undefined` equal absent keys.
 */
export function documentsEqualIgnoringTimestamps(a: OmniDocument, b: OmniDocument): boolean {
  const { updatedAt: _a, ...restA } = a;
  const { updatedAt: _b, ...restB } = b;
  void _a;
  void _b;
  return deepEqual(restA, restB);
}
