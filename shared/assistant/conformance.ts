import type { ContentBlock, OmniDocument, Relationship } from "../document/types";
import type { ChangeSet, ViewId } from "./changeSet";

export type Violation = { rule: string; message: string; ids?: string[] };
export type ConformanceResult = { ok: true } | { ok: false; violations: Violation[] };
export type ConformanceOptions = {
  /** True when the generated content is tabular. Enables `grid.table-present`. */
  tabular?: boolean;
};

const MAX_TABLE_ROWS = 100;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * Canonical table shape over `unknown`: non-empty `columns` and a `rows` list of
 * string lists whose length equals `columns.length`. Re-implemented here because
 * `tableUtils` lives under `src`, which `shared` must not import.
 */
export function isCanonicalTableShape(content: unknown): boolean {
  if (!isRecord(content)) return false;
  const { columns, rows } = content;
  if (!isStringArray(columns) || columns.length === 0) return false;
  if (!Array.isArray(rows)) return false;
  return rows.every((row) => isStringArray(row) && row.length === columns.length);
}

type Added = {
  blocks: ContentBlock[];
  blockIds: Set<string>;
  relationships: Relationship[];
};

type RuleContext = {
  added: Added;
  doc: OmniDocument;
  opts: ConformanceOptions;
};

type Rule = (ctx: RuleContext) => Violation[];

function collectAdded(changeSet: ChangeSet, doc: OmniDocument): Added {
  const blockById = new Map(doc.blocks.map((b) => [b.id, b]));
  const relById = new Map(doc.relationships.map((r) => [r.id, r]));
  const blocks: ContentBlock[] = [];
  const relationships: Relationship[] = [];
  const seenB = new Set<string>();
  const seenR = new Set<string>();
  for (const op of changeSet.operations) {
    if (op.op === "addBlock") {
      const found = blockById.get(op.block.id);
      if (found && !seenB.has(found.id)) {
        seenB.add(found.id);
        blocks.push(found);
      }
    } else if (op.op === "addRelationship") {
      const found = relById.get(op.relationship.id);
      if (found && !seenR.has(found.id)) {
        seenR.add(found.id);
        relationships.push(found);
      }
    }
  }
  return { blocks, blockIds: seenB, relationships };
}

function onlyTypes(rule: string, allowed: readonly string[], label: string): Rule {
  return ({ added }) => {
    const bad = added.blocks.filter((b) => !allowed.includes(b.type));
    return bad.length === 0
      ? []
      : [
          {
            rule,
            message: `${label} may only add ${allowed.join(", ")} blocks; found ${[
              ...new Set(bad.map((b) => b.type)),
            ].join(", ")}.`,
            ids: bad.map((b) => b.id),
          },
        ];
  };
}

function touching(doc: OmniDocument, id: string): boolean {
  return doc.relationships.some((r) => r.sourceBlockId === id || r.targetBlockId === id);
}

const notConnected =
  (rule: string): Rule =>
  ({ added, doc }) => {
    const bad = added.blocks.filter((b) => !touching(doc, b.id));
    return bad.length === 0
      ? []
      : [
          {
            rule,
            message: "Every added block must be connected to at least one relationship.",
            ids: bad.map((b) => b.id),
          },
        ];
  };

const positionsUnset: Rule = ({ added, doc }) => {
  const bad: string[] = [];
  for (const positions of [doc.views.mindMap?.nodePositions, doc.views.flowchart?.nodePositions]) {
    if (!positions) continue;
    for (const id of added.blockIds) if (id in positions) bad.push(id);
  }
  return bad.length === 0
    ? []
    : [
        {
          rule: "positions.unset",
          message: "Added blocks must leave node positions unset.",
          ids: [...new Set(bad)],
        },
      ];
};

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const textRules: Rule[] = [
  onlyTypes("text.types", ["heading", "paragraph", "list"], "Text"),
  ({ added }) => {
    const bad = added.blocks.filter(
      (b) => b.type === "heading" && !(b.level === 1 || b.level === 2 || b.level === 3),
    );
    return bad.length === 0
      ? []
      : [
          {
            rule: "text.heading-level",
            message: "Added headings must have a level of 1, 2 or 3.",
            ids: bad.map((b) => b.id),
          },
        ];
  },
  ({ added }) => {
    const bad = added.blocks.filter((b) => b.type === "list" && typeof b.ordered !== "boolean");
    return bad.length === 0
      ? []
      : [
          {
            rule: "text.list-ordered",
            message: "Added lists must set `ordered` to true or false.",
            ids: bad.map((b) => b.id),
          },
        ];
  },
  ({ added }) => {
    const multiSection =
      added.blocks.length >= 2 && added.blocks.some((b) => b.type !== "list");
    if (!multiSection || added.blocks.some((b) => b.type === "heading")) return [];
    return [
      {
        rule: "text.heading-present",
        message: "Content with more than one section needs at least one heading.",
      },
    ];
  },
];

