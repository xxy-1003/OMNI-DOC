/**
 * T3.23: no apply path bypasses stale protection.
 * Design 6.4. Requirements NR5.14, NR5.15, NR14.14.
 *
 * 1. Every function on the document store is classified. A new function that is not listed fails.
 * 2. Every apply entry point refuses a stale snapshot with `stale-proposal` and changes nothing.
 * 3. The new-document Proposal applies only if the new id does not already exist.
 * 4. A static scan: nothing outside the listed store actions writes or saves a document.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockGetDocument = vi.fn<(id: string) => Promise<OmniDocument>>();
const mockCreate = vi.fn<(title?: string) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGetDocument(id),
  getAllDocuments: async () => [],
  createDocument: (title?: string) => mockCreate(title),
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore, type ProposalSource } from "../store/proposalStore";
import { applyProposal } from "../store/proposalActions";
import { hashText } from "@shared/assistant/extractHelpers";
import { pushPlan } from "../core/views/push";

// ---------------------------------------------------------------------------
// 1. Classification of every function key of the document store
// ---------------------------------------------------------------------------

type Classification = { kind: "apply entry point" | "not an apply path"; reason: string };

/**
 * Add every new documentStore function here. The test below fails until you do.
 * An "apply entry point" is any action through which AI output (a Change_Set or a Proposal) can
 * change a document. It must be covered by the stale tests in section 2 or 3.
 */
const CLASSIFICATION: Record<string, Classification> = {
  applyAssistantChangeSet: {
    kind: "apply entry point",
    reason: "the only action that applies a Change_Set (chat, extractor, update, legacy edit); checks freshness first",
  },
  createDocument: {
    kind: "apply entry point",
    reason: "applyNewDocument creates the document for a new-document Proposal; refuses an id that already exists",
  },
  undoAssistantChange: {
    kind: "not an apply path",
    reason: "reverts a recorded applied change with per-item conflict detection; applies no AI output",
  },
  generateAIDocument: {
    kind: "not an apply path",
    reason: "only adds a Proposal to the proposal store; the document is not changed",
  },
  editAIDocument: {
    kind: "not an apply path",
    reason: "only adds a legacy-edit Proposal to the proposal store; the document is not changed",
  },
  loadDocuments: { kind: "not an apply path", reason: "reads the document list from the server" },
  openDocument: { kind: "not an apply path", reason: "loads a stored document; no AI output involved" },
  deleteDocument: { kind: "not an apply path", reason: "user deletes a stored document; no AI output involved" },
  restoreDocumentVersion: { kind: "not an apply path", reason: "user restores a saved version; no AI output involved" },
  saveCurrentDocument: { kind: "not an apply path", reason: "saves the open document as it is" },
  addContentBlock: { kind: "not an apply path", reason: "direct user edit from the editor" },
  updateContentBlock: { kind: "not an apply path", reason: "direct user edit from the editor" },
  keepMine: { kind: "not an apply path", reason: "direct user action, changes only one block's origin bookkeeping" },
  detach: { kind: "not an apply path", reason: "direct user action, changes only one block's origin bookkeeping" },
  chooseSource: { kind: "not an apply path", reason: "direct user action, changes only one block's origin bookkeeping" },
  deleteContentBlock: { kind: "not an apply path", reason: "direct user edit from the editor" },
  insertContentBlock: { kind: "not an apply path", reason: "direct user edit from the editor" },
  moveContentBlock: { kind: "not an apply path", reason: "direct user edit from the editor" },
  updateTitle: { kind: "not an apply path", reason: "direct user edit from the editor" },
  pushToSource: {
    kind: "apply entry point",
    reason: "confirmed push from a derived node; applies through applyAssistantChangeSet (modifies-source, mandatory shown plan)",
  },
  addRelationship: { kind: "not an apply path", reason: "direct user edit from a view" },
  updateRelationship: { kind: "not an apply path", reason: "direct user edit from a view" },
  deleteRelationship: { kind: "not an apply path", reason: "direct user edit from a view" },
  setNodePosition: { kind: "not an apply path", reason: "user drags a node; layout only" },
  setViewNodePositions: { kind: "not an apply path", reason: "user layout change; layout only" },
};

const functionKeys = () =>
  Object.entries(useDocumentStore.getState())
    .filter(([, v]) => typeof v === "function")
    .map(([k]) => k)
    .sort();

