// T6.11: planUpdate and planUpdateAllUnedited. Design 8.2, 8.3. Requirements NR4.4, NR4.5.
// **Validates: Requirements NR4.4, NR4.5**
import { afterEach, describe, expect, it } from "vitest";
import { hashValue } from "../core/document/hash";
import type { ContentBlock, OmniDocument } from "../core/document/types";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import { linkStatus } from "../core/views/linkStatus";
import { planUpdate, planUpdateAllUnedited, type BlockPlan, type SyncContext } from "../core/views/sync";
import {
  clearPendingEdit,
  hasPendingDraft,
  listPendingDraftBlockIds,
  setPendingEdit,
} from "../components/shared/pendingEdits";

const block = (b: Partial<ContentBlock> & { id: string; type: ContentBlock["type"]; content: unknown }) => b as ContentBlock;

function baseDoc(): OmniDocument {
  return {
    id: "doc-1",
    title: "Tea and plants",
    schemaVersion: 1,
    createdAt: "x",
    updatedAt: "x",
    relationships: [],
    views: {},
    blocks: [
      block({ id: "h1", type: "heading", level: 1, content: "Photosynthesis" }),
      block({
        id: "L1",
        type: "list",
        content: ["Light reactions capture energy from sunlight", "Calvin cycle builds sugar from carbon dioxide"],
      }),
      block({ id: "h2", type: "heading", level: 2, content: "Steps to brew tea" }),
      block({ id: "S1", type: "list", ordered: true, content: ["Boil the water", "Add tea leaves", "Pour the water and wait"] }),
      block({ id: "h3", type: "heading", level: 2, content: "Glossary" }),
      block({
        id: "G1",
        type: "list",
        content: ["Stomata: pores for gas exchange", "Xylem: carries water upward", "Phloem: carries sugar around"],
      }),
    ],
  } as unknown as OmniDocument;
}

const added = (r: { changeSet: { operations: Array<{ op: string; block?: ContentBlock }> } }) =>
  r.changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block] : []));

function derivedDoc(): OmniDocument {
  const src = baseDoc();
  const extra = [...added(extractMindMap(src)), ...added(extractFlowchart(src)), ...added(extractGrid(src))];
  return { ...src, blocks: [...src.blocks, ...extra] };
}

