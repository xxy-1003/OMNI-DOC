/**
 * T6.7: derived-table rows. Update all unedited takes unedited rows and never overwrites an edited
 * one; nothing refreshes a row by itself; a mapping-broken table offers no row action.
 * **Validates: Requirements NR4.4, NR4.5**
 * No server, no Gemini.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/api")>()),
  saveDocument,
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

import { DerivedTableEditor } from "../components/grid/DerivedTableEditor";
import { derivedTableInfo } from "../core/views/derivedRows";
import { planUpdate, planUpdateAllUnedited } from "../core/views/sync";
import { pushPlan } from "../core/views/push";
import { useDocumentStore } from "../store/documentStore";
import "../store/proposalFreshness";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { proposeUpdateAllUnedited } from "../store/updateActions";
import { changeSourceItem, editRowCell, makeDerivedDoc, mapBlock, rowKeysOf, tableOf, termEntry } from "./helpers/updateFixtures";

const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

/** All three glossary entries changed in the source; row 2 (index 1) was edited by hand. */
function docWithEditedRow(): OmniDocument {
  let d = makeDerivedDoc(2, 3);
  for (let i = 0; i < 3; i++) d = changeSourceItem(d, "G1", i, termEntry(i, " revised"));
  return editRowCell(d, 1, 1, "my own words");
}

const setDoc = (d: OmniDocument) =>
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
const doc = () => useDocumentStore.getState().document;

beforeEach(() => {
  useProposalStore.getState().clear();
  saveDocument.mockClear();
});

describe("Update all unedited and table rows", () => {
  it("includes rows that still match their generatedHash and skips an edited row (reason edited)", () => {
    const d = docWithEditedRow();
    const keys = rowKeysOf(d);
    const { plans, skipped } = planUpdateAllUnedited(d, "grid");
    expect(skipped.find((s) => s.blockId === tableOf(d).id)).toBeUndefined();
    const plan = plans.find((p) => p.blockId === tableOf(d).id)!;
    expect(plan.kind === "rule" && plan.rows?.map((r) => [r.key, r.action, r.reason ?? null])).toEqual([
      [keys[0], "update", null],
      [keys[1], "skipped", "edited"],
      [keys[2], "update", null],
    ]);
    expect(plan.kind === "rule" && plan.needsConfirmation).toBe(false);
  });

  it("applying it never overwrites the edited row and refreshes the other rows", async () => {
    const d = docWithEditedRow();
    setDoc(d);
    const r = proposeUpdateAllUnedited("grid");
    if (!r.ok) throw new Error("expected a Proposal");
    // The table still reads as edited, so the apply guard wants the confirmation; the card must say so.
    expect(r.proposal.update!.requiresConfirmation).toBe(true);
    expect(await applyProposal(r.proposal.id)).toMatchObject({ ok: false, reason: "needs-confirmation" });
    expect(doc()).toBe(d);
    const outcome = await applyProposal(r.proposal.id, { confirmed: true });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });

    const rows = (tableOf(doc()).content as { rows: string[][] }).rows;
    const before = (tableOf(d).content as { rows: string[][] }).rows;
    expect(rows[1]).toEqual(before[1]);
    expect(rows[1][1]).toBe("my own words");
    expect(rows[0]).not.toEqual(before[0]);
    expect(rows[2]).not.toEqual(before[2]);
    // The edited row is not refreshed: it is still edited, and its source still differs.
    expect(derivedTableInfo(tableOf(doc()), doc())!.rows.map((x) => x.status)).toEqual(["in-sync", "edited-and-source-changed", "in-sync"]);
  });

  it("a table whose only changed row is edited is skipped as edited, and nothing is proposed", () => {
    let d = makeDerivedDoc(2, 3);
    d = changeSourceItem(d, "G1", 1, termEntry(1, " revised"));
    d = editRowCell(d, 1, 1, "my own words");
    const { plans, skipped } = planUpdateAllUnedited(d, "grid");
    expect(plans.find((p) => p.blockId === tableOf(d).id)).toBeUndefined();
    expect(skipped.find((s) => s.blockId === tableOf(d).id)?.reason).toBe("edited");
    setDoc(d);
    expect(proposeUpdateAllUnedited("grid")).toMatchObject({ ok: false, reason: "nothing-to-update" });
  });
});