// ---------------------------------------------------------------------------
// Grid
// ---------------------------------------------------------------------------

const gridRules: Rule[] = [
  onlyTypes("grid.types", ["heading", "paragraph", "list", "table"], "Grid"),
  ({ added }) => {
    const bad = added.blocks.filter((b) => {
      if (b.type !== "table") return false;
      if (!isCanonicalTableShape(b.content)) return true;
      const rows = (b.content as { rows: unknown[] }).rows;
      return rows.length < 1 || rows.length > MAX_TABLE_ROWS;
    });
    return bad.length === 0
      ? []
      : [
          {
            rule: "grid.table-shape",
            message: `Each table needs a header row and 1 to ${MAX_TABLE_ROWS} data rows with the same number of cells as the header.`,
            ids: bad.map((b) => b.id),
          },
        ];
  },
  ({ added, opts }) =>
    opts.tabular && !added.blocks.some((b) => b.type === "table")
      ? [
          {
            rule: "grid.table-present",
            message: "Tabular content must be added as at least one table block.",
          },
        ]
      : [],
];

// ---------------------------------------------------------------------------
// Mind map
// ---------------------------------------------------------------------------

const parentChild = (doc: OmniDocument) => doc.relationships.filter((r) => r.type === "parent-child");

const mindMapRules: Rule[] = [
  onlyTypes("mm.types", ["concept"], "Mind Map"),
  ({ added }) => {
    const bad = added.relationships.filter((r) => r.type === "next" || r.type === "branch");
    return bad.length === 0
      ? []
      : [
          {
            rule: "mm.no-flow-rel",
            message: "Mind Map content must not add next or branch relationships.",
            ids: bad.map((r) => r.id),
          },
        ];
  },
  ({ added, doc }) => {
    const parents = new Map<string, number>();
    for (const r of parentChild(doc)) parents.set(r.targetBlockId, (parents.get(r.targetBlockId) ?? 0) + 1);
    const bad = added.blocks.filter((b) => (parents.get(b.id) ?? 0) > 1);
    return bad.length === 0
      ? []
      : [
          {
            rule: "mm.single-parent",
            message: "Each added block may have at most one parent-child parent.",
            ids: bad.map((b) => b.id),
          },
        ];
  },
  ({ added, doc }) => {
    // Connected components of added blocks over added parent-child edges.
    const addedEdges = added.relationships.filter(
      (r) => r.type === "parent-child" && added.blockIds.has(r.sourceBlockId) && added.blockIds.has(r.targetBlockId),
    );
    const adj = new Map<string, string[]>();
    for (const b of added.blocks) adj.set(b.id, []);
    for (const r of addedEdges) {
      adj.get(r.sourceBlockId)?.push(r.targetBlockId);
      adj.get(r.targetBlockId)?.push(r.sourceBlockId);
    }
    const hasParent = new Set(parentChild(doc).map((r) => r.targetBlockId));
    const external = parentChild(doc).filter(
      (r) => added.blocks.length > 0 && added.relationships.some((a) => a.id === r.id) &&
        !added.blockIds.has(r.sourceBlockId) && added.blockIds.has(r.targetBlockId),
    );
    const seen = new Set<string>();
    const violations: Violation[] = [];
    for (const b of added.blocks) {
      if (seen.has(b.id)) continue;
      const component: string[] = [];
      const stack = [b.id];
      seen.add(b.id);
      while (stack.length > 0) {
        const id = stack.pop() as string;
        component.push(id);
        for (const next of adj.get(id) ?? []) {
          if (!seen.has(next)) {
            seen.add(next);
            stack.push(next);
          }
        }
      }
      const inComponent = new Set(component);
      const roots = component.filter((id) => !hasParent.has(id));
      const hangs = external.filter((r) => inComponent.has(r.targetBlockId)).length;
      const ok = hangs === 0 ? roots.length === 1 : hangs === 1 && roots.length === 0;
      if (!ok) {
        violations.push({
          rule: "mm.one-root",
          message:
            "Each generated group needs exactly one root block, or must hang under an existing block through exactly one parent-child relationship.",
          ids: component,
        });
      }
    }
    return violations;
  },
  ({ added, doc }) => {
    const children = new Map<string, string[]>();
    for (const r of parentChild(doc)) {
      const list = children.get(r.sourceBlockId) ?? [];
      list.push(r.targetBlockId);
      children.set(r.sourceBlockId, list);
    }
    const state = new Map<string, 1 | 2>(); // 1 = on stack, 2 = done
    const cyclic = new Set<string>();
    const visit = (start: string): void => {
      const stack: { id: string; i: number }[] = [{ id: start, i: 0 }];
      state.set(start, 1);
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        const next = (children.get(top.id) ?? [])[top.i++];
        if (next === undefined) {
          state.set(top.id, 2);
          stack.pop();
        } else if (state.get(next) === 1) {
          for (const frame of stack.slice(stack.findIndex((f) => f.id === next))) cyclic.add(frame.id);
        } else if (!state.has(next)) {
          state.set(next, 1);
          stack.push({ id: next, i: 0 });
        }
      }
    };
    for (const b of added.blocks) if (!state.has(b.id)) visit(b.id);
    const bad = added.blocks.filter((b) => cyclic.has(b.id)).map((b) => b.id);
    return bad.length === 0
      ? []
      : [{ rule: "mm.acyclic", message: "parent-child relationships must not form a cycle.", ids: bad }];
  },
  notConnected("mm.connected"),
  positionsUnset,
];

