/**
 * Cycle D: an update Proposal (source "update") has its own before and after confirmation. The
 * generic "Proposed changes" dock must not show it a second time. Older AI proposals still show there.
 * **Validates: Requirements NR5.3**
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (d: unknown) => d,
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

import { LegacyProposalDock } from "../components/chat/LegacyProposalDock";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";

const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const original = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => original(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = original;
});

const doc: OmniDocument = {
  id: "d1",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [{ id: "p1", type: "paragraph", content: "x" }],
  relationships: [],
  views: {},
};

beforeEach(() => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
});

const add = (source: "update" | "legacy-edit") =>
  useProposalStore.getState().add({
    kind: "changes",
    source,
    documentId: doc.id,
    baseDocument: doc,
    reply: "r",
    changeSet: { operations: [{ op: "updateBlock", id: "p1", expected: doc.blocks[0], changes: { content: "y" } }] },
  });

describe("LegacyProposalDock", () => {
  it("does not show a pending update Proposal (it has its own confirmation)", () => {
    add("update");
    expect(renderToStaticMarkup(createElement(LegacyProposalDock))).toBe("");
  });

  it("still shows a pending older AI edit Proposal", () => {
    add("legacy-edit");
    expect(renderToStaticMarkup(createElement(LegacyProposalDock))).toContain("legacy-proposals");
  });
});
