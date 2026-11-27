/**
 * Mode_Conformance_Validator tests.
 *
 * Property 9: Mode_Conformance_Validator accepts conformant output and rejects violations
 * **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.14, 3.15, 3.16, 3.17, 9.10**
 *
 * Extractor output (view-native blocks, labels and ownership) is tested in extractionOwnership.test.ts.
 * The old copy-everything conversion property (Property 10) was retired in T5.8 (NR14.3).
 */
import { describe, it, expect } from "vitest";
import fc from "fast-check";

import type { ChangeSet, Operation, ViewId } from "@shared/assistant/changeSet";
import { validateModeConformance } from "@shared/assistant/conformance";
import type { OmniDocument } from "@shared/document/types";

import { applyChangeSet } from "../core/document/changeSet";
import { arbDocument, arbViewContent } from "./helpers/assistantArb";

const VIEWS: readonly ViewId[] = ["text", "grid", "mindmap", "flowchart"];

const emptyDoc = (): OmniDocument => ({
  id: "doc-1",
  title: "Doc",
  schemaVersion: 1,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
  blocks: [],
  relationships: [],
  views: {},
});

function applyOrThrow(doc: OmniDocument, changeSet: ChangeSet): OmniDocument {
  const applied = applyChangeSet(doc, changeSet);
  if (!applied.ok) throw new Error(`apply failed: ${JSON.stringify(applied.error)}`);
  return applied.document;
}

/** Applies `changeSet` to `doc` and validates it for `view`. */
function check(changeSet: ChangeSet, view: ViewId, doc: OmniDocument = emptyDoc(), tabular = false) {
  return validateModeConformance(changeSet, view, applyOrThrow(doc, changeSet), { tabular });
}

function rulesOf(result: ReturnType<typeof check>): string[] {
  return result.ok ? [] : result.violations.map((v) => v.rule);
}

const block = (id: string, type: string, content: unknown, extra: Record<string, unknown> = {}): Operation =>
  ({ op: "addBlock", block: { id, type, content, ...extra } }) as Operation;

const rel = (id: string, s: string, t: string, type: string, label?: string): Operation =>
  ({
    op: "addRelationship",
    relationship: { id, sourceBlockId: s, targetBlockId: t, type, ...(label !== undefined ? { label } : {}) },
  }) as Operation;

describe("per-View fixtures", () => {
  it("text: heading, paragraph and list pass; a table violates", () => {
    const good: ChangeSet = {
      operations: [
        block("g0", "heading", "Title", { level: 1 }),
        block("g1", "paragraph", "Body"),
        block("g2", "list", ["a", "b"], { ordered: true }),
      ],
    };
    expect(check(good, "text").ok).toBe(true);

    const bad: ChangeSet = {
      operations: [...good.operations, block("g3", "table", { columns: ["a"], rows: [["x"]] })],
    };
    expect(rulesOf(check(bad, "text"))).toContain("text.types");
  });

  it("grid: a well-formed table passes; a ragged row violates", () => {
    const good: ChangeSet = {
      operations: [block("g0", "table", { columns: ["a", "b"], rows: [["1", "2"]] })],
    };
    expect(check(good, "grid", emptyDoc(), true).ok).toBe(true);

    const bad: ChangeSet = {
      operations: [block("g0", "table", { columns: ["a", "b"], rows: [["1"]] })],
    };
    expect(rulesOf(check(bad, "grid"))).toContain("grid.table-shape");
  });

  it("grid: tabular content without a table violates grid.table-present", () => {
    const cs: ChangeSet = { operations: [block("g0", "paragraph", "text")] };
    expect(check(cs, "grid", emptyDoc(), false).ok).toBe(true);
    expect(rulesOf(check(cs, "grid", emptyDoc(), true))).toContain("grid.table-present");
  });

  it("mind map: a rooted tree passes; two roots in one group violate", () => {
    const good: ChangeSet = {
      operations: [
        block("g0", "concept", "root"),
        block("g1", "concept", "child"),
        rel("gr0", "g0", "g1", "parent-child"),
      ],
    };
    expect(check(good, "mindmap").ok).toBe(true);

    const bad: ChangeSet = {
      operations: [
        ...good.operations,
        block("g2", "concept", "second root"),
        rel("gr1", "g2", "g1", "parent-child"),
      ],
    };
    expect(rulesOf(check(bad, "mindmap"))).toContain("mm.one-root");
  });

  it("mind map: a next relationship violates", () => {
    const cs: ChangeSet = {
      operations: [
        block("g0", "concept", "root"),
        block("g1", "concept", "child"),
        rel("gr0", "g0", "g1", "parent-child"),
        rel("gr1", "g1", "g0", "next"),
      ],
    };
    expect(rulesOf(check(cs, "mindmap"))).toContain("mm.no-flow-rel");
  });

  it("flowchart: a decision with two labelled branches passes; one branch violates", () => {
    const good: ChangeSet = {
      operations: [
        block("g0", "decision", "Ok?"),
        block("g1", "process", "Yes path"),
        block("g2", "process", "No path"),
        rel("gr0", "g0", "g1", "branch", "yes"),
        rel("gr1", "g0", "g2", "branch", "no"),
      ],
    };
    expect(check(good, "flowchart").ok).toBe(true);

    const bad: ChangeSet = {
      operations: [
        block("g0", "decision", "Ok?"),
        block("g1", "process", "Yes path"),
        rel("gr0", "g0", "g1", "branch", "yes"),
      ],
    };
    expect(rulesOf(check(bad, "flowchart"))).toContain("fc.decision-branches");
  });

  it("flowchart: an unlabelled branch and a parent-child relationship violate", () => {
    const unlabelled: ChangeSet = {
      operations: [
        block("g0", "decision", "Ok?"),
        block("g1", "process", "A"),
        block("g2", "process", "B"),
        rel("gr0", "g0", "g1", "branch", "yes"),
        rel("gr1", "g0", "g2", "branch", " "),
      ],
    };
    expect(rulesOf(check(unlabelled, "flowchart"))).toContain("fc.decision-branches");

    const parentChild: ChangeSet = {
      operations: [
        block("g0", "process", "A"),
        block("g1", "process", "B"),
        rel("gr0", "g0", "g1", "next"),
        rel("gr1", "g1", "g0", "parent-child"),
      ],
    };
    expect(rulesOf(check(parentChild, "flowchart"))).toContain("fc.no-parent-child");
  });

  it("flowchart: a block unreachable from any start violates fc.reachable", () => {
    const cs: ChangeSet = {
      operations: [
        block("g0", "process", "start"),
        block("g1", "process", "loop a"),
        block("g2", "process", "loop b"),
        rel("gr0", "g1", "g2", "next"),
        rel("gr1", "g2", "g1", "next"),
      ],
    };
    expect(rulesOf(check(cs, "flowchart"))).toContain("fc.reachable");
  });

  it("a paragraph-only Change_Set passes both Text and Grid", () => {
    const cs: ChangeSet = { operations: [block("g0", "paragraph", "Just a note")] };
    expect(check(cs, "text").ok).toBe(true);
    expect(check(cs, "grid").ok).toBe(true);
  });

  it("a Change_Set that adds nothing passes every View", () => {
    for (const view of VIEWS) expect(check({ operations: [] }, view).ok).toBe(true);
  });
});

