/**
 * T6.10: link statuses with matching. Statuses are computed from the document, never stored.
 * Design Â§3.3, Â§3.4, Â§8.1. Requirements NR4.4, NR4.8, NR4.9, NR4.10.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";
import { contentHash, linkStatus, linkStatusLabel, rowLinkStatuses } from "../core/views/linkStatus";
import { resolveRef } from "../core/views/matching";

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
import { withApproval } from "./helpers/approval";

const ITEMS = ["Reset your password", "Enable two-factor", "Review the audit log"];

function makeDoc(items: string[] = ITEMS, extraSource?: OmniDocument["blocks"][number]): OmniDocument {
  const derived = {
    id: "n",
    type: "concept",
    content: "Reset your password",
    origin: {
      method: "rule",
      refs: [{ kind: "item", blockId: "src", text: "Reset your password", aligned: "Reset your password" }],
      generatedHash: contentHash("Reset your password"),
    },
  };
  return {
    id: "doc-1",
    title: "Security",
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks: [{ id: "src", type: "list", content: items }, ...(extraSource ? [extraSource] : []), derived],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as unknown as OmniDocument;
}

const withItems = (doc: OmniDocument, items: string[]): OmniDocument => ({
  ...doc,
  blocks: doc.blocks.map((b) => (b.id === "src" ? { ...b, content: items } : b)),
});
const derivedOf = (doc: OmniDocument) => doc.blocks.find((b) => b.id === "n")!;
const statusOf = (doc: OmniDocument) => linkStatus(derivedOf(doc), doc);

describe("linkStatus with matching", () => {
  it("a small edit of the source gives source-changed and leaves the derived block untouched", () => {
    const before = makeDoc();
    const after = withItems(before, ["Reset your password now", ITEMS[1], ITEMS[2]]);
    const derivedBefore = structuredClone(derivedOf(after));
    expect(statusOf(after)).toBe("source-changed");
    const d = derivedOf(after);
    expect(d).toEqual(derivedBefore);
    expect(d.origin!.refs[0]).toMatchObject({ text: "Reset your password", aligned: "Reset your password" });
    expect(d.content).toBe("Reset your password");
    expect(d.origin!.generatedHash).toBe(contentHash("Reset your password"));
    expect(statusOf(before)).toBe("in-sync");
  });

  it("deleting the source block gives missing and keeps the derived block", () => {
    const doc = makeDoc();
    const gone: OmniDocument = { ...doc, blocks: doc.blocks.filter((b) => b.id !== "src") };
    expect(statusOf(gone)).toBe("missing");
    expect(derivedOf(gone)).toEqual(derivedOf(doc));
  });

  it("a rewrite gives unresolved, with candidates from the matching step", () => {
    const rewritten = withItems(makeDoc(), ["Reset password now", ITEMS[1], ITEMS[2]]);
    const ref = derivedOf(rewritten).origin!.refs[0];
    // sanity: the ref has candidates but no confident match
    const m = resolveRef(ref, { blocks: [{ ...rewritten.blocks[0], content: ["Reset your password"] }] }, rewritten);
    expect(m.confident).toBe(false);
    expect(m.status).toBe("unresolved");
    expect(m.candidates!.length).toBeGreaterThan(0);
    expect(statusOf(rewritten)).toBe("unresolved");
  });

  it("an item whose text is gone and resembles nothing is missing", () => {
    expect(statusOf(withItems(makeDoc(), ["Alpha", "Beta", "Gamma"]))).toBe("missing");
  });

  it("a source moved to another position stays resolved", () => {
    const moved = withItems(makeDoc(), [ITEMS[1], ITEMS[2], ITEMS[0]]);
    expect(statusOf(moved)).toBe("in-sync");
  });

  it("a rewrite beside an edit of the derived block still reports unresolved", () => {
    const rewritten = withItems(makeDoc(), ["Reset password now", ITEMS[1], ITEMS[2]]);
    const edited = { ...rewritten, blocks: rewritten.blocks.map((b) => (b.id === "n" ? { ...b, content: "Mine" } : b)) };
    expect(statusOf(edited)).toBe("unresolved");
  });

  it("table rows report source-changed, unresolved and missing from their own refs", () => {
    const rowRef = (text: string, row: string[]) => ({ text, aligned: text, generatedHash: contentHash(row) });
    const rows = [["Reset your password", "a"], ["Enable two-factor", "b"], ["Review the audit log", "c"]];
    const table = {
      id: "t",
      type: "table",
      content: { columns: ["A", "B"], rows, rowKeys: ["r1", "r2", "r3"] },
      origin: {
        method: "rule",
        refs: [{ kind: "block", blockId: "src", text: "x", aligned: "x" }],
        generatedHash: "g",
        rowRefs: { r1: rowRef(rows[0][0], rows[0]), r2: rowRef(rows[1][0], rows[1]), r3: rowRef(rows[2][0], rows[2]) },
      },
    };
    const base = makeDoc();
    const doc = { ...withItems(base, ["Reset your Password", "Enable two factor login", "Zzz"]), blocks: [...withItems(base, ["Reset your Password", "Enable two factor login", "Zzz"]).blocks, table] } as unknown as OmniDocument;
    const out = rowLinkStatuses(table as never, doc)!;
    expect(out.r1).toBe("source-changed");
    expect(out.r2).toBe("unresolved");
    expect(out.r3).toBe("missing");
  });

  it("has plain-word labels for the new statuses", () => {
    expect(linkStatusLabel("source-changed")).toBe("source changed");
    expect(linkStatusLabel("missing")).toBe("source missing");
    expect(linkStatusLabel("unresolved")).toBe("source unclear");
  });

  it("never stores a status in the document", () => {
    const doc = withItems(makeDoc(), ["Reset your password now", ITEMS[1], ITEMS[2]]);
    const json = JSON.stringify(doc);
    statusOf(doc);
    expect(JSON.stringify(doc)).toBe(json);
    expect(json).not.toMatch(/linkStatus|source-changed|unresolved|"status"/);
  });
});

describe("statuses after a Change_Set apply and undo", () => {
  beforeEach(() => {
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
    const doc = makeDoc();
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  });

  it("recomputes after apply and returns to the earlier statuses after undo, with no stored status", async () => {
    const store = () => withApproval(useDocumentStore.getState());
    const before = store().document;
    const statusBefore = statusOf(before);
    expect(statusBefore).toBe("in-sync");

    const cs = {
      operations: [
        {
          op: "updateBlock",
          id: "src",
          expected: { type: "list", content: ITEMS },
          changes: { content: ["Reset your password now", ITEMS[1], ITEMS[2]] },
        },
      ],
    } as ChangeSet;
    const applied = await store().applyAssistantChangeSet("doc-1", cs);
    expect(applied.ok).toBe(true);
    expect(statusOf(store().document)).toBe("source-changed");
    expect(derivedOf(store().document)).toEqual(derivedOf(before));
    expect(JSON.stringify(store().document)).not.toMatch(/source-changed|linkStatus/);

    const undone = await store().undoAssistantChange();
    expect(undone.ok).toBe(true);
    expect(statusOf(store().document)).toBe(statusBefore);
  });
});