// ---------------------------------------------------------------------------
// Flowchart
// ---------------------------------------------------------------------------

const isFlow = (r: Relationship) => r.type === "next" || r.type === "branch";

const flowchartRules: Rule[] = [
  onlyTypes("fc.types", ["process", "decision"], "Flowchart"),
  ({ added }) => {
    const bad = added.relationships.filter((r) => r.type === "parent-child");
    return bad.length === 0
      ? []
      : [
          {
            rule: "fc.no-parent-child",
            message: "Flowchart content must not add parent-child relationships.",
            ids: bad.map((r) => r.id),
          },
        ];
  },
  ({ added, doc }) => {
    if (added.blocks.length === 0) return [];
    const incoming = new Set(doc.relationships.filter(isFlow).map((r) => r.targetBlockId));
    return added.blocks.some((b) => !incoming.has(b.id))
      ? []
      : [
          {
            rule: "fc.start",
            message: "The flowchart needs at least one start block with no incoming next or branch relationship.",
          },
        ];
  },
  ({ added, doc }) => {
    const bad = added.blocks.filter((b) => {
      if (b.type !== "decision") return false;
      const branches = doc.relationships.filter((r) => r.type === "branch" && r.sourceBlockId === b.id);
      return branches.length < 2 || branches.some((r) => (r.label ?? "").trim() === "");
    });
    return bad.length === 0
      ? []
      : [
          {
            rule: "fc.decision-branches",
            message: "Each decision needs at least 2 outgoing branch relationships, each with a non-empty label.",
            ids: bad.map((b) => b.id),
          },
        ];
  },
  ({ added, doc }) => {
    const flow = doc.relationships.filter(isFlow);
    const incoming = new Set(flow.map((r) => r.targetBlockId));
    const out = new Map<string, string[]>();
    for (const r of flow) {
      const list = out.get(r.sourceBlockId) ?? [];
      list.push(r.targetBlockId);
      out.set(r.sourceBlockId, list);
    }
    const reached = new Set<string>();
    const stack = added.blocks.filter((b) => !incoming.has(b.id)).map((b) => b.id);
    for (const id of stack) reached.add(id);
    while (stack.length > 0) {
      const id = stack.pop() as string;
      for (const next of out.get(id) ?? []) {
        if (!reached.has(next)) {
          reached.add(next);
          stack.push(next);
        }
      }
    }
    const bad = added.blocks.filter((b) => !reached.has(b.id));
    return bad.length === 0
      ? []
      : [
          {
            rule: "fc.reachable",
            message: "Every added block must be reachable from a start block through next or branch relationships.",
            ids: bad.map((b) => b.id),
          },
        ];
  },
  notConnected("fc.connected"),
  positionsUnset,
];

const RULES: Record<ViewId, Rule[]> = {
  text: textRules,
  grid: gridRules,
  mindmap: mindMapRules,
  flowchart: flowchartRules,
};

/**
 * Checks the blocks and relationships added by `changeSet` against the rules of
 * `view` only. Rule sets are independent, so content may pass several Views.
 * A Change_Set that adds nothing passes.
 */
export function validateModeConformance(
  changeSet: ChangeSet,
  view: ViewId,
  resultingDocument: OmniDocument,
  opts: ConformanceOptions = {},
): ConformanceResult {
  const added = collectAdded(changeSet, resultingDocument);
  if (added.blocks.length === 0 && added.relationships.length === 0) return { ok: true };
  const ctx: RuleContext = { added, doc: resultingDocument, opts };
  const violations = RULES[view].flatMap((rule) => rule(ctx));
  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}