describe("document store function keys are all classified", () => {
  it("the classified list matches the store's functions exactly", () => {
    expect(Object.keys(CLASSIFICATION).sort()).toEqual(functionKeys());
  });

  it("every entry has a one-line reason", () => {
    for (const [key, c] of Object.entries(CLASSIFICATION)) {
      expect(c.reason.trim().length, key).toBeGreaterThan(0);
      expect(c.reason, key).not.toContain("\n");
    }
  });

  it("the apply entry points are exactly the ones this test exercises", () => {
    const entry = Object.entries(CLASSIFICATION)
      .filter(([, c]) => c.kind === "apply entry point")
      .map(([k]) => k)
      .sort();
    expect(entry).toEqual(["applyAssistantChangeSet", "createDocument", "pushToSource"]);
  });
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeDoc(id = "doc-1"): OmniDocument {
  return {
    id,
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "paragraph", content: "Hello" },
      { id: "b2", type: "paragraph", content: "World" },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as OmniDocument;
}

const editB1: ChangeSet = {
  operations: [
    { op: "updateBlock", id: "b1", expected: { type: "paragraph", content: "Hello" }, changes: { content: "Changed by AI" } },
  ],
} as ChangeSet;

const addPara: ChangeSet = {
  operations: [{ op: "addBlock", block: { id: "n1", type: "paragraph", content: "Generated." } }],
} as ChangeSet;

function seed(doc: OmniDocument, documents: OmniDocument[] = [doc]) {
  useDocumentStore.setState({ document: doc, documents, isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  mockSave.mockReset();
  mockGetDocument.mockReset();
  mockCreate.mockReset();
  mockSave.mockImplementation(async (d) => d);
}

/** The document changes after the Proposal was made: b1, which the Proposal targets, is edited. */
function editBehindTheProposal() {
  const doc = useDocumentStore.getState().document;
  const edited = {
    ...doc,
    blocks: doc.blocks.map((b) => (b.id === "b1" ? { ...b, content: "Edited by the user" } : b)),
  } as OmniDocument;
  useDocumentStore.setState({ document: edited, documents: [edited] });
}

beforeEach(() => seed(makeDoc()));

// ---------------------------------------------------------------------------
// 2. Stale snapshot is refused by every apply entry point
// ---------------------------------------------------------------------------

const SOURCES: ProposalSource[] = ["assistant", "legacy-edit", "extractor", "update"];

describe("applyAssistantChangeSet refuses a stale snapshot", () => {
  it.each(SOURCES)("%s Proposal: stale-proposal, document, saved file and undo log unchanged", async (source) => {
    const base = useDocumentStore.getState().document;
    const proposal = useProposalStore.getState().add({
      kind: "changes", source, documentId: base.id, baseDocument: base, reply: "r", changeSet: editB1,
    });
    // The snapshot is not empty, so there is something that can go stale.
    expect(proposal.freshness.items.length).toBeGreaterThan(0);

    editBehindTheProposal();
    const docBefore = useDocumentStore.getState().document;
    const logBefore = useDocumentStore.getState().undoLog;
    mockSave.mockClear();

    const result = await useDocumentStore.getState().applyAssistantChangeSet(base.id, proposal.changeSet, {
      freshness: proposal.freshness,
      // A second confirmation must not bypass staleness.
      confirmedSourceChange: true,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("stale-proposal");
    expect(useDocumentStore.getState().document).toBe(docBefore);
    expect(useDocumentStore.getState().undoLog).toBe(logBefore);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it.each(SOURCES)("%s Proposal through applyProposal: refused as stale, nothing changed or saved", async (source) => {
    const base = useDocumentStore.getState().document;
    const proposal = useProposalStore.getState().add({
      kind: "changes", source, documentId: base.id, baseDocument: base, reply: "r", changeSet: editB1,
    });
    editBehindTheProposal();
    const docBefore = useDocumentStore.getState().document;
    const logBefore = useDocumentStore.getState().undoLog;
    mockSave.mockClear();

    const outcome = await applyProposal(proposal.id, { confirmed: true });

    expect(outcome).toMatchObject({ ok: false, reason: "stale", error: { kind: "stale-proposal" } });
    expect(useProposalStore.getState().get(proposal.id)?.status).not.toBe("applied");
    expect(useDocumentStore.getState().document).toBe(docBefore);
    expect(useDocumentStore.getState().undoLog).toBe(logBefore);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("a fresh snapshot is applied (the refusals above are caused by staleness)", async () => {
    const base = useDocumentStore.getState().document;
    const proposal = useProposalStore.getState().add({
      kind: "changes", source: "assistant", documentId: base.id, baseDocument: base, reply: "r", changeSet: editB1,
    });
    const result = await useDocumentStore.getState().applyAssistantChangeSet(base.id, proposal.changeSet, {
      freshness: proposal.freshness,
      confirmedSourceChange: true,
    });
    expect(result.ok).toBe(true);
    expect(useDocumentStore.getState().undoLog).toHaveLength(1);
  });
});

describe("pushToSource refuses a stale or missing plan", () => {
  const withDerived = (): OmniDocument => {
    const doc = makeDoc();
    return {
      ...doc,
      blocks: [
        { id: "h1", type: "heading", content: "Getting started", level: 1 },
        {
          id: "c1",
          type: "concept",
          content: "Starting out",
          origin: {
            method: "rule",
            refs: [{ kind: "block", blockId: "h1", text: hashText("Getting started"), aligned: hashText("Getting started") }],
            generatedHash: hashText("Getting started"),
          },
        },
      ],
    } as unknown as OmniDocument;
  };

  it("stale shown: refused, document, saved file and undo log unchanged", async () => {
    seed(withDerived());
    const shown = pushPlan("c1", useDocumentStore.getState().document);
    expect(shown.ok).toBe(true);
    if (!shown.ok) return;
    // The source heading is edited behind the dialog.
    const doc = useDocumentStore.getState().document;
    const edited = { ...doc, blocks: doc.blocks.map((b) => (b.id === "c1" ? { ...b, content: "Beginning" } : b)) } as OmniDocument;
    useDocumentStore.setState({ document: edited, documents: [edited] });
    mockSave.mockClear();

    const result = await useDocumentStore.getState().pushToSource("c1", true, { shown });

    expect(result).toMatchObject({ ok: false, reason: "stale" });
    expect(useDocumentStore.getState().document).toBe(edited);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("missing shown: refused with missing-shown, nothing changed", async () => {
    seed(withDerived());
    const docBefore = useDocumentStore.getState().document;
    const result = await useDocumentStore.getState().pushToSource("c1", true, {} as never);
    expect(result).toMatchObject({ ok: false, reason: "missing-shown" });
    expect(useDocumentStore.getState().document).toBe(docBefore);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("a fresh, confirmed plan is applied (the refusals above are caused by the plan)", async () => {
    seed(withDerived());
    const shown = pushPlan("c1", useDocumentStore.getState().document);
    if (!shown.ok) throw new Error("plan");
    const result = await useDocumentStore.getState().pushToSource("c1", true, { shown });
    expect(result).toEqual({ ok: true });
    expect(useDocumentStore.getState().undoLog).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 3. The legacy generate new-document Proposal
// ---------------------------------------------------------------------------

function newDocumentProposal() {
  const base = useDocumentStore.getState().document;
  return useProposalStore.getState().add({
    kind: "new-document", source: "legacy-generate", documentId: base.id, baseDocument: base,
    reply: "r", changeSet: addPara, newDocumentTitle: "Generated",
  });
}

describe("new-document Proposal applies only if the id does not exist", () => {
  it("has no snapshot items: there is no existing document to go stale", () => {
    expect(newDocumentProposal().freshness.items).toEqual([]);
  });

  it("applies when the server creates a document with a new id", async () => {
    const proposal = newDocumentProposal();
    mockCreate.mockResolvedValue(makeDoc("doc-new"));

    const outcome = await applyProposal(proposal.id);

    expect(outcome).toMatchObject({ ok: true, createdDocumentId: "doc-new" });
    expect(useDocumentStore.getState().document.id).toBe("doc-new");
    expect(useDocumentStore.getState().document.blocks.map((b) => b.id)).toContain("n1");
  });

  it.each([
    ["the open document", [makeDoc("doc-1")]],
    ["another stored document", [makeDoc("doc-1"), makeDoc("doc-9")]],
  ])("is refused when the id is that of %s: document unchanged, nothing saved", async (_name, documents) => {
    seed(makeDoc("doc-1"), documents);
    const proposal = newDocumentProposal();
    const existingId = documents[documents.length - 1].id;
    mockCreate.mockResolvedValue({ ...makeDoc(existingId), title: "Server copy" });
    const docBefore = useDocumentStore.getState().document;
    const listBefore = useDocumentStore.getState().documents;
    const logBefore = useDocumentStore.getState().undoLog;

    const outcome = await applyProposal(proposal.id);

    expect(outcome.ok).toBe(false);
    expect(useDocumentStore.getState().document).toBe(docBefore);
    expect(useDocumentStore.getState().documents).toBe(listBefore);
    expect(useDocumentStore.getState().undoLog).toBe(logBefore);
    expect(mockSave).not.toHaveBeenCalled();
    expect(useProposalStore.getState().get(proposal.id)?.status).not.toBe("applied");
  });
});

// ---------------------------------------------------------------------------
// 4. Static scan
// ---------------------------------------------------------------------------

const SRC = join(__dirname, "..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

/** Code without comments, so a comment that names an action does not count as a use. */
function codeOf(file: string): string {
  return readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const scanned = ["store", "components", "services"]
  .flatMap((d) => walk(join(SRC, d)))
  .map((file) => ({ rel: relative(SRC, file).split(sep).join("/"), code: codeOf(file) }));

const filesMatching = (re: RegExp) => scanned.filter((f) => re.test(f.code)).map((f) => f.rel).sort();

describe("no AI Proposal path writes or saves outside the listed store actions", () => {
  it("scans the three folders", () => {
    expect(scanned.length).toBeGreaterThan(10);
    expect(scanned.some((f) => f.rel === "store/documentStore.ts")).toBe(true);
  });

  it("only documentStore imports the save, create, delete and restore API calls", () => {
    const importsApiWrite =
      /import\s*(?:type\s*)?\{[^}]*\b(saveDocument|createDocument|deleteDocument|restoreDocumentVersion)\b[^}]*\}\s*from\s*["'][^"']*services\/api["']/;
    expect(filesMatching(importsApiWrite)).toEqual(["store/documentStore.ts"]);
  });

  it("only documentStore applies or undoes a Change_Set on a document", () => {
    const usesCore = /\b(applyChangeSet|undoChangeSet)\b/;
    expect(filesMatching(usesCore)).toEqual(["store/documentStore.ts"]);
  });

  it("applyAssistantChangeSet is called only by proposalActions and by the store's own pushToSource", () => {
    const calls = /\.applyAssistantChangeSet\s*\(/;
    expect(filesMatching(calls)).toEqual(["store/documentStore.ts", "store/proposalActions.ts"]);
    const store = scanned.find((f) => f.rel === "store/documentStore.ts")!;
    expect(store.code.match(/\.applyAssistantChangeSet\s*\(/g)).toHaveLength(1);
  });

  it("the store's createDocument is called only by proposalActions (Proposal) and NewDocumentForm (user)", () => {
    const calls = /\.createDocument\s*\(|\bcreateDocument\s*\(/;
    expect(filesMatching(calls)).toEqual([
      "components/shell/NewDocumentForm.tsx",
      "services/api.ts", // the API function's own definition
      "store/proposalActions.ts",
    ]);
  });

  it("the document state is set from outside documentStore only to show an error message", () => {
    const setsDocument = /useDocumentStore\.setState\s*\(/;
    expect(filesMatching(setsDocument)).toEqual(["components/text/draftCommit.ts"]);
    const draft = scanned.find((f) => f.rel === "components/text/draftCommit.ts")!;
    expect(draft.code).toMatch(/useDocumentStore\.setState\(\s*\{\s*error:/);
  });

  it("the Proposal and chat modules never call a direct block or title editing action", () => {
    const direct =
      /\b(addContentBlock|updateContentBlock|deleteContentBlock|insertContentBlock|moveContentBlock|updateTitle|saveCurrentDocument|addRelationship|updateRelationship|deleteRelationship|setNodePosition|setViewNodePositions)\b/;
    const proposalPaths = scanned.filter(
      (f) =>
        f.rel.startsWith("components/chat/") ||
        ["store/proposalActions.ts", "store/proposalStore.ts", "store/proposalFreshness.ts", "store/chatStore.ts"].includes(f.rel),
    );
    expect(proposalPaths.length).toBeGreaterThan(3);
    expect(proposalPaths.filter((f) => direct.test(f.code)).map((f) => f.rel)).toEqual([]);
  });
});
