/**
 * T6.15: "Keep mine", "Detach" and "Choose source" change only the origin bookkeeping of one block.
 * Design §8.2, NR4.8. The api module is mocked (no network).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { linkStatus, contentHash, rowLinkStatuses } from "../core/views/linkStatus";
import { hashValue } from "../core/document/hash";
import { keepMineOrigin, detachOrigin, chooseSourceOrigin, refChoices } from "../core/views/originActions";

const ITEM = "Reset your password";

function makeDoc(sourceItems: string[] | null = [ITEM, "Contact support", "Log out"]): OmniDocument {
  const blocks: unknown[] = [];
  if (sourceItems) blocks.push({ id: "s1", type: "list", content: sourceItems });
  blocks.push({ id: "s2", type: "list", content: ["Billing question", "Delete my account"] });
  blocks.push({
    id: "n1",
    type: "concept",
    content: ITEM,
    origin: {
      method: "rule",
      generatedHash: contentHash(ITEM),
      refs: [{ kind: "item", blockId: "s1", text: ITEM, aligned: ITEM }],
    },
  });
  blocks.push({ id: "n2", type: "concept", content: "Other", origin: { method: "ai-new", refs: [] } });
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks,
    relationships: [{ id: "r1", sourceBlockId: "n1", targetBlockId: "n2", type: "related" }],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as unknown as OmniDocument;
}

function seed(doc: OmniDocument) {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
}

const block = (doc: OmniDocument, id: string) => doc.blocks.find((b) => b.id === id)!;
const withoutOrigin = (doc: OmniDocument, id: string) => ({
  ...doc,
  updatedAt: "",
  blocks: doc.blocks.map((b) => (b.id === id ? { ...b, origin: undefined } : b)),
});

/** Edit source s1 as the Text editor would. */
function editSource(doc: OmniDocument, items: string[] | null): OmniDocument {
  const blocks = items === null
    ? doc.blocks.filter((b) => b.id !== "s1")
    : doc.blocks.map((b) => (b.id === "s1" ? { ...b, content: items } : b));
  return { ...doc, blocks } as OmniDocument;
}

beforeEach(() => seed(makeDoc()));

describe("keepMine", () => {
  it("clears 'source changed' and changes only the origin of that block", async () => {
    const changed = editSource(makeDoc(), ["Reset your password now", "Contact support", "Log out"]);
    seed(changed);
    expect(linkStatus(block(changed, "n1"), changed)).toBe("source-changed");

    const res = await useDocumentStore.getState().keepMine("n1");
    expect(res).toEqual({ ok: true });

    const after = useDocumentStore.getState().document;
    expect(linkStatus(block(after, "n1"), after)).toBe("in-sync");
    const ref = block(after, "n1").origin!.refs[0];
    expect(ref.aligned).toBe(ref.text);
    expect(ref.text).toBe("Reset your password now");
    expect(block(after, "n1").content).toBe(ITEM);
    expect(block(after, "n1").origin!.generatedHash).toBe(contentHash(ITEM));
    expect(withoutOrigin(after, "n1")).toEqual(withoutOrigin(changed, "n1"));
  });

  it("keeps the edited state: edited-and-source-changed becomes edited", async () => {
    const changed = editSource(makeDoc(), ["Reset your password now"]);
    const edited = { ...changed, blocks: changed.blocks.map((b) => (b.id === "n1" ? { ...b, content: "My own label" } : b)) } as OmniDocument;
    seed(edited);
    expect(linkStatus(block(edited, "n1"), edited)).toBe("edited-and-source-changed");
    await useDocumentStore.getState().keepMine("n1");
    const after = useDocumentStore.getState().document;
    expect(linkStatus(block(after, "n1"), after)).toBe("edited");
    expect(block(after, "n1").content).toBe("My own label");
  });

  it("with an unresolved source only sets aligned = text, and the status stays", () => {
    const doc = editSource(makeDoc(), ["Totally unrelated words here", "Contact support"]);
    const before = linkStatus(block(doc, "n1"), doc);
    const res = keepMineOrigin(block(doc, "n1"), doc);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.origin.refs[0]).toEqual({ kind: "item", blockId: "s1", text: ITEM, aligned: ITEM });
    const next = { ...doc, blocks: doc.blocks.map((b) => (b.id === "n1" ? { ...b, origin: res.origin } : b)) } as OmniDocument;
    expect(linkStatus(block(next, "n1"), next)).toBe(before);
  });

  it("is a no-op for refs already in step, and rejects blocks without a live source link", () => {
    const doc = makeDoc();
    const res = keepMineOrigin(block(doc, "n1"), doc);
    expect(res).toEqual({ ok: true, origin: block(doc, "n1").origin });
    expect(keepMineOrigin(block(doc, "n2"), doc).ok).toBe(false);
    expect(keepMineOrigin(block(doc, "s1"), doc).ok).toBe(false);
    const detached = { origin: { ...block(doc, "n1").origin!, detached: true } };
    expect(keepMineOrigin(detached, doc).ok).toBe(false);
  });
});