describe("no row is refreshed automatically", () => {
  const props = (block: ReturnType<typeof tableOf>) => ({
    block,
    blockId: block.id,
    table: block.content as never,
    readOnly: false,
    editing: null,
    selected: null,
    onSelect: () => undefined,
    onStartEdit: () => undefined,
    onEditChange: () => undefined,
    onCommit: () => undefined,
    onCancel: () => undefined,
    onOperation: () => undefined,
    onExit: () => undefined,
  });

  it("computing statuses, planning and rendering leave the document, Proposals and storage alone", () => {
    const d = docWithEditedRow();
    setDoc(d);
    const snapshot = JSON.stringify(d);
    derivedTableInfo(tableOf(d), d);
    planUpdate([tableOf(d).id], d);
    planUpdateAllUnedited(d, "grid");
    const html = renderToStaticMarkup(createElement(DerivedTableEditor, props(tableOf(d))));
    expect(html).toContain("Update row");
    expect(doc()).toBe(d);
    expect(JSON.stringify(doc())).toBe(snapshot);
    expect(useProposalStore.getState().order).toEqual([]);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(saveDocument).not.toHaveBeenCalled();
  });
});

describe("mapping broken", () => {
  const breakers: Array<[string, (d: OmniDocument) => OmniDocument]> = [
    ["wrong shape", (d) => mapBlock(d, tableOf(d).id, (b) => ({ ...b, origin: { ...b.origin!, shape: { columns: 5 } } }))],
    ["row keys do not line up", (d) => mapBlock(d, tableOf(d).id, (b) => ({ ...b, content: { ...(b.content as object), rowKeys: ["only-one"] } }) as typeof b)],
    ["extra column", (d) => mapBlock(d, tableOf(d).id, (b) => ({ ...b, content: { columns: ["A", "B", "C"], rows: [["1", "2", "3"]], rowKeys: ["r1"] } }) as typeof b)],
  ];

  it.each(breakers)("%s: no row status, no row action, and no plan or push for a row", (_n, breakIt) => {
    const d = breakIt(changeSourceItem(makeDerivedDoc(2, 3), "G1", 0, termEntry(0, " revised")));
    setDoc(d);
    const t = tableOf(d);
    const info = derivedTableInfo(t, d)!;
    expect(info.mappingBroken).toBe(true);
    expect(info.rows.every((r) => r.key === null && r.status === null)).toBe(true);

    const html = renderToStaticMarkup(createElement(DerivedTableEditor, props(t)));
    expect(html).toContain("Mapping broken");
    expect(html).not.toContain("Update row");

    const row = planUpdate([t.id], d, { rowKey: "r1" })[0];
    expect(row).toMatchObject({ ok: false, reason: "mapping-broken" });
    expect(planUpdateAllUnedited(d, "grid").skipped.find((s) => s.blockId === t.id)?.reason).toBe("mapping-broken");
    expect(pushPlan(t.id, d, { rowKey: "r1" })).toMatchObject({ ok: false, reason: "mapping-broken" });
    expect(proposeUpdateAllUnedited("grid")).toMatchObject({ ok: false, reason: "nothing-to-update" });
  });

  function props(block: ReturnType<typeof tableOf>) {
    return {
      block,
      blockId: block.id,
      table: block.content as never,
      readOnly: false,
      editing: null,
      selected: null,
      onSelect: () => undefined,
      onStartEdit: () => undefined,
      onEditChange: () => undefined,
      onCommit: () => undefined,
      onCancel: () => undefined,
      onOperation: () => undefined,
      onExit: () => undefined,
    };
  }
});
