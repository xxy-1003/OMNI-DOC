/**
 * T6.14: "Update all unedited" control (design 8.3; NR4.4, NR4.5, NR4.15, NR4.16).
 * **Validates: Requirements NR4.4, NR4.5, NR4.15, NR4.16**
 * No server, no Gemini.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import { SKIP_REASON_LABELS, summarizeUpdateAll } from "../components/shared/updateAllModel";
import { UpdateAllUneditedView } from "../components/shared/UpdateAllUneditedButton";
import type { ContentBlock } from "../core/document/types";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import { updateAllUneditedWithAI } from "../store/aiUpdateActions";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { proposeUpdateAllUnedited } from "../store/updateActions";

const CALVIN = "Calvin cycle builds sugar from carbon dioxide";
const CALVIN_2 = "Calvin cycle builds glucose from carbon dioxide";
const LIGHT = "Light reactions capture energy from sunlight";

const added = (r: { changeSet: { operations: Array<{ op: string; block?: ContentBlock }> } }) =>
  r.changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block] : []));

function docWith(edit: (b: ContentBlock) => ContentBlock = (b) => b): OmniDocument {
  const src = {
    id: "doc-1",
    title: "Plants",
    schemaVersion: 1,
    createdAt: "x",
    updatedAt: "x",
    relationships: [],
    views: {},
    blocks: [
      { id: "h1", type: "heading", level: 1, content: "Photosynthesis" },
      { id: "L1", type: "list", content: [LIGHT, CALVIN] },
      { id: "h3", type: "heading", level: 2, content: "Glossary" },
      { id: "G1", type: "list", content: ["Stomata: pores for gas exchange", "Xylem: carries water upward"] },
    ],
  } as unknown as OmniDocument;
  const derived = [...added(extractMindMap(src)), ...added(extractGrid(src))].map(edit);
  // Source change so the Calvin node needs an update.
  const blocks = [...src.blocks, ...derived].map((b) => (b.id === "L1" ? ({ ...b, content: [LIGHT, CALVIN_2] } as ContentBlock) : b));
  return { ...src, blocks };
}

const calvinNode = (d: OmniDocument) => d.blocks.find((b) => b.type === "concept" && b.origin?.refs.some((r) => r.text === CALVIN))!;
const lightNode = (d: OmniDocument) => d.blocks.find((b) => b.type === "concept" && b.origin?.refs.some((r) => r.text === LIGHT))!;

function set(d: OmniDocument) {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
}

beforeEach(() => {
  set(docWith());
  useProposalStore.getState().clear();
  saveDocument.mockClear();
});

const render = (doc: OmniDocument, view: "mindmap" | "grid" | "text" = "mindmap") =>
  renderToStaticMarkup(
    createElement(UpdateAllUneditedView, { summary: summarizeUpdateAll(doc, view), onUpdateRule: () => {}, onUpdateAi: () => {} }),
  );

describe("UpdateAllUneditedView", () => {
  it("shows the control, enabled when a block can be updated, and starts nothing by rendering", () => {
    const doc = docWith();
    const html = render(doc);
    expect(html).toContain("Update all unedited (1)");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Update all unedited/);
    expect(html).not.toContain("Update AI-built blocks");
    expect(useProposalStore.getState().order).toEqual([]);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("is disabled when nothing is eligible", () => {
    const calm = docWith();
    const reset = { ...calm, blocks: calm.blocks.map((b) => (b.id === "L1" ? { ...b, content: [LIGHT, CALVIN] } : b)) } as OmniDocument;
    expect(render(reset)).toMatch(/<button[^>]*disabled[^>]*>Update all unedited/);
  });

  it("lists skipped blocks with a reason", () => {
    const edited = docWith((b) => (b.id === lightNode(docWith()).id ? ({ ...b, content: "My own words" } as ContentBlock) : b));
    const html = render(edited);
    expect(html).toContain("My own words");
    expect(html).toContain(SKIP_REASON_LABELS.edited);
    expect(html).toContain('data-reason="edited"');
  });

  it("offers the AI button only when AI-built blocks are eligible", () => {
    const base = docWith();
    const target = calvinNode(base);
    const ai = docWith((b) => (b.id === target.id ? ({ ...b, origin: { ...b.origin!, method: "ai" } } as ContentBlock) : b));
    expect(render(ai)).toContain("Update AI-built blocks with AI (1)");
  });
});

describe("summarizeUpdateAll", () => {
  it("covers every skip reason of the spec with a label", () => {
    for (const r of ["edited", "baseline-unknown", "ai-new", "detached", "unresolved", "pending-draft", "low-confidence"] as const) {
      expect(SKIP_REASON_LABELS[r]).toBeTruthy();
    }
  });

  it("separates skipped reasons by cause", () => {
    const base = docWith();
    const calvinId = calvinNode(base).id;
    const lightId = lightNode(base).id;
    const doc = docWith((b) => {
      if (b.id === lightId) return { ...b, origin: { ...b.origin!, detached: true } } as ContentBlock;
      if (b.id === calvinId) return { ...b, origin: { ...b.origin!, generatedHash: undefined } } as ContentBlock;
      return b;
    });
    const s = summarizeUpdateAll(doc, "mindmap");
    expect(s.ruleBlockIds).toEqual([]);
    expect(Object.fromEntries(s.skipped.map((x) => [x.blockId, x.reason]))).toMatchObject({
      [lightId]: "detached",
      [calvinId]: "baseline-unknown",
    });
  });

  it("reports a pending draft and leaves the block out", () => {
    const doc = docWith();
    const id = calvinNode(doc).id;
    const s = summarizeUpdateAll(doc, "mindmap", { hasPendingDraft: (b) => b === id });
    expect(s.ruleBlockIds).not.toContain(id);
    expect(s.skipped.find((x) => x.blockId === id)?.reason).toBe("pending-draft");
  });

  it("considers only blocks visible in the view", () => {
    const doc = docWith();
    const s = summarizeUpdateAll(doc, "grid");
    const mindmapIds = doc.blocks.filter((b) => b.type === "concept").map((b) => b.id);
    for (const id of mindmapIds) {
      expect(s.ruleBlockIds).not.toContain(id);
      expect(s.skipped.some((x) => x.blockId === id)).toBe(false);
    }
  });
});

describe("click actions", () => {
  it("the rule Proposal holds only the eligible blocks and the document is untouched", () => {
    const base = docWith();
    const lightId = lightNode(base).id;
    const doc = docWith((b) => (b.id === lightId ? ({ ...b, content: "My own words" } as ContentBlock) : b));
    set(doc);
    const r = proposeUpdateAllUnedited("mindmap");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ids = r.proposal.update!.blocks.map((b) => b.blockId);
    expect(ids).toEqual(summarizeUpdateAll(doc, "mindmap").ruleBlockIds);
    expect(ids).not.toContain(lightId);
    expect(r.proposal.update!.requiresConfirmation).toBe(false);
    expect(useDocumentStore.getState().document).toBe(doc);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("the AI action sends only eligible AI blocks, and only when called", async () => {
    const base = docWith();
    const target = calvinNode(base);
    const doc = docWith((b) => (b.id === target.id ? ({ ...b, origin: { ...b.origin!, method: "ai" } } as ContentBlock) : b));
    set(doc);
    const requestUpdate = vi.fn(async () => ({ sent: true as const, skipped: [] }));
    expect(requestUpdate).not.toHaveBeenCalled();
    await updateAllUneditedWithAI("mindmap", { chat: { getState: () => ({ requestUpdate }) }, documentStore: useDocumentStore });
    expect(requestUpdate).toHaveBeenCalledWith([target.id]);
    requestUpdate.mockClear();
    await updateAllUneditedWithAI(
      "mindmap",
      { chat: { getState: () => ({ requestUpdate }) }, documentStore: useDocumentStore },
      { hasPendingDraft: (id) => id === target.id },
    );
    expect(requestUpdate).toHaveBeenCalledWith([]);
  });
});
