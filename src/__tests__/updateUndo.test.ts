/**
 * T6.16: an explicit update is one entry in the existing undo log; undo restores exactly what the
 * Change_Set changed; statuses are recomputed afterwards. Design 8.3. No server, no Gemini.
 * **Validates: Requirements NR4.10**
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/api")>()),
  saveDocument,
}));

import { derivedTableInfo } from "../core/views/derivedRows";
import { linkStatus } from "../core/views/linkStatus";
import { useDocumentStore } from "../store/documentStore";
import "../store/proposalFreshness";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { proposeBlockUpdate } from "../store/updateActions";
import { changeSourceItem, listItem, makeDerivedDoc, nodesOf, rowKeysOf, statusesOf, tableOf, termEntry, withoutStamp } from "./helpers/updateFixtures";

const setDoc = (d: OmniDocument) =>
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
const doc = () => useDocumentStore.getState().document;
const log = () => useDocumentStore.getState().undoLog;
const byId = (d: OmniDocument, id: string) => d.blocks.find((b) => b.id === id)!;

beforeEach(() => {
  useProposalStore.getState().clear();
  saveDocument.mockClear();
});

describe("explicit update and the undo log", () => {
  it("a rule block update is one undo entry; undo restores the document and the statuses", async () => {
    const before = changeSourceItem(makeDerivedDoc(2, 3), "L1", 0, listItem(0, " and more"));
    setDoc(before);
    const node = nodesOf(before).find((b) => linkStatus(b, before) === "source-changed")!;
    const statusesBefore = statusesOf(before);

    const r = proposeBlockUpdate([node.id]);
    if (!r.ok) throw new Error("expected a Proposal");
    expect(log()).toEqual([]);
    expect(await applyProposal(r.proposal.id)).toMatchObject({ ok: true });

    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({ status: "applied", documentId: "doc-1" });
    expect(linkStatus(byId(doc(), node.id), doc())).toBe("in-sync");
    // The label may stay the same (it is shortened); the refs move to the new source text.
    expect(byId(doc(), node.id).origin!.refs[0].text).toBe(listItem(0, " and more"));

    expect(await useDocumentStore.getState().undoAssistantChange()).toMatchObject({ ok: true });
    expect(withoutStamp(doc())).toEqual(withoutStamp(before));
    expect(statusesOf(doc())).toEqual(statusesBefore);
    expect(linkStatus(byId(doc(), node.id), doc())).toBe("source-changed");
    expect(log()).toHaveLength(1);
    expect(log()[0].status).toBe("undone");
  });

  it("a table row update is one undo entry that changes only that row; undo restores it exactly", async () => {
    let before = changeSourceItem(makeDerivedDoc(2, 3), "G1", 0, termEntry(0, " revised"));
    before = changeSourceItem(before, "G1", 2, termEntry(2, " revised"));
    setDoc(before);
    const keys = rowKeysOf(before);
    const statusesBefore = statusesOf(before);
    const rowsBefore = (tableOf(before).content as { rows: string[][] }).rows;

    const r = proposeBlockUpdate([tableOf(before).id], { rowKey: keys[0] });
    if (!r.ok) throw new Error("expected a Proposal");
    expect(await applyProposal(r.proposal.id)).toMatchObject({ ok: true });
    expect(log()).toHaveLength(1);

    const rows = (tableOf(doc()).content as { rows: string[][] }).rows;
    expect(rows[0]).not.toEqual(rowsBefore[0]);
    expect(rows[1]).toEqual(rowsBefore[1]);
    expect(rows[2]).toEqual(rowsBefore[2]);
    // Statuses are recomputed: the updated row is in step, the other changed row still is not.
    expect(derivedTableInfo(tableOf(doc()), doc())!.rows.map((x) => x.status)).toEqual(["in-sync", "in-sync", "source-changed"]);
    // Source blocks are untouched by the update.
    expect(byId(doc(), "G1")).toEqual(byId(before, "G1"));

    expect(await useDocumentStore.getState().undoAssistantChange()).toMatchObject({ ok: true });
    expect(withoutStamp(doc())).toEqual(withoutStamp(before));
    expect(statusesOf(doc())).toEqual(statusesBefore);
  });

  it("undo restores only what the update changed: a later, unrelated edit is kept", async () => {
    const before = changeSourceItem(makeDerivedDoc(2, 3), "L1", 0, listItem(0, " and more"));
    setDoc(before);
    const node = nodesOf(before).find((b) => linkStatus(b, before) === "source-changed")!;
    const r = proposeBlockUpdate([node.id]);
    if (!r.ok) throw new Error("expected a Proposal");
    await applyProposal(r.proposal.id);

    const other = nodesOf(doc()).find((b) => b.id !== node.id)!;
    await useDocumentStore.getState().updateContentBlock(other.id, { content: "Other label" });

    expect(await useDocumentStore.getState().undoAssistantChange()).toMatchObject({ ok: true });
    expect(byId(doc(), node.id)).toEqual(byId(before, node.id));
    expect(byId(doc(), other.id).content).toBe("Other label");
  });

  it("a source edit between the update and the undo goes through the existing conflict path", async () => {
    const before = changeSourceItem(makeDerivedDoc(2, 3), "L1", 0, listItem(0, " and more"));
    setDoc(before);
    const node = nodesOf(before).find((b) => linkStatus(b, before) === "source-changed")!;
    const r = proposeBlockUpdate([node.id]);
    if (!r.ok) throw new Error("expected a Proposal");
    await applyProposal(r.proposal.id);
    const updated = byId(doc(), node.id);

    // The user edits the derived block itself after the update.
    await useDocumentStore.getState().updateContentBlock(node.id, { content: "Changed after the update" });
    const result = await useDocumentStore.getState().undoAssistantChange();
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: "conflicts" });
    expect(byId(doc(), node.id).content).toBe("Changed after the update");
    expect(log()[0].status).toBe("applied");
    expect(updated.content).not.toBe("Changed after the update");
  });
});

describe("the undo log does not exclude update output", () => {
  it("the apply path records every applied Change_Set without looking at where it came from", async () => {
    const { readFileSync } = await import("node:fs");
    const store = readFileSync("src/store/documentStore.ts", "utf8");
    const actions = readFileSync("src/store/proposalActions.ts", "utf8");
    // One place appends to the log, and it is not conditional on the proposal source or intent.
    expect(store.match(/undoLog:\s*\[\.\.\.state\.undoLog/g)).toHaveLength(1);
    expect(store).not.toMatch(/["']update["']/);
    expect(actions).not.toMatch(/source\s*[!=]==?\s*["']update["']/);
    expect(actions).toMatch(/applyAssistantChangeSet\(/);
  });
});