describe("Property 9", () => {
  // Feature: omni-ai-assistant, Property 9: Mode_Conformance_Validator accepts conformant output and rejects violations
  it.each(VIEWS)("accepts generated %s content that satisfies the View's rules", (view) => {
    /** **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.14, 3.15, 3.16, 3.17, 9.10** */
    fc.assert(
      fc.property(arbDocument, arbViewContent(view, { tabular: view === "grid" }), (doc, changeSet) => {
        const result = check(changeSet, view, doc, view === "grid");
        expect(result).toEqual({ ok: true });
      }),
      { numRuns: 100 },
    );
  });

  // Feature: omni-ai-assistant, Property 9: Mode_Conformance_Validator accepts conformant output and rejects violations
  it("text and grid accept the same heading/paragraph/list content", () => {
    /** **Validates: Requirements 3.1, 3.2, 3.14** */
    fc.assert(
      fc.property(arbViewContent("text"), (changeSet) => {
        expect(check(changeSet, "text").ok).toBe(true);
        expect(check(changeSet, "grid").ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  /** Each mutation adds content that breaks exactly the named rule family of its View. */
  const MUTATIONS: { name: string; view: ViewId; rule: string; extra: (base: ChangeSet) => Operation[] }[] = [
    {
      name: "text: forbidden concept block",
      view: "text",
      rule: "text.types",
      extra: () => [block("gen-x", "concept", "x")],
    },
    {
      name: "grid: forbidden process block",
      view: "grid",
      rule: "grid.types",
      extra: () => [block("gen-x", "process", "x")],
    },
    {
      name: "grid: table row with a different cell count",
      view: "grid",
      rule: "grid.table-shape",
      extra: () => [block("gen-x", "table", { columns: ["a", "b"], rows: [["only"]] })],
    },
    {
      name: "mind map: forbidden process block",
      view: "mindmap",
      rule: "mm.types",
      extra: () => [block("gen-x", "process", "x")],
    },
    {
      name: "mind map: second root in a group",
      view: "mindmap",
      rule: "mm.one-root",
      extra: () => [block("gen-x", "concept", "x"), rel("gen-rx", "gen-x", "gen-b1", "parent-child")],
    },
    {
      name: "mind map: next relationship",
      view: "mindmap",
      rule: "mm.no-flow-rel",
      extra: () => [rel("gen-rx", "gen-b1", "gen-b0", "next")],
    },
    {
      name: "flowchart: forbidden concept block",
      view: "flowchart",
      rule: "fc.types",
      extra: () => [block("gen-x", "concept", "x")],
    },
    {
      name: "flowchart: decision with one labelled branch",
      view: "flowchart",
      rule: "fc.decision-branches",
      extra: () => [block("gen-x", "decision", "x?"), rel("gen-rx", "gen-x", "gen-b0", "branch", "yes")],
    },
    {
      name: "flowchart: unreachable blocks",
      view: "flowchart",
      rule: "fc.reachable",
      extra: () => [
        block("gen-x", "process", "x"),
        block("gen-y", "process", "y"),
        rel("gen-rx", "gen-x", "gen-y", "next"),
        rel("gen-ry", "gen-y", "gen-x", "next"),
      ],
    },
    {
      name: "flowchart: added parent-child",
      view: "flowchart",
      rule: "fc.no-parent-child",
      extra: () => [block("gen-x", "process", "x"), rel("gen-rx", "gen-x", "gen-b0", "parent-child")],
    },
  ];

  // Feature: omni-ai-assistant, Property 9: Mode_Conformance_Validator accepts conformant output and rejects violations
  it.each(MUTATIONS)("rejects and names the rule: $name", ({ view, rule, extra }) => {
    /** **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.14, 3.15, 3.16, 3.17, 9.10** */
    fc.assert(
      fc.property(arbViewContent(view), (base) => {
        const mutated: ChangeSet = { operations: [...base.operations, ...extra(base)] };
        expect(rulesOf(check(mutated, view))).toContain(rule);
      }),
      { numRuns: 50 },
    );
  });
});