describe("keepMine: refs, title, rowRefs", () => {
  const apply = (doc: OmniDocument, id: string) => {
    const res = keepMineOrigin(block(doc, id), doc);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error);
    return { res, next: { ...doc, blocks: doc.blocks.map((b) => (b.id === id ? { ...b, origin: res.origin } : b)) } as OmniDocument };
  };
  it("refreshes a block ref and a title ref, and the status no longer reports source-changed", () => {
    const doc = {
      ...makeDoc(),
      title: "New title",
      blocks: [
        { id: "s1", type: "list", content: ["a", "b changed"] },
        { id: "d1", type: "concept", content: "x", origin: { method: "rule", generatedHash: contentHash("x"), refs: [{ kind: "block", blockId: "s1", text: "old-hash", aligned: "old-hash" }] } },
        { id: "d2", type: "concept", content: "y", origin: { method: "rule", generatedHash: contentHash("y"), refs: [{ kind: "title", text: "Old title", aligned: "Old title" }] } },
      ],
      relationships: [],
    } as unknown as OmniDocument;
    for (const id of ["d1", "d2"]) {
      expect(linkStatus(block(doc, id), doc)).toBe("source-changed");
      const { next } = apply(doc, id);
      expect(linkStatus(block(next, id), next)).toBe("in-sync");
      expect(block(next, id).content).toBe(block(doc, id).content);
      expect(block(next, id).origin!.generatedHash).toBe(block(doc, id).origin!.generatedHash);
    }
    const { res } = apply(doc, "d1");
    expect(res.origin.refs[0]).toEqual({ kind: "block", blockId: "s1", text: contentHash(["a", "b changed"]), aligned: contentHash(["a", "b changed"]) });
    expect(apply(doc, "d2").res.origin.refs[0]).toEqual({ kind: "title", text: "New title", aligned: "New title" });
  });
  it("refreshes an anchored item ref to the new text", () => {
    const doc = editSource(makeDoc(), ["Reset your password now", "Contact support", "Log out"]);
    const { res } = apply(doc, "n1");
    expect(res.origin.refs[0]).toEqual({ kind: "item", blockId: "s1", text: "Reset your password now", aligned: "Reset your password now" });
  });
  const tableDoc = (items: string[], rowKeys = ["r1", "r2", "r3", "r4"]): OmniDocument => {
    const rows = [["Alpha", "first thing"], ["Bravo", "second thing"], ["Charlie", "third thing"], ["Delta", "fourth thing"]];
    const texts = ["Alpha: first thing", "Bravo: second thing", "Charlie: third thing", "Delta: fourth thing"];
    const rowRefs = Object.fromEntries(rowKeys.map((k, i) => [k, { text: texts[i], aligned: texts[i], generatedHash: hashValue(rows[i]) }]));
    return {
      ...makeDoc(),
      blocks: [
        { id: "s1", type: "list", content: items },
        { id: "t1", type: "table", content: { columns: ["Term", "Description"], rows, rowKeys }, origin: { method: "rule", generatedHash: "tbl", shape: { columns: 2 }, refs: [{ kind: "block", blockId: "s1", text: contentHash(texts), aligned: contentHash(texts) }], rowRefs } },
      ],
      relationships: [],
    } as unknown as OmniDocument;
  };
  it("refreshes rowRefs of confidently matched rows only and leaves other rows and hashes alone", () => {
    const doc = tableDoc(["Alpha: very first thing", "Bravo: second thing", "Charlie: third thing", "Totally different words"]);
    const before = block(doc, "t1").origin!.rowRefs!;
    const statuses = rowLinkStatuses(block(doc, "t1"), doc)!;
    expect(statuses.r1).not.toBe("in-sync");
    const { res, next } = apply(doc, "t1");
    const after = res.origin.rowRefs!;
    expect(after.r1).toEqual({ ...before.r1, text: "Alpha: very first thing", aligned: "Alpha: very first thing" });
    expect(after.r2).toEqual(before.r2);
    expect(after.r3).toEqual(before.r3);
    expect(after.r4).toEqual(before.r4); // unresolved or missing is not guessed
    expect(rowLinkStatuses(block(next, "t1"), next)!.r1).toBe("in-sync");
    expect(rowLinkStatuses(block(next, "t1"), next)!.r4).toBe(statuses.r4);
    expect(block(next, "t1").content).toEqual(block(doc, "t1").content);
    expect(block(next, "t1").type).toBe("table");
    expect(res.origin.generatedHash).toBe("tbl");
  });
  it("does not touch rowRefs when the row mapping is broken", () => {
    const doc = tableDoc(["Alpha: very first thing", "Bravo: second thing", "Charlie: third thing", "Delta: fourth thing"]);
    const broken = { ...block(doc, "t1"), content: { ...(block(doc, "t1").content as object), rowKeys: ["r1"] } };
    const res = keepMineOrigin(broken, doc);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.origin.rowRefs).toEqual(block(doc, "t1").origin!.rowRefs);
  });
});
describe("detach", () => {
  it("sets detached, keeps refs and content, and the block drops out of update eligibility", async () => {
    const changed = editSource(makeDoc(), ["Reset your password now"]);
    seed(changed);
    await useDocumentStore.getState().detach("n1");
    const after = useDocumentStore.getState().document;
    const n1 = block(after, "n1");
    expect(linkStatus(n1, after)).toBe("detached");
    expect(n1.origin).toEqual({ ...block(changed, "n1").origin, detached: true });
    expect(n1.content).toBe(ITEM);
    expect(withoutOrigin(after, "n1")).toEqual(withoutOrigin(changed, "n1"));
    // "Update all unedited" only takes in-sync-or-source-changed, unedited blocks: detached is skipped.
    expect(["in-sync", "source-changed"]).not.toContain(linkStatus(n1, after));
  });

  it("rejects a block with no origin and a block already detached", async () => {
    const doc = makeDoc();
    expect(detachOrigin(block(doc, "s1")).ok).toBe(false);
    const once = detachOrigin(block(doc, "n1"));
    expect(once.ok).toBe(true);
    if (once.ok) expect(detachOrigin({ origin: once.origin }).ok).toBe(false);
  });
});

