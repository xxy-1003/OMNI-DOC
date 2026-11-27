/**
 * Rejected pending edits stay recoverable: never silently replaced, dropped or
 * skipped; view switches are blocked while a rejected draft is on screen;
 * drafts that are no longer on screen can only be discarded explicitly; an
 * old draft can't overwrite newer content of the same block or cell.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OmniDocument } from "@shared/document";

const calls: string[] = [];
vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => { calls.push(`save:${doc.id}`); return { ...doc }; },
  getDocument: async (id: string) => { calls.push(`get:${id}`); return makeDoc(id); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { OmniDocumentSchema } from "../core/document";
import {
  clearPendingEdit,
  discardPendingEdit,
  flushPendingEdits,
  hasPendingEdits,
  isPreservedPendingEdit,
  setPendingEdit,
} from "../components/shared/pendingEdits";
import { prepareViewSwitch } from "../components/shared/viewSwitch";
import { commitGridEdit } from "../components/grid/gridCommit";

function makeDoc(id = "doc-1"): OmniDocument {
  return OmniDocumentSchema.parse({
    id, title: "T", schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [
      { id: "p", type: "paragraph", content: "Para" },
      { id: "t", type: "table", content: { columns: ["A"], rows: [["1"], ["2"]] } },
    ],
    relationships: [], views: {},
  });
}

const state = () => useDocumentStore.getState();
const content = (id: string) => state().document.blocks.find((b) => b.id === id)!.content;

/** A draft whose commit fails until `ok` is set (e.g. "document loading"). */
function controllable(commit: () => void) {
  const ctl = { ok: false, commits: 0 };
  const fn = () => {
    if (!ctl.ok) throw new Error("draft rejected");
    ctl.commits += 1;
    commit();
  };
  return { ctl, fn };
}

beforeEach(() => {
  calls.length = 0;
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc, makeDoc("doc-2")], isLoading: false, isSaving: false, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  // Remove anything a test left behind (including preserved keys).
  const { failedKeys } = flushPendingEdits();
  for (const key of failedKeys) clearPendingEdit(key);
  vi.restoreAllMocks();
});

