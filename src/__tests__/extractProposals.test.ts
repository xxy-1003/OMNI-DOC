/**
 * T5.5: Extract controls create 'extractor' Proposals (design 12, 6.2, 6.4, 7; NR10.5, NR5.1, NR5.5, NR2.7).
 * Rule extractors only, no AI. Nothing reaches the document except through applyProposal.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", () => ({
  saveDocument,
  getDocument: async () => {
    throw new Error("not mocked");
  },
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

import { ExtractProposalPanel } from "../components/shared/ExtractProposalPanel";
import { createChatStore } from "../store/chatStore";
import { AI_UNAVAILABLE_MESSAGE, improveWithAI, regenerateExtraction, runExtraction, useExtractPanelStore } from "../store/extractActions";
import { useDocumentStore } from "../store/documentStore";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore } from "../store/proposalStore";
import { extractMindMap } from "../core/views/extract/mindmap";

// zustand's server snapshot ignores state preset with setState(); use the live snapshot instead.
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

const makeDoc = (blocks: OmniDocument["blocks"]): OmniDocument => ({
  id: "doc-1",
  title: "Security basics",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks,
  relationships: [],
  views: {},
});

const richDoc = () =>
  makeDoc([
    { id: "h1", type: "heading", content: "Network security", level: 1 },
    { id: "p1", type: "paragraph", content: "Firewalls filter traffic between networks." },
    { id: "h2", type: "heading", content: "Access control", level: 2 },
    { id: "l1", type: "list", content: ["Passwords", "Tokens", "Biometrics"] },
  ]);

const seed = (d: OmniDocument) => {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  useExtractPanelStore.setState({ empty: {} });
  saveDocument.mockClear();
};
const doc = () => useDocumentStore.getState().document;
const proposals = () => Object.values(useProposalStore.getState().proposals);
const plain = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const panel = (view: "grid" | "mindmap" | "flowchart", aiAvailable?: boolean) =>
  renderToStaticMarkup(createElement(ExtractProposalPanel, { view, ...(aiAvailable === undefined ? {} : { aiAvailable }) }));

beforeEach(() => seed(richDoc()));

describe("Extract creates an extractor Proposal", () => {
  it("creates exactly one Proposal with a freshness snapshot and does not touch the document or save", () => {
    const before = doc();
    const out = runExtraction("mindmap");
    expect(out.kind).toBe("proposal");
    const all = proposals();
    expect(all).toHaveLength(1);
    const p = all[0];
    expect(p).toMatchObject({ source: "extractor", intent: "extract", targetView: "mindmap", status: "pending", kind: "changes" });
    expect(p.baseDocument).toBe(before);
    expect(p.freshness.documentId).toBe("doc-1");
    expect(p.freshness.items.length).toBeGreaterThan(0);
    expect(p.changeSet.operations.length).toBeGreaterThan(0);
    expect(doc()).toBe(before);
    expect(saveDocument).not.toHaveBeenCalled();
    expect(useDocumentStore.getState().undoLog).toEqual([]);
  });

  it("shows the Proposal in the view panel, and nothing before Extract is pressed", () => {
    expect(panel("mindmap")).toBe("");
    runExtraction("mindmap");
    const out = panel("mindmap");
    expect(out).toContain("Proposed changes");
    expect(out).toContain("Nothing has been changed yet");
    expect(out).toContain("Improve with AI");
    // Another view's panel does not show it.
    expect(panel("grid")).toBe("");
  });

  it("a new extraction supersedes the pending one for the same view", () => {
    const first = runExtraction("mindmap");
    const second = runExtraction("mindmap");
    expect(first.kind === "proposal" && second.kind === "proposal").toBe(true);
    const open = proposals().filter((p) => p.status === "pending");
    expect(open).toHaveLength(1);
    expect(second.kind === "proposal" && open[0].id === second.proposal.id).toBe(true);
    expect(proposals().filter((p) => p.status === "discarded")).toHaveLength(1);
  });
});

describe("empty result", () => {
  it("shows the reason and creates no Proposal", () => {
    const before = doc();
    const out = runExtraction("flowchart");
    expect(out.kind).toBe("empty");
    expect(proposals()).toHaveLength(0);
    const reason = out.kind === "empty" ? out.reason : "";
    expect(reason.length).toBeGreaterThan(0);
    expect(plain(panel("flowchart"))).toContain(reason);
    expect(doc()).toBe(before);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("an empty re-run drops the earlier pending proposal of that view", () => {
    // Pending mind map proposal, then the document loses its text so the next run is empty.
    runExtraction("mindmap");
    seed(makeDoc([]));
    expect(runExtraction("mindmap").kind).toBe("empty");
    expect(proposals().filter((p) => p.status === "pending")).toHaveLength(0);
  });
});

describe("freshness and Apply", () => {
  it("goes stale when a cited source is edited and cannot be applied", async () => {
    const out = runExtraction("mindmap");
    if (out.kind !== "proposal") throw new Error("expected a proposal");
    const cited = out.proposal.freshness.items.find((i) => i.kind === "block");
    if (!cited || cited.kind !== "block") throw new Error("expected a cited block");

    useDocumentStore.setState({
      document: { ...doc(), blocks: doc().blocks.map((b) => (b.id === cited.blockId ? { ...b, content: "Edited elsewhere." } : b)) },
    });
    expect(useProposalStore.getState().get(out.proposal.id)?.status).toBe("stale");

    const afterEdit = doc();
    const result = await applyProposal(out.proposal.id);
    expect(result).toMatchObject({ ok: false, reason: "stale" });
    expect(doc()).toBe(afterEdit);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("Regenerate re-runs against the current document and supersedes the stale proposal", () => {
    const out = runExtraction("mindmap");
    if (out.kind !== "proposal") throw new Error("expected a proposal");
    const cited = out.proposal.freshness.items.find((i) => i.kind === "block");
    if (!cited || cited.kind !== "block") throw new Error("expected a cited block");
    useDocumentStore.setState({
      document: { ...doc(), blocks: doc().blocks.map((b) => (b.id === cited.blockId ? { ...b, content: "Edited elsewhere." } : b)) },
    });
    expect(panel("mindmap")).toContain("Regenerate");

    const again = regenerateExtraction(out.proposal.id);
    expect(again?.kind).toBe("proposal");
    expect(useProposalStore.getState().get(out.proposal.id)?.status).toBe("discarded");
    const open = proposals().filter((p) => p.status === "pending");
    expect(open).toHaveLength(1);
    expect(open[0].baseDocument).toBe(doc());
  });

  it("Apply adds blocks, leaves sources unchanged, and undo restores; applying again adds nothing", async () => {
    const before = doc();
    const out = runExtraction("mindmap");
    if (out.kind !== "proposal") throw new Error("expected a proposal");
    const result = await applyProposal(out.proposal.id);
    expect(result.ok).toBe(true);
    const after = doc();
    expect(after.blocks.length).toBeGreaterThan(before.blocks.length);
    for (const b of before.blocks) expect(after.blocks.find((x) => x.id === b.id)).toEqual(b);
    expect(saveDocument).toHaveBeenCalled();

    // Re-running with derived blocks present gives additions only, with no duplicates of derived content.
    const rerun = extractMindMap(after);
    const derivedBefore = after.blocks.filter((b) => b.type === "concept").length;
    const rerunOut = runExtraction("mindmap");
    if (rerunOut.kind === "proposal") {
      expect(rerun.changeSet.operations.every((o) => o.op === "addBlock" || o.op === "addRelationship")).toBe(true);
      await applyProposal(rerunOut.proposal.id);
      await applyProposal(rerunOut.proposal.id); // second apply is refused: not pending
    }
    const labels = doc().blocks.filter((b) => b.type === "concept").map((b) => b.content);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.length).toBeGreaterThanOrEqual(derivedBefore);

    // Undo the first change; the sources are intact.
    const undoLog = useDocumentStore.getState().undoLog;
    const first = undoLog[0];
    for (const rec of [...undoLog].reverse()) await useDocumentStore.getState().undoAssistantChange(rec.id);
    expect(first).toBeDefined();
    expect(doc().blocks).toEqual(before.blocks);
  });
});

describe("Improve with AI", () => {
  const response = (): AssistantResponse =>
    ({ reply: "Nothing to add.", changeSet: { operations: [] }, documentId: "doc-1" }) as unknown as AssistantResponse;

  const makeChat = (sendChat: (req: ChatRequest) => Promise<AssistantResponse>) =>
    createChatStore({
      sendChat: (req) => sendChat(req),
      documentStore: useDocumentStore,
      now: () => 0,
      timeoutMs: 1000,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      getSelection: () => [],
    });

  it("only sends a chat message for that view and creates no Proposal itself", async () => {
    const sendChat = vi.fn(async () => response());
    const chat = makeChat(sendChat);
    const sent = await improveWithAI("mindmap", {}, { chat });
    expect(sent).toBe(true);
    expect(sendChat).toHaveBeenCalledTimes(1);
    const req = (sendChat.mock.calls[0] as unknown as [ChatRequest])[0];
    expect(req.message).toBe("Extract a mind map from this document");
    expect(req.view).toBe("mindmap");
    expect(proposals()).toHaveLength(0);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("does not send when AI is unavailable, and the panel button is disabled with a friendly note", async () => {
    const sendChat = vi.fn(async () => response());
    expect(await improveWithAI("grid", { aiAvailable: false }, { chat: makeChat(sendChat) })).toBe(false);
    expect(sendChat).not.toHaveBeenCalled();

    runExtraction("mindmap");
    const out = panel("mindmap", false);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Improve with AI<\/button>/);
    expect(plain(out)).toContain("AI is not available right now");
    expect(AI_UNAVAILABLE_MESSAGE.toLowerCase()).not.toMatch(/quota|model|token|limit/);
  });
});