describe("chooseSource", () => {
  const rewritten = () => editSource(makeDoc(), ["Totally unrelated words here", "Contact support"]);

  it("replaces only the chosen ref of a missing source and nothing else", async () => {
    const gone = editSource(makeDoc(), null);
    seed(gone);
    expect(linkStatus(block(gone, "n1"), gone)).toBe("missing");
    const { state, candidates } = refChoices(block(gone, "n1"), 0, gone);
    expect(state).toBe("missing");
    expect(candidates.length).toBeGreaterThan(0);

    const res = await useDocumentStore.getState().chooseSource("n1", 0, { blockId: "s2", itemIndex: 1, text: "Delete my account" });
    expect(res).toEqual({ ok: true });
    const after = useDocumentStore.getState().document;
    const n1 = block(after, "n1");
    expect(n1.origin!.refs).toEqual([{ kind: "item", blockId: "s2", text: "Delete my account", aligned: "Delete my account" }]);
    expect(n1.origin!.generatedHash).toBe(contentHash(ITEM));
    expect(n1.content).toBe(ITEM);
    expect(withoutOrigin(after, "n1")).toEqual(withoutOrigin(gone, "n1"));
    expect(linkStatus(n1, after)).toBe("in-sync");
  });

  it("changes only the ref at refIndex when the block has several refs", () => {
    const gone = editSource(makeDoc(), null);
    const n1 = block(gone, "n1");
    const other = { kind: "item" as const, blockId: "s2", text: "Billing question", aligned: "Billing question" };
    const multi = { origin: { ...n1.origin!, refs: [n1.origin!.refs[0], other] } };
    const res = chooseSourceOrigin(multi, 0, { blockId: "s2", itemIndex: 1, text: "Delete my account" }, gone);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.origin.refs[1]).toEqual(other);
      expect(res.origin.refs[0]).toMatchObject({ blockId: "s2", text: "Delete my account" });
    }
  });

  it("accepts a candidate offered for an unresolved ref", () => {
    const doc = rewritten();
    const { state, candidates } = refChoices(block(doc, "n1"), 0, doc);
    if (state === "unresolved") {
      expect(candidates.length).toBeGreaterThan(0);
      expect(chooseSourceOrigin(block(doc, "n1"), 0, candidates[0], doc).ok).toBe(true);
    } else {
      expect(state).toBe("missing"); // nothing resembles it: still choosable
      expect(chooseSourceOrigin(block(doc, "n1"), 0, { blockId: "s1", itemIndex: 1, text: "Contact support" }, doc).ok).toBe(true);
    }
  });

  it("rejects a ref that is in step or only changed", () => {
    const doc = makeDoc();
    expect(chooseSourceOrigin(block(doc, "n1"), 0, { blockId: "s1", itemIndex: 1, text: "Contact support" }, doc).ok).toBe(false);
    const changed = editSource(doc, ["Reset your password now", "Contact support"]);
    expect(chooseSourceOrigin(block(changed, "n1"), 0, { blockId: "s1", itemIndex: 1, text: "Contact support" }, changed).ok).toBe(false);
  });

  it("rejects bad refIndex, bad candidates and non-source targets", () => {
    const gone = editSource(makeDoc(), null);
    const n1 = block(gone, "n1");
    const ok = { blockId: "s2", itemIndex: 0, text: "Billing question" };
    expect(chooseSourceOrigin(n1, 5, ok, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, -1, ok, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, 0.5, ok, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, 0, { ...ok, text: "Not there" }, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, 0, { ...ok, itemIndex: 9 }, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, 0, { blockId: "nope", itemIndex: 0, text: "x" }, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, 0, { blockId: "n2", itemIndex: 0, text: "Other" }, gone).ok).toBe(false);
    expect(chooseSourceOrigin(n1, 0, { blockId: "s2", text: "Billing question" }, gone).ok).toBe(false);
  });
});