describe("setPendingEdit never silently replaces an older draft", () => {
  it("re-registering the same callback is a no-op", () => {
    const fn = vi.fn();
    setPendingEdit("k", fn);
    setPendingEdit("k", fn);
    expect(fn).not.toHaveBeenCalled();
    expect(flushPendingEdits()).toEqual({ flushed: 1, failures: [], failedKeys: [] });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("an older committable draft is committed before the new one is registered", () => {
    const older = vi.fn();
    const newer = vi.fn();
    setPendingEdit("k", older);
    setPendingEdit("k", newer);
    expect(older).toHaveBeenCalledTimes(1);
    flushPendingEdits();
    expect(older).toHaveBeenCalledTimes(1);
    expect(newer).toHaveBeenCalledTimes(1);
  });

  it("an older rejected draft is preserved (not dropped), ahead of the new one", () => {
    const order: string[] = [];
    const { ctl, fn: older } = controllable(() => order.push("older"));
    setPendingEdit("k", older);
    setPendingEdit("k", () => order.push("newer"));

    const result = flushPendingEdits();
    expect(result.failedKeys).toHaveLength(1);
    expect(isPreservedPendingEdit(result.failedKeys[0])).toBe(true);
    expect(order).toEqual(["newer"]);
    expect(hasPendingEdits()).toBe(true);

    ctl.ok = true; // e.g. loading finished
    expect(flushPendingEdits().failedKeys).toEqual([]);
    expect(order).toEqual(["newer", "older"]);
    expect(hasPendingEdits()).toBe(false);
  });

  it("a preserved draft blocks document lifecycle actions until resolved", async () => {
    const { ctl, fn } = controllable(() => {});
    setPendingEdit("grid:doc-1", fn);
    setPendingEdit("grid:doc-1", () => {});
    await state().openDocument("doc-2");
    expect(calls).not.toContain("get:doc-2");
    expect(state().document.id).toBe("doc-1");
    ctl.ok = true;
    await state().openDocument("doc-2");
    expect(state().document.id).toBe("doc-2");
  });

  it("discardPendingEdit removes a draft without committing it", () => {
    const { ctl, fn } = controllable(() => {});
    setPendingEdit("k", fn);
    discardPendingEdit("k");
    ctl.ok = true;
    expect(flushPendingEdits().flushed).toBe(0);
    expect(ctl.commits).toBe(0);
  });
});

describe("prepareViewSwitch", () => {
  it("switches when every draft commits", () => {
    const fn = vi.fn();
    setPendingEdit("k", fn);
    const confirm = vi.fn(() => true);
    expect(prepareViewSwitch(confirm)).toBe(true);
    expect(fn).toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("stays (no prompt) while a rejected draft is still on screen; the draft is kept", () => {
    const { ctl, fn } = controllable(() => {});
    setPendingEdit("grid:doc-1", fn);
    const confirm = vi.fn(() => true);
    expect(prepareViewSwitch(confirm)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(hasPendingEdits()).toBe(true);
    ctl.ok = true; // retry succeeds → switching is allowed again
    expect(prepareViewSwitch(confirm)).toBe(true);
    expect(ctl.commits).toBe(1);
  });

  it("only off-screen (preserved) drafts rejected: asks; Cancel stays and keeps them", () => {
    const { fn } = controllable(() => {});
    setPendingEdit("k", fn);
    setPendingEdit("k", vi.fn()); // older draft preserved; newer commits fine
    const confirm = vi.fn(() => false);
    expect(prepareViewSwitch(confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatch(/draft rejected/);
    expect(hasPendingEdits()).toBe(true);
  });

  it("…OK discards them explicitly and switches; nothing is committed", async () => {
    const { ctl, fn } = controllable(() => {});
    setPendingEdit("k", fn);
    setPendingEdit("k", vi.fn());
    expect(prepareViewSwitch(() => true)).toBe(true);
    expect(hasPendingEdits()).toBe(false);
    ctl.ok = true;
    flushPendingEdits();
    expect(ctl.commits).toBe(0);
    await state().openDocument("doc-2");
    expect(state().document.id).toBe("doc-2");
  });

  it("an on-screen rejection plus an off-screen one: stays without asking", () => {
    const off = controllable(() => {});
    setPendingEdit("k", off.fn);
    setPendingEdit("k", vi.fn());
    const visible = controllable(() => {});
    setPendingEdit("grid:doc-1", visible.fn);
    const confirm = vi.fn(() => true);
    expect(prepareViewSwitch(confirm)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("old drafts can't overwrite newer content (same tab)", () => {
  it("a rejected Grid cell draft sets the 'changed elsewhere' error", async () => {
    await state().updateContentBlock("t", { content: { columns: ["A"], rows: [["Newer"], ["2"]] } });
    expect(() =>
      commitGridEdit("doc-1", { kind: "cell", blockId: "t", row: 0, column: 0, rows: 2, columns: 1 }, "1", "Old draft")
    ).toThrow(/changed elsewhere/);
    expect(state().error).toMatch(/changed elsewhere/);
  });

  it("a Grid cell draft is rejected if that cell changed; other cells may change", async () => {
    await state().updateContentBlock("t", { content: { columns: ["A"], rows: [["1"], ["two"]] } });
    expect(() =>
      commitGridEdit("doc-1", { kind: "cell", blockId: "t", row: 1, column: 0, rows: 2, columns: 1 }, "2", "old")
    ).toThrow(/changed elsewhere/);
    expect(content("t")).toEqual({ columns: ["A"], rows: [["1"], ["two"]] });
    commitGridEdit("doc-1", { kind: "cell", blockId: "t", row: 0, column: 0, rows: 2, columns: 1 }, "1", "one");
    expect(content("t")).toEqual({ columns: ["A"], rows: [["one"], ["two"]] });
  });

  it("a preserved old Grid draft committed later can't overwrite a newer edit of the same block", async () => {
    // Old draft (started from "Para"), rejected while loading → preserved.
    useDocumentStore.setState({ isLoading: true });
    const target = { kind: "cell", blockId: "t", row: 0, column: 0, rows: 2, columns: 1 } as const;
    const older = () => { commitGridEdit("doc-1", target, "1", "Old draft"); };
    setPendingEdit("grid:doc-1", older);
    setPendingEdit("grid:doc-1", () => {}); // new Grid edit registered → older preserved
    useDocumentStore.setState({ isLoading: false });
    // Newer edit saved directly (Enter), not via the registry.
    commitGridEdit("doc-1", target, "1", "Newer edit");
    // The preserved old draft is retried: rejected, newer content kept.
    const { failedKeys } = flushPendingEdits();
    expect(failedKeys).toHaveLength(1);
    expect(content("t")).toEqual({ columns: ["A"], rows: [["Newer edit"], ["2"]] });
  });
});
