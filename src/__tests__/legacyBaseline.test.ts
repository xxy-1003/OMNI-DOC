/**
 * Legacy documents: a saved rule-derived block without `generatedHash` (baseline unknown) must load,
 * stay "baseline unknown", be updatable only by a single-block update with a second confirmation,
 * undo to exactly what it was, and keep saving and reloading. New blocks stay strictly validated.
 * Uses the real server storage code in a temp dir (never server/data). No network.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChangeSetSchema } from "@shared/assistant";
import { OmniDocumentSchema, StrictOmniDocumentSchema, type OmniDocument } from "@shared/document";
import { createDocumentStorage, type DocumentStorage } from "../../server/src/storage/documentStorage";

let storage: DocumentStorage;
let tmp: string;

vi.mock("../services/api", () => ({
  getDocument: (id: string) => storage.read(id),
  saveDocument: (doc: OmniDocument) => storage.overwrite(doc.id, doc),
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { applyProposal } from "../store/proposalActions";
import { proposeBlockUpdate, proposeUpdateAllUnedited } from "../store/updateActions";
import { hasUnknownBaseline, isContentEdited, linkStatus } from "../core/views/linkStatus";

const T0 = "2026-01-01T00:00:00.000Z";
const ID = "11111111-1111-4111-8111-111111111111";
const ITEM_OLD = "Calvin cycle builds sugar from carbon dioxide";
const ITEM_NEW = "Calvin cycle builds glucose from carbon dioxide";

const legacyOrigin = (text: string) => ({
  method: "rule",
  refs: [{ kind: "item", blockId: "L1", text, aligned: text, occurrence: 0 }],
});

/** A document as an older version saved it: the rule block has no generatedHash. */
const legacyJson = (item: string) => ({
  id: ID,
  title: "Legacy",
  schemaVersion: 1,
  createdAt: T0,
  updatedAt: T0,
  blocks: [
    { id: "L1", type: "list", content: ["Light reactions capture energy", item] },
    { id: "c1", type: "concept", content: ITEM_OLD, origin: legacyOrigin(ITEM_OLD) },
    { id: "c2", type: "concept", content: "Other", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [],
  views: {},
});

const block = (id: string) => useDocumentStore.getState().document.blocks.find((b) => b.id === id)!;
const proposals = () => useProposalStore.getState();

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "omni-legacy-"));
  storage = createDocumentStorage({ documentsDir: path.join(tmp, "documents"), historyDir: path.join(tmp, "history") });
  await storage.ensure();
});
afterAll(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  proposals().clear();
  await fsp.writeFile(path.join(tmp, "documents", `${ID}.json`), JSON.stringify(legacyJson(ITEM_NEW)), "utf8");
  useDocumentStore.setState({ undoLog: [], isLoading: false });
});

describe("a legacy document with a hash-less rule block", () => {
  it("loads through the real load path and stays baseline-unknown", async () => {
    await useDocumentStore.getState().openDocument(ID);
    const doc = useDocumentStore.getState().document;
    expect(doc.id).toBe(ID);
    const c1 = block("c1");
    expect(c1.origin?.generatedHash).toBeUndefined();
    expect(hasUnknownBaseline(c1)).toBe(true);
    expect(isContentEdited(c1)).toBe(false);
    expect(linkStatus(c1, doc)).toBe("source-changed");
  });

  it("single-block update needs confirmation, undo restores the block exactly, then it saves and reloads", async () => {
    await useDocumentStore.getState().openDocument(ID);
    const original = structuredClone(block("c1"));

    const result = proposeBlockUpdate(["c1"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.update?.requiresConfirmation).toBe(true);

    const unconfirmed = await applyProposal(result.proposal.id, { confirmed: false });
    expect(unconfirmed.ok).toBe(false);
    expect(block("c1")).toEqual(original);

    const applied = await applyProposal(result.proposal.id, { confirmed: true });
    expect(applied.ok).toBe(true);
    if (!applied.ok || !applied.record) return;
    expect(String(block("c1").content)).toContain("glucose");
    expect(block("c1").origin?.generatedHash).toBeTruthy();

    const undone = await useDocumentStore.getState().undoAssistantChange(applied.record.id);
    expect(undone.ok).toBe(true);
    expect(block("c1")).toEqual(original);
    expect(OmniDocumentSchema.safeParse(useDocumentStore.getState().document).success).toBe(true);

    await useDocumentStore.getState().updateContentBlock("c2", { content: "Other (edited)" });
    await useDocumentStore.getState().updateContentBlock("c1", { content: "Edited by hand" });

    const stored = await storage.read(ID);
    expect(stored.blocks.find((b) => b.id === "c1")?.content).toBe("Edited by hand");
    await useDocumentStore.getState().openDocument(ID);
    expect(block("c2").content).toBe("Other (edited)");
    expect(block("c1").origin?.generatedHash).toBeUndefined();
  });

  it("bulk update skips the baseline-unknown block", async () => {
    await useDocumentStore.getState().openDocument(ID);
    const result = proposeUpdateAllUnedited("mindmap");
    expect(result.skipped).toContainEqual({ blockId: "c1", reason: "baseline-unknown" });
    expect(result.ok).toBe(false);
  });
});

describe("new blocks stay strict", () => {
  const rule = legacyOrigin(ITEM_OLD);
  const newBlock = { id: "n", type: "concept", content: "x", origin: rule };

  it("the stored-document schema accepts a hash-less rule origin, the strict one does not", () => {
    const doc = legacyJson(ITEM_NEW);
    expect(OmniDocumentSchema.safeParse(doc).success).toBe(true);
    expect(StrictOmniDocumentSchema.safeParse(doc).success).toBe(false);
  });

  it("other origin validation still applies to stored documents", () => {
    const bad = legacyJson(ITEM_NEW);
    bad.blocks[1].origin = { method: "rule", refs: [] } as never;
    expect(OmniDocumentSchema.safeParse(bad).success).toBe(false);
  });

  it("Change_Set addBlock, changes and snapshots without generatedHash are rejected", () => {
    const parse = (op: unknown) => ChangeSetSchema.safeParse({ operations: [op] }).success;
    expect(parse({ op: "addBlock", block: newBlock })).toBe(false);
    expect(parse({ op: "updateBlock", id: "c1", expected: { type: "concept", content: "x" }, changes: { origin: rule } })).toBe(false);
    expect(parse({ op: "deleteBlock", id: "c1", expected: { type: "concept", content: "x", origin: rule } })).toBe(false);
    // the one allowed place: describing an existing block in updateBlock.expected
    expect(parse({ op: "updateBlock", id: "c1", expected: { type: "concept", content: "x", origin: rule }, changes: {} })).toBe(true);
  });
});