describe("store: invalid input and saving", () => {
  it("leaves the document and the saved copies untouched when an action is rejected", async () => {
    const doc = makeDoc();
    seed(doc);
    const s = useDocumentStore.getState();
    expect((await s.keepMine("missing-id")).ok).toBe(false);
    expect((await s.detach("s1")).ok).toBe(false);
    expect((await s.chooseSource("n1", 0, { blockId: "s2", itemIndex: 0, text: "Billing question" })).ok).toBe(false);
    expect(useDocumentStore.getState().document).toBe(doc);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("saves an accepted action through the normal save path, and leaves the undo log alone", async () => {
    const doc = makeDoc();
    seed(doc);
    await useDocumentStore.getState().detach("n1");
    expect(mockSave).toHaveBeenCalledTimes(1);
    const saved = mockSave.mock.calls[0][0];
    expect(block(saved, "n1").origin!.detached).toBe(true);
    expect(block(saved, "s1")).toEqual(block(doc, "s1"));
    expect(useDocumentStore.getState().undoLog).toEqual([]);
  });

  it("never changes source blocks", async () => {
    const changed = editSource(makeDoc(), ["Reset your password now"]);
    seed(changed);
    await useDocumentStore.getState().keepMine("n1");
    const after = useDocumentStore.getState().document;
    expect(block(after, "s1")).toEqual(block(changed, "s1"));
    expect(block(after, "s2")).toEqual(block(changed, "s2"));
    expect(after.title).toBe(changed.title);
    expect(after.relationships).toEqual(changed.relationships);
  });
});
