/**
 * Push to Text (T6.5): pushPlan allows reversible mappings only, and pushToSource applies a
 * confirmed plan as a normal Text edit. Requirements NR4.2, NR4.3; design §8.4.
 * The services/api module is mocked as in changeSetStore.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveLabel, hashText } from "@shared/assistant/extractHelpers";
import type { OmniDocument } from "@shared/document";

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
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import type { ChangeSet } from "@shared/assistant/changeSet";
import { classifyChangeSet } from "../core/document";
import { hashValue } from "../core/document/hash";
import { linkStatus } from "../core/views/linkStatus";
import { pushPlan, type PushPlan, type PushPlanOk } from "../core/views/push";
import { registerBeforeDocumentChange } from "../store/documentLifecycle";
import { useDocumentStore, type ApplyAssistantOptions } from "../store/documentStore";

type Block = OmniDocument["blocks"][number];

const LONG_ITEM =
  "Rotate the keys every quarter. After that, notify every team lead by email and record the date in the shared audit register for later review.";
const ITEMS = ["Phishing: tricking users", "Verify the account", LONG_ITEM, "Reset your password", "**Bold** term: with markers"];
const PARAGRAPH = "Use **Firewall** rules daily.";
const GRID_ITEMS = ["Alpha: first letter", "Beta: second letter"];

function concept(id: string, label: string, generated: string, ref: Record<string, unknown>, extra: Record<string, unknown> = {}): Block {
  return {
    id,
    type: "concept",
    content: label,
    origin: { method: "rule", refs: [ref], generatedHash: hashText(generated), ...extra },
  } as unknown as Block;
}

const itemRef = (blockId: string, text: string, occurrence = 0) => ({ kind: "item", blockId, text, aligned: text, ...(occurrence ? { occurrence } : {}) });

function makeDoc(): OmniDocument {
  const gridRows = [["Alpha", "first letter"], ["Beta", "second letter"]];
  const gridRefs: Record<string, unknown> = {};
  GRID_ITEMS.forEach((text, i) => {
    gridRefs[`r${i + 1}`] = { text, aligned: text, generatedHash: hashValue(gridRows[i]) };
  });
  const listHash = hashValue(GRID_ITEMS);
  return {
    id: "doc-1",
    title: "Security basics",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "h1", type: "heading", content: "Getting started", level: 1 },
      { id: "l1", type: "list", content: [...ITEMS] },
      { id: "p1", type: "paragraph", content: PARAGRAPH },
      { id: "l2", type: "list", content: [...GRID_ITEMS] },
      concept("c-head", "Starting out", "Getting started", { kind: "block", blockId: "h1", text: hashText("Getting started"), aligned: hashText("Getting started") }),
      concept("c-root", "Security essentials", "Security basics", { kind: "title", text: "Security basics", aligned: "Security basics" }),
      concept("c-term", "Spearphishing", "Phishing", itemRef("l1", ITEMS[0])),
      { id: "p-item", type: "process", content: "Verify the user account", origin: { method: "rule", refs: [itemRef("l1", ITEMS[1])], generatedHash: hashText("Verify the account") } },
      { id: "p-long", type: "process", content: "Rotate keys quarterly", origin: { method: "rule", refs: [itemRef("l1", LONG_ITEM)], generatedHash: hashText(deriveLabel(LONG_ITEM).label) } },
      concept("c-span", "Packet filter", "Firewall", { kind: "span", blockId: "p1", text: "Firewall", aligned: "Firewall" }),
      concept("c-marks", "Bold word", "Bold", itemRef("l1", ITEMS[4])),
      {
        id: "t1",
        type: "table",
        content: { columns: ["Term", "Description"], rows: [["Alpha one", "first letter"], gridRows[1]], rowKeys: ["r1", "r2"] },
        origin: {
          method: "rule",
          refs: [{ kind: "block", blockId: "l2", text: listHash, aligned: listHash }],
          generatedHash: "g",
          delimiter: ": ",
          shape: { columns: 2 },
          rowRefs: gridRefs,
        },
      },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as unknown as OmniDocument;
}

function withBlock(doc: OmniDocument, id: string, patch: (b: Block) => Block): OmniDocument {
  return { ...doc, blocks: doc.blocks.map((b) => (b.id === id ? patch(b) : b)) } as OmniDocument;
}

function ok(plan: PushPlan): PushPlanOk {
  if (!plan.ok) throw new Error(`expected ok, got ${plan.reason}`);
  return plan;
}

function reason(plan: PushPlan): string {
  if (plan.ok) throw new Error("expected a rejection");
  expect(plan.message.length).toBeGreaterThan(10);
  return plan.reason;
}

describe("pushPlan: allowed mappings", () => {
  it("heading: whole heading text", () => {
    const plan = ok(pushPlan("c-head", makeDoc()));
    expect(plan.before).toBe("Getting started");
    expect(plan.after).toBe("Starting out");
    expect(plan.source).toMatchObject({ kind: "block", blockId: "h1" });
    expect(plan.edit.source).toEqual({ kind: "block", blockId: "h1", content: "Starting out" });
  });

  it("mind map root: through the document title", () => {
    const plan = ok(pushPlan("c-root", makeDoc()));
    expect(plan.source.kind).toBe("title");
    expect(plan.edit.source).toEqual({ kind: "title", title: "Security essentials" });
  });

  it("term part of a Term: description item, keeping the delimiter and the description", () => {
    const plan = ok(pushPlan("c-term", makeDoc()));
    expect(plan.before).toBe("Phishing: tricking users");
    expect(plan.after).toBe("Spearphishing: tricking users");
    const content = (plan.edit.source as { content: string[] }).content;
    expect(content[0]).toBe("Spearphishing: tricking users");
    expect(content.slice(1)).toEqual(ITEMS.slice(1));
  });

  it("whole list item whose label equals the item text", () => {
    const plan = ok(pushPlan("p-item", makeDoc()));
    expect(plan.before).toBe("Verify the account");
    expect(plan.after).toBe("Verify the user account");
  });

  it("bold span of a paragraph, inside its markers", () => {
    const plan = ok(pushPlan("c-span", makeDoc()));
    expect(plan.before).toBe("Firewall");
    expect(plan.after).toBe("Packet filter");
    expect(plan.edit.source).toEqual({ kind: "block", blockId: "p1", content: "Use **Packet filter** rules daily." });
  });

  it("one derived table row, written back with origin.delimiter", () => {
    const plan = ok(pushPlan("t1", makeDoc(), { rowKey: "r1" }));
    expect(plan.before).toBe("Alpha: first letter");
    expect(plan.after).toBe("Alpha one: first letter");
    expect(plan.edit.derived.origin.rowRefs?.r1).toMatchObject({ text: "Alpha one: first letter", aligned: "Alpha one: first letter" });
  });
});

describe("pushPlan: rejected mappings", () => {
  const rejectCase = (id: string, patch: (b: Block) => Block, expected: string, opts?: { rowKey?: string }) => {
    const doc = withBlock(makeDoc(), id, patch);
    expect(reason(pushPlan(id, doc, opts))).toBe(expected);
  };
  const origin = (b: Block) => (b as unknown as { origin: Record<string, unknown> }).origin;
  const setOrigin = (b: Block, changes: Record<string, unknown>) => ({ ...b, origin: { ...origin(b), ...changes } }) as unknown as Block;

  it("a cut label", () => {
    expect(reason(pushPlan("p-long", makeDoc()))).toBe("label-shortened");
  });
  it("a label that is not the item or its term (not reversible)", () => {
    rejectCase("c-term", (b) => setOrigin(b, { generatedHash: hashText("Something else") }), "not-reversible");
  });
  it("merged sources (several refs)", () => {
    rejectCase("c-term", (b) => setOrigin(b, { refs: [...(origin(b).refs as unknown[]), itemRef("l1", ITEMS[1])] }), "multiple-sources");
  });
  it("ai-new", () => {
    rejectCase("c-term", (b) => setOrigin(b, { method: "ai-new", refs: [] }), "ai-new");
  });
  it("detached", () => {
    rejectCase("c-term", (b) => setOrigin(b, { detached: true }), "detached");
  });
  it("a block with no origin", () => {
    expect(reason(pushPlan("h1", makeDoc()))).toBe("not-derived");
  });
  it("a missing block", () => {
    expect(reason(pushPlan("nope", makeDoc()))).toBe("block-not-found");
  });
  it("source deleted: source-missing", () => {
    const doc = makeDoc();
    const gone = { ...doc, blocks: doc.blocks.filter((b) => b.id !== "l1") } as OmniDocument;
    expect(reason(pushPlan("c-term", gone))).toBe("source-missing");
  });
  it("source edited after the block was made: source-changed", () => {
    const doc = withBlock(makeDoc(), "l1", (b) => ({ ...b, content: ["Phishing: tricking users today", ...ITEMS.slice(1)] }) as Block);
    expect(reason(pushPlan("c-term", doc))).toBe("source-changed");
  });
  it("source rewritten beyond recognition: source-unclear", () => {
    const base = makeDoc();
    const doc = withBlock(base, "l1", (b) => ({ ...b, content: ["Reset password now", "Enable two-factor", "Review the audit log"] }) as Block);
    const stray = concept("c-pw", "Reset your password", "Reset your password", itemRef("l1", "Reset your password"));
    const withStray = { ...doc, blocks: [...doc.blocks, stray] } as OmniDocument;
    expect(reason(pushPlan("c-pw", withStray))).toBe("source-unclear");
  });
  it("source with inline markers", () => {
    expect(reason(pushPlan("c-marks", makeDoc()))).toBe("source-has-markers");
  });
  it("nothing to push when the label already matches", () => {
    const doc = withBlock(makeDoc(), "p-item", (b) => ({ ...b, content: "Verify the account" }) as Block);
    expect(reason(pushPlan("p-item", doc))).toBe("nothing-to-push");
  });
  it("a new label with markers or a line break", () => {
    rejectCase("c-head", (b) => ({ ...b, content: "**Bold** start" }) as Block, "invalid-text");
    rejectCase("c-head", (b) => ({ ...b, content: "Two\nlines" }) as Block, "invalid-text");
  });
  it("a new term that contains the delimiter", () => {
    rejectCase("c-term", (b) => ({ ...b, content: "Spear: phishing" }) as Block, "invalid-text");
  });
  it("a whole-block ref to a list is not one to one", () => {
    rejectCase("c-head", (b) => setOrigin(b, { refs: [{ kind: "block", blockId: "l2", text: hashValue(GRID_ITEMS), aligned: hashValue(GRID_ITEMS) }] }), "unsupported-mapping");
  });
  it("table: no row chosen", () => {
    rejectCase("t1", (b) => b, "row-required");
  });
  it("table: mapping broken (shape no longer matches)", () => {
    rejectCase("t1", (b) => setOrigin(b, { shape: { columns: 3 } }), "mapping-broken", { rowKey: "r1" });
  });
  it("table: row keys no longer line up with rows", () => {
    rejectCase("t1", (b) => ({ ...b, content: { ...(b.content as object), rowKeys: ["r1"] } }) as Block, "mapping-broken", { rowKey: "r1" });
  });
  it("table: delimiter changed", () => {
    rejectCase("t1", (b) => setOrigin(b, { delimiter: " - " }), "delimiter-changed", { rowKey: "r1" });
  });
  it("table: row made from a shortened cell", () => {
    rejectCase(
      "t1",
      (b) => setOrigin(b, { rowRefs: { ...(origin(b).rowRefs as object), r1: { text: GRID_ITEMS[0], aligned: GRID_ITEMS[0], generatedHash: hashValue(["Al", "first"]) } } }),
      "label-shortened",
      { rowKey: "r1" },
    );
  });
  it("table: unknown row key and unlinked row", () => {
    rejectCase("t1", (b) => b, "mapping-broken", { rowKey: "zzz" });
    rejectCase("t1", (b) => setOrigin(b, { rowRefs: { r2: (origin(b).rowRefs as Record<string, unknown>).r2 } }), "row-unlinked", { rowKey: "r1" });
  });
  it("never mutates its input", () => {
    const doc = makeDoc();
    const copy = structuredClone(doc);
    pushPlan("c-term", doc);
    pushPlan("t1", doc, { rowKey: "r1" });
    expect(doc).toEqual(copy);
  });
});

describe("pushToSource", () => {
  beforeEach(() => {
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
  });

  const blocksById = (doc: OmniDocument) => new Map(doc.blocks.map((b) => [b.id, b]));
  const store = () => useDocumentStore.getState();
  /** Push as the dialog does: with the plan computed from the document now as `shown`. */
  const push = (id: string, rowKey?: string) => {
    const shown = ok(pushPlan(id, store().document, { rowKey }));
    return store().pushToSource(id, true, { shown, rowKey });
  };

  it("confirmed push edits only the source block and the derived block's origin, and saves", async () => {
    const before = useDocumentStore.getState().document;
    const shown = ok(pushPlan("c-term", before));
    const result = await useDocumentStore.getState().pushToSource("c-term", true, { shown });
    expect(result).toEqual({ ok: true });
    expect(store().undoLog).toHaveLength(1);

    const after = useDocumentStore.getState().document;
    const b = blocksById(before);
    const a = blocksById(after);
    for (const [id, block] of b) {
      if (id === "l1" || id === "c-term") continue;
      expect(a.get(id)).toEqual(block);
    }
    expect((a.get("l1") as { content: string[] }).content).toEqual(["Spearphishing: tricking users", ...ITEMS.slice(1)]);
    const derived = a.get("c-term") as unknown as { content: string; origin: { refs: Array<{ text: string; aligned: string }>; generatedHash: string } };
    expect(derived.content).toBe("Spearphishing");
    expect(derived.origin.refs[0]).toMatchObject({ text: "Spearphishing: tricking users", aligned: "Spearphishing: tricking users" });
    expect(derived.origin.generatedHash).toBe(hashText("Spearphishing"));
    expect(after.title).toBe(before.title);
    // aligned: the block reads as in step again
    expect(linkStatus(a.get("c-term") as never, after)).toBe("in-sync");
    // saved through the save path
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][0].blocks.find((x) => x.id === "l1")?.content).toEqual((a.get("l1") as { content: string[] }).content);
  });

  it("pushes the title for the mind map root", async () => {
    expect(await push("c-root")).toEqual({ ok: true });
    const after = useDocumentStore.getState().document;
    expect(after.title).toBe("Security essentials");
    expect(linkStatus(after.blocks.find((x) => x.id === "c-root") as never, after)).toBe("in-sync");
  });

  it("pushes a table row and keeps the other rows' bookkeeping", async () => {
    const before = useDocumentStore.getState().document;
    expect(await push("t1", "r1")).toEqual({ ok: true });
    const after = useDocumentStore.getState().document;
    expect((after.blocks.find((x) => x.id === "l2") as { content: string[] }).content).toEqual(["Alpha one: first letter", GRID_ITEMS[1]]);
    const t = after.blocks.find((x) => x.id === "t1") as unknown as { content: unknown; origin: { rowRefs: Record<string, { text: string }>; refs: Array<{ aligned: string }> } };
    expect(t.content).toEqual((before.blocks.find((x) => x.id === "t1") as { content: unknown }).content);
    expect(t.origin.rowRefs.r1.text).toBe("Alpha one: first letter");
    expect(t.origin.rowRefs.r2).toEqual((before.blocks.find((x) => x.id === "t1") as unknown as { origin: { rowRefs: Record<string, unknown> } }).origin.rowRefs.r2);
    expect(t.origin.refs[0].aligned).toBe(hashValue(["Alpha one: first letter", GRID_ITEMS[1]]));
  });

  it("an unconfirmed push changes nothing", async () => {
    const before = useDocumentStore.getState().document;
    const shown = ok(pushPlan("c-term", before));
    const result = await useDocumentStore.getState().pushToSource("c-term", false, { shown });
    expect(result).toMatchObject({ ok: false, reason: "not-confirmed" });
    expect(useDocumentStore.getState().document).toBe(before);
    expect(store().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("a missing shown is rejected (missing-shown) before any change", async () => {
    const before = store().document;
    const result = await store().pushToSource("c-term", true, undefined as never);
    expect(result).toMatchObject({ ok: false, reason: "missing-shown" });
    const result2 = await store().pushToSource("c-term", true, {} as never);
    expect(result2).toMatchObject({ ok: false, reason: "missing-shown" });
    expect(store().document).toBe(before);
    expect(store().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("a shown plan that differs from the fresh plan is rejected (stale) before any change", async () => {
    const before = store().document;
    const shown = ok(pushPlan("c-term", before));
    const other = { ...shown, after: "Something else: tricking users" };
    const result = await store().pushToSource("c-term", true, { shown: other });
    expect(result).toMatchObject({ ok: false, reason: "stale" });
    expect(store().document).toBe(before);
    expect(store().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("undo restores the source text and the derived block's origin; exactly one undo record", async () => {
    const before = store().document;
    expect(await push("c-term")).toEqual({ ok: true });
    expect(store().undoLog).toHaveLength(1);
    expect(store().undoLog[0].status).toBe("applied");
    expect(store().document.blocks).not.toEqual(before.blocks);

    const undone = await store().undoAssistantChange();
    expect(undone).toMatchObject({ ok: true });
    const after = store().document;
    expect(after.title).toBe(before.title);
    expect(after.blocks).toEqual(before.blocks);
    expect(store().undoLog[0].status).toBe("undone");
  });

  it("undo restores the title for a title push", async () => {
    const before = store().document;
    expect(await push("c-root")).toEqual({ ok: true });
    expect(store().document.title).toBe("Security essentials");
    expect(await store().undoAssistantChange()).toMatchObject({ ok: true });
    expect(store().document.title).toBe(before.title);
    expect(store().document.blocks).toEqual(before.blocks);
  });

  it("source protection: applied through applyAssistantChangeSet as modifies-source with confirmation only", async () => {
    const before = store().document;
    const original = store().applyAssistantChangeSet;
    const calls: Array<{ changeSet: ChangeSet; options: ApplyAssistantOptions | undefined }> = [];
    useDocumentStore.setState({
      applyAssistantChangeSet: (id, changeSet, options) => {
        calls.push({ changeSet, options });
        return original(id, changeSet, options);
      },
    });
    try {
      expect(await push("c-term")).toEqual({ ok: true });
    } finally {
      useDocumentStore.setState({ applyAssistantChangeSet: original });
    }
    expect(calls).toHaveLength(1);
    const { changeSet, options } = calls[0];
    expect(options?.confirmedSourceChange).toBe(true);
    const assessment = classifyChangeSet(changeSet, before);
    expect(assessment.risk).toBe("modifies-source");
    expect(assessment.needsConfirmation).toBe(true);

    // Without the confirmation the same Change_Set is refused and nothing changes.
    useDocumentStore.setState({ document: before, undoLog: [] });
    mockSave.mockClear();
    const refused = await store().applyAssistantChangeSet(before.id, changeSet);
    expect(refused).toMatchObject({ ok: false, error: { kind: "source-protected" } });
    expect(store().document).toBe(before);
    expect(store().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("a title push is also modifies-source", async () => {
    const before = store().document;
    const original = store().applyAssistantChangeSet;
    let captured: ChangeSet | undefined;
    useDocumentStore.setState({
      applyAssistantChangeSet: (id, changeSet, options) => {
        captured = changeSet;
        return original(id, changeSet, options);
      },
    });
    try {
      await push("c-root");
    } finally {
      useDocumentStore.setState({ applyAssistantChangeSet: original });
    }
    expect(classifyChangeSet(captured as ChangeSet, before).risk).toBe("modifies-source");
  });

  it("refuses a stale plan: the block changed after the dialog was shown", async () => {
    const before = useDocumentStore.getState().document;
    const shown = ok(pushPlan("c-term", before));
    const edited = withBlock(before, "c-term", (b) => ({ ...b, content: "Whaling" }) as Block);
    useDocumentStore.setState({ document: edited });
    const result = await useDocumentStore.getState().pushToSource("c-term", true, { shown });
    expect(result).toMatchObject({ ok: false, reason: "stale" });
    expect(useDocumentStore.getState().document).toBe(edited);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("refuses when the source changed since planning", async () => {
    const before = useDocumentStore.getState().document;
    const shown = ok(pushPlan("c-term", before));
    const moved = withBlock(before, "l1", (b) => ({ ...b, content: ["Phishing: tricking users today", ...ITEMS.slice(1)] }) as Block);
    useDocumentStore.setState({ document: moved });
    const result = await useDocumentStore.getState().pushToSource("c-term", true, { shown });
    expect(result).toMatchObject({ ok: false, reason: "source-changed" });
    expect(useDocumentStore.getState().document).toBe(moved);
  });

  it("refuses a lossy mapping with its reason", async () => {
    const before = useDocumentStore.getState().document;
    const result = await useDocumentStore.getState().pushToSource("p-long", true, { shown: ok(pushPlan("c-term", before)) });
    expect(result).toMatchObject({ ok: false, reason: "label-shortened" });
    expect(useDocumentStore.getState().document).toBe(before);
  });

  it("flushes pending edits first and plans against the flushed document", async () => {
    const flushed = withBlock(store().document, "c-head", (b) => ({ ...b, content: "Flushed label" }) as Block);
    const shown = ok(pushPlan("c-head", flushed));
    const unregister = registerBeforeDocumentChange(() => {
      const doc = useDocumentStore.getState().document;
      useDocumentStore.setState({ document: withBlock(doc, "c-head", (b) => ({ ...b, content: "Flushed label" }) as Block) });
    });
    try {
      expect(await store().pushToSource("c-head", true, { shown })).toEqual({ ok: true });
      const after = useDocumentStore.getState().document;
      expect((after.blocks.find((x) => x.id === "h1") as { content: string }).content).toBe("Flushed label");
    } finally {
      unregister();
    }
  });

  it("keeps the edit and reports a save failure; the undo log stays consistent and undo works", async () => {
    const before = store().document;
    mockSave.mockRejectedValueOnce(new Error("disk full"));
    const result = await push("c-head");
    expect(result).toEqual({ ok: true, saveError: "disk full" });
    expect((store().document.blocks.find((x) => x.id === "h1") as { content: string }).content).toBe("Starting out");
    expect(store().undoLog).toHaveLength(1);
    expect(store().undoLog[0].status).toBe("applied");

    expect(await store().undoAssistantChange()).toMatchObject({ ok: true });
    expect(store().document.blocks).toEqual(before.blocks);
  });
});