function editItems(doc: OmniDocument, id: string, items: string[]): OmniDocument {
  return { ...doc, blocks: doc.blocks.map((b) => (b.id === id ? { ...b, content: items } : b)) };
}
function editBlock(doc: OmniDocument, id: string, patch: Partial<ContentBlock>): OmniDocument {
  return { ...doc, blocks: doc.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as ContentBlock) : b)) };
}
function editOrigin(doc: OmniDocument, id: string, patch: Record<string, unknown>): OmniDocument {
  return {
    ...doc,
    blocks: doc.blocks.map((b) => (b.id === id ? ({ ...b, origin: { ...b.origin, ...patch } } as ContentBlock) : b)),
  };
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

const derivedFrom = (doc: OmniDocument, sourceId: string, text: string) =>
  doc.blocks.find((b) => b.origin?.refs.some((r) => r.kind !== "title" && r.blockId === sourceId && r.text === text))!;
const mindmapNode = (doc: OmniDocument, text: string) => {
  const b = derivedFrom(doc, "L1", text);
  if (!b || b.type !== "concept") throw new Error("no concept");
  return b;
};
const flowNode = (doc: OmniDocument, text: string) =>
  doc.blocks.find((b) => b.type === "process" && b.origin?.refs.some((r) => r.kind === "item" && r.blockId === "S1" && r.text === text))!;
const gridTable = (doc: OmniDocument) => doc.blocks.find((b) => b.type === "table")!;
const one = (doc: OmniDocument, id: string, ctx?: SyncContext): BlockPlan => planUpdate([id], doc, ctx)[0];
const reason = (p: BlockPlan) => (p.ok ? "ok" : p.reason);

const CALVIN = "Calvin cycle builds sugar from carbon dioxide";
const CALVIN_2 = "Calvin cycle builds glucose from carbon dioxide";

describe("planUpdate: rule blocks recompute with the extractors' builders", () => {
  it("a Mind Map label equals what the extractor produces for the current source", () => {
    const doc = editItems(derivedDoc(), "L1", ["Light reactions capture energy from sunlight", CALVIN_2]);
    const node = mindmapNode(doc, CALVIN);
    const plan = one(doc, node.id);
    expect(plan.ok && plan.kind === "rule").toBe(true);
    if (!plan.ok || plan.kind !== "rule") return;
    const fresh = added(extractMindMap({ ...doc, blocks: doc.blocks.filter((b) => !b.origin) }));
    const expected = fresh.find((b) => b.origin?.refs[0].kind === "item" && b.origin.refs[0].text === CALVIN_2)!;
    expect(plan.after.content).toBe(expected.content);
    expect(plan.after.content).not.toBe(node.content);
    expect(plan.after.generatedHash).toBe(expected.origin!.generatedHash);
    expect(plan.changes.origin.refs[0]).toMatchObject({ kind: "item", blockId: "L1", text: CALVIN_2, aligned: CALVIN_2 });
    expect(plan.refs[0]).toMatchObject({ beforeText: CALVIN, afterText: CALVIN_2, changed: true });
    expect(plan.needsConfirmation).toBe(false);
  });

  it("a Flowchart label equals the extractor's label, and only content, hash and refs change", () => {
    const doc = editItems(derivedDoc(), "S1", ["Boil the water", "Add the tea leaves", "Pour the water and wait"]);
    const node = flowNode(doc, "Add tea leaves");
    const plan = one(doc, node.id);
    expect(plan.ok && plan.kind === "rule").toBe(true);
    if (!plan.ok || plan.kind !== "rule") return;
    const fresh = added(extractFlowchart({ ...doc, blocks: doc.blocks.filter((b) => !b.origin) }));
    const expected = fresh.find((b) => b.origin?.refs[0].kind === "item" && b.origin.refs[0].text === "Add the tea leaves")!;
    expect(plan.after.content).toBe(expected.content);
    expect(plan.after.generatedHash).toBe(expected.origin!.generatedHash);
    const { refs: _r, generatedHash: _g, ...restNew } = plan.changes.origin;
    const { refs: _r2, generatedHash: _g2, ...restOld } = node.origin!;
    void [_r, _g, _r2, _g2];
    expect(restNew).toEqual(restOld);
  });

  it("a heading and a title ref recompute from the heading text and the title", () => {
    let doc = derivedDoc();
    const headingNode = doc.blocks.find((b) => b.origin?.refs[0].kind === "block" && b.origin.refs[0].blockId === "h1")!;
    const titleNode = doc.blocks.find((b) => b.origin?.refs[0].kind === "title")!;
    doc = editBlock({ ...doc, title: "Tea and soil" }, "h1", { content: "Respiration" });
    const h = one(doc, headingNode.id);
    const t = one(doc, titleNode.id);
    expect(h.ok && h.kind === "rule" && h.after.content).toBe("Respiration");
    expect(t.ok && t.kind === "rule" && t.after.content).toBe("Tea and soil");
    if (h.ok && h.kind === "rule") expect(h.changes.origin.refs[0].aligned).toBe(hashValue("Respiration"));
  });

  it("a derived table updates only the rows whose item changed, through rowRefs, with the grid row builder", () => {
    const doc = editItems(derivedDoc(), "G1", ["Stomata: pores for gas exchange", "Xylem: carries all water upward", "Phloem: carries sugar around"]);
    const table = gridTable(doc);
    const plan = one(doc, table.id);
    expect(plan.ok && plan.kind === "rule").toBe(true);
    if (!plan.ok || plan.kind !== "rule") return;
    const fresh = added(extractGrid({ ...doc, blocks: doc.blocks.filter((b) => !b.origin) }))[0];
    const expectedRows = (fresh.content as { rows: string[][] }).rows;
    const rows = (plan.after.content as { rows: string[][]; rowKeys: string[]; columns: string[] }).rows;
    expect(rows).toEqual(expectedRows);
    expect(plan.rows?.map((r) => r.action)).toEqual(["unchanged", "update", "unchanged"]);
    const key = (table.content as { rowKeys: string[] }).rowKeys[1];
    expect(plan.changes.origin.rowRefs?.[key]).toMatchObject({
      text: "Xylem: carries all water upward",
      aligned: "Xylem: carries all water upward",
      generatedHash: hashValue(expectedRows[1]),
    });
    expect(plan.changes.origin.refs[0]).toMatchObject({ kind: "block", text: hashValue(doc.blocks.find((b) => b.id === "G1")!.content) });
    expect(plan.changes.origin.shape).toEqual(table.origin!.shape);
    // After applying the plan, the table reads in step.
    const applied = { ...doc, blocks: doc.blocks.map((b) => (b.id === table.id ? { ...b, content: plan.changes.content, origin: plan.changes.origin } : b)) } as OmniDocument;
    expect(linkStatus(applied.blocks.find((b) => b.id === table.id)!, applied)).toBe("in-sync");
  });
});

describe("planUpdate: reasons", () => {
  it("not-found, not-derived, detached, ai-new", () => {
    const doc = derivedDoc();
    expect(reason(one(doc, "nope"))).toBe("not-found");
    expect(reason(one(doc, "L1"))).toBe("not-derived");
    const node = mindmapNode(doc, CALVIN);
    expect(reason(one(editOrigin(doc, node.id, { detached: true }), node.id))).toBe("detached");
    expect(reason(one(editOrigin(doc, node.id, { method: "ai-new", refs: [] }), node.id))).toBe("ai-new");
  });

  it("no-change when the block is in step", () => {
    const doc = derivedDoc();
    expect(reason(one(doc, mindmapNode(doc, CALVIN).id))).toBe("no-change");
    expect(reason(one(doc, gridTable(doc).id))).toBe("no-change");
  });

  it("not-visible when the current view does not show the block", () => {
    const doc = derivedDoc();
    const node = mindmapNode(doc, CALVIN);
    expect(reason(one(doc, node.id, { view: "flowchart" }))).toBe("not-visible");
    expect(reason(one(editItems(doc, "L1", ["Light reactions capture energy from sunlight", CALVIN_2]), node.id, { view: "mindmap" }))).toBe("ok");
  });

  it("pending-draft, for a node draft and (any Grid draft of the document) for a table", () => {
    const doc = editItems(derivedDoc(), "L1", ["Light reactions capture energy from sunlight", CALVIN_2]);
    const node = mindmapNode(doc, CALVIN);
    expect(reason(one(doc, node.id, { hasPendingDraft: (id) => id === node.id }))).toBe("pending-draft");
    const grid = editItems(doc, "G1", ["Stomata: pores for gas exchange in leaves", "Xylem: carries water upward", "Phloem: carries sugar around"]);
    expect(reason(one(grid, gridTable(grid).id))).toBe("ok");
    expect(reason(one(grid, gridTable(grid).id, { gridDraftPending: true }))).toBe("pending-draft");
    expect(reason(one(grid, node.id, { gridDraftPending: true }))).not.toBe("pending-draft");
  });

  it("missing when the source block is gone, and the document keeps the derived block", () => {
    const doc = derivedDoc();
    const node = mindmapNode(doc, CALVIN);
    const gone = { ...doc, blocks: doc.blocks.filter((b) => b.id !== "L1") };
    expect(reason(one(gone, node.id))).toBe("missing");
    expect(reason(one(gone, derivedFrom(gone, "G1", gone.blocks.find((b) => b.type === "table")!.origin!.refs[0].text).id))).not.toBe("missing");
  });

  it("unresolved when the source was rewritten with candidates, and no update is offered", () => {
    const doc = derivedDoc();
    const node = mindmapNode(doc, CALVIN);
    const rewritten = editItems(doc, "L1", ["Light reactions capture energy from sunlight", "Calvin cycle makes glucose", "Calvin cycle uses carbon dioxide"]);
    expect(reason(one(rewritten, node.id))).toBe("unresolved");
    expect(reason(one(editItems(doc, "L1", ["Light reactions capture energy from sunlight", "Something else entirely"]), node.id))).toBe("missing");
  });

  it("mapping-broken for a table whose columns changed or whose row keys no longer line up", () => {
    const doc = derivedDoc();
    const table = gridTable(doc);
    const content = table.content as { columns: string[]; rows: string[][]; rowKeys: string[] };
    const wide = editBlock(doc, table.id, { content: { ...content, columns: [...content.columns, "Extra"], rows: content.rows.map((r) => [...r, "x"]) } } as Partial<ContentBlock>);
    expect(reason(one(wide, table.id))).toBe("mapping-broken");
    const keys = editBlock(doc, table.id, { content: { ...content, rowKeys: content.rowKeys.slice(1) } } as Partial<ContentBlock>);
    expect(reason(one(keys, table.id))).toBe("mapping-broken");
    expect(reason(one(editOrigin(doc, table.id, { shape: { columns: 3 } }), table.id))).toBe("mapping-broken");
  });

  it("an edited block can be updated, flagged for the second confirmation", () => {
    const doc = editBlock(derivedDoc(), mindmapNode(derivedDoc(), CALVIN).id, { content: "My own label" });
    const plan = one(doc, mindmapNode(doc, CALVIN).id);
    expect(plan.ok && plan.needsConfirmation).toBe(true);
  });
});

describe("planUpdate: AI blocks", () => {
  it("returns the data for the AI request and computes no content", () => {
    const base = derivedDoc();
    const node = mindmapNode(base, CALVIN);
    const ai = editOrigin(editItems(base, "L1", ["Light reactions capture energy from sunlight", CALVIN_2]), node.id, { method: "ai" });
    const plan = one(ai, node.id);
    expect(plan.ok && plan.kind).toBe("ai");
    if (!plan.ok || plan.kind !== "ai") return;
    expect(plan.blockId).toBe(node.id);
    expect(plan.before.content).toBe(node.content);
    expect(plan.sources).toEqual([{ refIndex: 0, kind: "item", blockId: "L1", text: CALVIN_2 }]);
    expect(plan.refs[0]).toMatchObject({ beforeText: CALVIN, afterText: CALVIN_2, changed: true });
    expect("changes" in plan).toBe(false);
  });
});

describe("planUpdate never writes", () => {
  it("leaves a frozen input document deeply equal", () => {
    const doc = editItems(derivedDoc(), "G1", ["Stomata: pores for gas exchange", "Xylem: carries all water upward", "Phloem: carries sugar around"]);
    const edited = editItems(doc, "L1", ["Light reactions capture energy from sunlight", CALVIN_2]);
    const before = JSON.parse(JSON.stringify(edited)) as OmniDocument;
    deepFreeze(edited);
    const ids = edited.blocks.map((b) => b.id);
    expect(() => {
      planUpdate(ids, edited, { gridDraftPending: false });
      planUpdateAllUnedited(edited, "mindmap");
      planUpdateAllUnedited(edited, "flowchart");
      planUpdateAllUnedited(edited, "grid");
    }).not.toThrow();
    expect(edited).toEqual(before);
  });
});

describe("planUpdateAllUnedited", () => {
  const changed = () => {
    let doc = editItems(derivedDoc(), "L1", ["Light reactions capture energy from sunlight", CALVIN_2]);
    doc = editItems(doc, "S1", ["Boil the water", "Add the tea leaves", "Pour the water and wait"]);
    return doc;
  };
  const planIds = (r: ReturnType<typeof planUpdateAllUnedited>) => r.plans.map((p) => p.blockId);
  const skippedReason = (r: ReturnType<typeof planUpdateAllUnedited>, id: string) => r.skipped.find((s) => s.blockId === id)?.reason;

  it("includes unedited blocks of the current view only", () => {
    const doc = changed();
    const mm = planUpdateAllUnedited(doc, "mindmap");
    expect(planIds(mm)).toContain(mindmapNode(doc, CALVIN).id);
    expect(skippedReason(mm, mindmapNode(doc, "Light reactions capture energy from sunlight").id)).toBe("no-change");
    const fl = planUpdateAllUnedited(doc, "flowchart");
    expect(planIds(fl)).toEqual([flowNode(doc, "Add tea leaves").id]);
    expect(planIds(fl)).not.toContain(mindmapNode(doc, CALVIN).id);
  });

  it("excludes edited blocks", () => {
    const doc = changed();
    const node = mindmapNode(doc, CALVIN);
    const edited = editBlock(doc, node.id, { content: "My label" });
    const r = planUpdateAllUnedited(edited, "mindmap");
    expect(planIds(r)).not.toContain(node.id);
    expect(skippedReason(r, node.id)).toBe("edited");
    // the same block through the single-block route is allowed, with the second confirmation
    const single = one(edited, node.id);
    expect(single.ok && single.needsConfirmation).toBe(true);
  });

  it("excludes detached, ai-new, unresolved and missing blocks and says why", () => {
    const doc = changed();
    const node = mindmapNode(doc, CALVIN);
    const light = mindmapNode(doc, "Light reactions capture energy from sunlight");
    let d = editOrigin(doc, light.id, { detached: true });
    expect(skippedReason(planUpdateAllUnedited(d, "mindmap"), light.id)).toBe("detached");
    d = editOrigin(doc, light.id, { method: "ai-new", refs: [] });
    expect(skippedReason(planUpdateAllUnedited(d, "mindmap"), light.id)).toBe("ai-new");
    d = editItems(derivedDoc(), "L1", ["Light reactions capture energy from sunlight", "Calvin cycle makes glucose", "Calvin cycle uses carbon dioxide"]);
    expect(skippedReason(planUpdateAllUnedited(d, "mindmap"), node.id)).toBe("unresolved");
    d = { ...doc, blocks: doc.blocks.filter((b) => b.id !== "L1") };
    expect(skippedReason(planUpdateAllUnedited(d, "mindmap"), node.id)).toBe("missing");
  });

  it("an AI block needs a generatedHash that matches its content", () => {
    const doc = changed();
    const node = mindmapNode(doc, CALVIN);
    const ai = editOrigin(doc, node.id, { method: "ai" });
    const ok = planUpdateAllUnedited(ai, "mindmap");
    expect(ok.plans.find((p) => p.blockId === node.id)?.kind).toBe("ai");
    const noHash = editOrigin(doc, node.id, { method: "ai", generatedHash: undefined });
    expect(skippedReason(planUpdateAllUnedited(noHash, "mindmap"), node.id)).toBe("baseline-unknown");
  });

  it("baseline unknown (no generatedHash): rule and ai are skipped in bulk, a single update needs confirmation", () => {
    const doc = changed();
    const node = mindmapNode(doc, CALVIN);
    for (const method of ["rule", "ai"] as const) {
      const d = editOrigin(doc, node.id, { method, generatedHash: undefined });
      const r = planUpdateAllUnedited(d, "mindmap");
      expect(planIds(r)).not.toContain(node.id);
      expect(skippedReason(r, node.id)).toBe("baseline-unknown");
      expect(linkStatus(d.blocks.find((b) => b.id === node.id)!, d)).toBe("source-changed");
      const single = one(d, node.id);
      expect(single.ok && single.needsConfirmation).toBe(true);
    }
    // with a baseline, the same unedited block needs no second confirmation
    const known = one(doc, node.id);
    expect(known.ok && known.needsConfirmation).toBe(false);
  });

  it("a derived table is judged by row: an edited row is left out, the others are updated", () => {
    // Only item 0 changes, so the gap between the anchors is 1:1 (similarity >= ANCHOR_PAIR_MIN).
    let doc = editItems(derivedDoc(), "G1", [
      "Stomata: pores for gas exchange in leaves",
      "Xylem: carries water upward",
      "Phloem: carries sugar around",
    ]);
    const table = gridTable(doc);
    const content = table.content as { rows: string[][] };
    const editedRows = content.rows.map((r, i) => (i === 1 ? [r[0], "my own words"] : r));
    doc = editBlock(doc, table.id, { content: { ...(table.content as object), rows: editedRows } } as Partial<ContentBlock>);
    const r = planUpdateAllUnedited(doc, "grid");
    const plan = r.plans.find((p) => p.blockId === table.id);
    expect(r.skipped.find((s) => s.blockId === table.id)).toBeUndefined();
    expect(plan?.ok && plan.kind === "rule" && plan.rows?.map((x) => x.action + (x.reason ? `:${x.reason}` : ""))).toEqual(["update", "skipped:edited", "unchanged"]);
    if (plan?.kind === "rule") {
      expect((plan.after.content as { rows: string[][] }).rows[1]).toEqual(["Xylem", "my own words"]);
      expect(plan.needsConfirmation).toBe(false);
    }
  });

  const rowActions = (r: ReturnType<typeof planUpdateAllUnedited>, id: string) => {
    const plan = r.plans.find((p) => p.blockId === id);
    return plan?.ok && plan.kind === "rule" ? plan.rows?.map((x) => x.action + (x.reason ? `:${x.reason}` : "")) : undefined;
  };
  const editRow = (doc: OmniDocument, rowIndex: number, cell: string) => {
    const table = gridTable(doc);
    const rows = (table.content as { rows: string[][] }).rows.map((r, i) => (i === rowIndex ? [r[0], cell] : r));
    return editBlock(doc, table.id, { content: { ...(table.content as object), rows } } as Partial<ContentBlock>);
  };

  it("a weak match in a 2-item gap leaves that row unresolved while a confident row of the same table is updated", () => {
    // Items 0 and 1 both change: the gap holds 2 items, so a row needs similarity >= SIMILAR_MIN (0.75).
    // Stomata scores 5/7 = 0.71 (unresolved); Xylem scores 0.8 (anchored).
    const doc = editItems(derivedDoc(), "G1", [
      "Stomata: pores for gas exchange in leaves",
      "Xylem: carries all water upward",
      "Phloem: carries sugar around",
    ]);
    const table = gridTable(doc);
    const r = planUpdateAllUnedited(doc, "grid");
    expect(r.skipped.find((s) => s.blockId === table.id)).toBeUndefined();
    expect(rowActions(r, table.id)).toEqual(["skipped:unresolved", "update", "unchanged"]);
  });

  it("a table with no updatable row is skipped, with the reason taken by ROW_PRIORITY", () => {
    // unresolved (row 0) outranks edited (row 1)
    const weak = editRow(
      editItems(derivedDoc(), "G1", ["Stomata: pores for gas exchange in leaves", "Xylem: carries all water upward", "Phloem: carries sugar around"]),
      1,
      "my own words",
    );
    const table = gridTable(weak);
    const r = planUpdateAllUnedited(weak, "grid");
    expect(planIds(r)).not.toContain(table.id);
    expect(skippedReason(r, table.id)).toBe("unresolved");

    // only an edited row, source unchanged: "edited"
    const onlyEdited = editRow(derivedDoc(), 1, "my own words");
    expect(skippedReason(planUpdateAllUnedited(onlyEdited, "grid"), gridTable(onlyEdited).id)).toBe("edited");

    // nothing changed at all: "no-change"
    const clean = derivedDoc();
    expect(skippedReason(planUpdateAllUnedited(clean, "grid"), gridTable(clean).id)).toBe("no-change");

    // a source that is gone: "missing"
    const gone = { ...clean, blocks: clean.blocks.filter((b) => b.id !== "G1") };
    expect(skippedReason(planUpdateAllUnedited(gone, "grid"), gridTable(gone).id)).toBe("missing");
  });

  it("low-confidence: a moved and slightly reworded item matches by similarity, which Update all refuses", () => {
    // Reaching the 'similar' step needs the item to leave its anchor gap: moving it past the other
    // two items makes the LCS gap empty, so only the block-wide similarity step can find it.
    const doc = editItems(derivedDoc(), "G1", [
      "Xylem: carries water upward",
      "Phloem: carries sugar around",
      "Stomata: pores used for gas exchange",
    ]);
    const table = gridTable(doc);
    const r = planUpdateAllUnedited(doc, "grid");
    expect(skippedReason(r, table.id)).toBe("low-confidence");
    // the explicit single-block update accepts the same match
    const single = one(doc, table.id);
    expect(single.ok && single.kind === "rule" && single.rows?.[0].action).toBe("update");
  });

  it("excludes blocks with a pending draft (real pending-edit registry)", () => {
    const doc = changed();
    const node = mindmapNode(doc, CALVIN);
    const table = gridTable(editItems(doc, "G1", ["Stomata: pores for gas exchange in leaves", "Xylem: carries water upward", "Phloem: carries sugar around"]));
    const withTable = editItems(doc, "G1", ["Stomata: pores for gas exchange in leaves", "Xylem: carries water upward", "Phloem: carries sugar around"]);
    const ctx = (): SyncContext => ({
      hasPendingDraft: (id) => hasPendingDraft(doc.id, id),
      gridDraftPending: false,
    });
    expect(listPendingDraftBlockIds(doc.id)).toEqual([]);
    expect(planIds(planUpdateAllUnedited(doc, "mindmap", ctx()))).toContain(node.id);

    setPendingEdit(`node:${doc.id}:${node.id}`, () => undefined);
    try {
      const r = planUpdateAllUnedited(doc, "mindmap", ctx());
      expect(planIds(r)).not.toContain(node.id);
      expect(skippedReason(r, node.id)).toBe("pending-draft");
      expect(reason(one(doc, node.id, ctx()))).toBe("pending-draft");
    } finally {
      clearPendingEdit(`node:${doc.id}:${node.id}`);
    }
    expect(planIds(planUpdateAllUnedited(doc, "mindmap", ctx()))).toContain(node.id);

    // A Grid draft is keyed grid:<doc>; the caller reports it, and it counts for every table.
    setPendingEdit(`grid:${doc.id}`, () => undefined);
    try {
      expect(listPendingDraftBlockIds(doc.id)).toEqual([]);
      const r = planUpdateAllUnedited(withTable, "grid", { ...ctx(), gridDraftPending: true });
      expect(skippedReason(r, table.id)).toBe("pending-draft");
    } finally {
      clearPendingEdit(`grid:${doc.id}`);
    }
    expect(planIds(planUpdateAllUnedited(withTable, "grid", ctx()))).toContain(table.id);
  });
});

afterEach(() => {
  for (const id of ["doc-1"]) {
    for (const key of [`grid:${id}`]) clearPendingEdit(key);
  }
});
