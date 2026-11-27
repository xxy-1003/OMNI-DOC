import { create } from "zustand";

import type {
  NewBlockInput,
  OmniDocument,
  BlockType,
  ContentBlock,
  Relationship,
  NodePosition,
} from "../core/document";

import {
  createEmptyDocument,
  addBlock,
  updateBlock,
  deleteBlock,
  insertBlockAt,
  moveBlock,
  updateDocumentTitle,
  addRelationship,
  updateRelationship,
  deleteRelationship,
  setNodePosition,
  setViewNodePositions,
} from "../core/document";

import {
  createDocument as createDocumentOnServer,
  getAllDocuments,
  getDocument,
  saveDocument as saveDocumentOnServer,
  deleteDocument as deleteDocumentOnServer,
  restoreDocumentVersion as restoreVersionOnServer,
} from "../services/api";

import { ensureAiNotice } from "./aiNoticeStore";
import { useAiStatusStore } from "./aiStatusStore";
import {
  generateAIDocument,
  editAIDocument as editAIDocumentOnServer,
} from "../services/api";

import {
  applyChangeSet,
  classifyChangeSet,
  checkFreshness,
  undoChangeSet,
} from "../core/document";
import type {
  ChangeSetError,
  Conflict,
  FreshnessSnapshot,
  StaleReason,
  UndoRecord,
  UndoResolution,
} from "../core/document";
import type { ChangeSet, ScopeExpansion } from "@shared/assistant/changeSet";
import type { ViewId } from "@shared/assistant";
import { evaluateScope } from "@shared/assistant/scope";
import { findCrossOwnerRelationships } from "@shared/document/relationshipRules";
import type { ScopeViolation } from "@shared/assistant/scope";

import { keepMineOrigin, detachOrigin, chooseSourceOrigin } from "../core/views/originActions";
import type { OriginResult, SourceCandidate } from "../core/views/originActions";
import { pushPlan, PUSH_REJECT_MESSAGES, type PushPlanOk, type PushRejectReason } from "../core/views/push";
import { runBeforeDocumentChange } from "./documentLifecycle";
import { useProposalStore } from "./proposalStore";

// A failed AI call that carries a failure code updates the AI status. No network call.
function noteAiFailure(error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== undefined) useAiStatusStore.getState().noteFailure(code);
}

const UNDO_LOG_CAP = 20;

export type PushToSourceResult =
  | { ok: true; saveError?: string }
  | {
      ok: false;
      reason: PushRejectReason | "not-confirmed" | "missing-shown" | "stale" | "busy" | "pending-edits" | "apply-failed";
      message: string;
    };

export type OutOfScopeReason =
  | "expansion-missing"
  | "targets-invalid"
  | "quote-invalid"
  | "quote-not-in-message"
  | "not-covered";

export type ApplyAssistantOptions = {
  selectedBlockIds?: string[];
  // The selection restricts only content for the active view. When both are given and differ,
  // the scope check is skipped. When either is absent the check runs.
  targetView?: ViewId;
  activeView?: ViewId;
  sentMessage?: string;
  scopeExpansion?: ScopeExpansion;
  // The Proposal's freshness snapshot. After pending edits are saved into the document it is
  // re-checked; if anything it depends on changed, nothing is applied. Omitted only for a
  // new-document Proposal, which has no existing document to go stale.
  freshness?: FreshnessSnapshot;
  // A change that edits, moves or deletes original text, or deletes anything, is refused
  // unless this is true. It is set only after the user explicitly approved that proposal.
  // There is no way to switch the protection off: omitting it means "not approved".
  confirmedSourceChange?: boolean;
};

export type ApplyAssistantResult =
  | { ok: true; record: UndoRecord | null; saveError?: string }
  | {
      ok: false;
      error:
        | ChangeSetError
        | {
            kind: "out-of-scope";
            reason: OutOfScopeReason;
            violations: ScopeViolation[];
            message: string;
          }
        | { kind: "busy" | "pending-edits" | "document-changed"; message: string }
        | { kind: "stale-proposal"; reasons: StaleReason[]; message: string }
        | { kind: "source-protected"; message: string };
    };

export type UndoAssistantResult =
  | { ok: true; recordId: string; skipped: Conflict[]; saveError?: string }
  | { ok: false; reason: "nothing-to-undo" | "not-found" | "busy" | "pending-edits" }
  | { ok: false; reason: "conflicts"; conflicts: Conflict[] };

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

interface DocumentState {
  document: OmniDocument;
  documents: OmniDocument[];
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;

  // --- Document lifecycle ---
  createDocument: (title?: string) => Promise<void>;
  loadDocuments: () => Promise<void>;
  openDocument: (id: string) => Promise<void>;
  // Delete a stored document (the server keeps a snapshot). Resolves true on success.
  deleteDocument: (id: string) => Promise<boolean>;
  // Restore an earlier saved version of the OPEN document. Resolves true on success.
  restoreDocumentVersion: (versionId: string) => Promise<boolean>;
  saveCurrentDocument: () => Promise<void>;

  // --- Block operations ---
  addContentBlock: (
    type: BlockType,
    content: ContentBlock["content"]
  ) => Promise<void>;

  updateContentBlock: (
    blockId: string,
    updates: Partial<Omit<ContentBlock, "id">>
  ) => Promise<void>;

  // Origin bookkeeping of one derived block only (content is never changed).
  keepMine: (blockId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  detach: (blockId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  chooseSource: (
    blockId: string,
    refIndex: number,
    candidate: SourceCandidate
  ) => Promise<{ ok: true } | { ok: false; error: string }>;

  deleteContentBlock: (blockId: string) => Promise<void>;

  // Insert a block at a position. The document is updated synchronously;
  // the returned promise resolves with the block ID once it has been saved.
  insertContentBlock: (index: number, input: NewBlockInput) => Promise<string>;

  // Move a block to a new position (reordering only; IDs are preserved).
  moveContentBlock: (blockId: string, toIndex: number) => Promise<void>;

  updateTitle: (title: string) => Promise<void>;

  // Push a derived block's text back to its source in Text (NR4.3, design §8.4). Needs confirmed = true,
  // which the UI sets only after showing the before and after text. `shown` is mandatory: it is the
  // plan the user saw. Missing -> "missing-shown"; different from the plan computed now -> "stale".
  // The push is applied through applyAssistantChangeSet (modifies-source, one undo record).
  pushToSource: (
    blockId: string,
    confirmed: boolean,
    options: { shown: PushPlanOk; rowKey?: string }
  ) => Promise<PushToSourceResult>;

  // --- Relationship operations ---
  // Returns the new relationship ID on success, or an error string.
  addRelationship: (
    sourceBlockId: string,
    targetBlockId: string,
    type: Relationship["type"],
    label?: string
  ) => Promise<{ ok: true; relationshipId: string } | { ok: false; error: string }>;

  updateRelationship: (
    relationshipId: string,
    updates: Partial<Pick<Relationship, "type" | "label">>
  ) => Promise<void>;

  deleteRelationship: (relationshipId: string) => Promise<void>;

  // --- Node position operations ---
  setNodePosition: (
    view: "mindMap" | "flowchart",
    blockId: string,
    position: NodePosition
  ) => Promise<void>;

  setViewNodePositions: (
    view: "mindMap" | "flowchart",
    positions: Record<string, NodePosition>
  ) => Promise<void>;

  // --- AI operations ---
  generateAIDocument: (prompt: string) => Promise<void>;
  editAIDocument: (instruction: string) => Promise<void>;

  // --- Assistant change sets ---
  undoLog: UndoRecord[]; // oldest first, max 20
  applyAssistantChangeSet: (
    documentId: string,
    changeSet: ChangeSet,
    options?: ApplyAssistantOptions
  ) => Promise<ApplyAssistantResult>;
  undoAssistantChange: (
    recordId?: string,
    resolution?: UndoResolution
  ) => Promise<UndoAssistantResult>;
}

export const useDocumentStore = create<DocumentState>((set, get) => {
  type Waiter = { resolve: () => void; reject: (error: unknown) => void };
  type PendingSave = { document: OmniDocument; waiters: Waiter[] };
  type QueueEntry = { pending: PendingSave | null; done: Promise<void> };
  const queues = new Map<string, QueueEntry>();
  const unsaved = new Map<string, OmniDocument>();
  const failures = new Map<string, unknown>();

  // Each document has one worker. Pending snapshots are coalesced, but every
  // caller waits for the snapshot containing its edit to finish saving.
  const persistDocument = (document: OmniDocument): Promise<void> => {
    const id = document.id;
    unsaved.set(id, document);
    const result = new Promise<void>((resolve, reject) => {
      let entry = queues.get(id);
      const waiter = { resolve, reject };
      if (entry) {
        entry.pending = {
          document,
          waiters: [...(entry.pending?.waiters ?? []), waiter],
        };
        return;
      }

      entry = { pending: { document, waiters: [waiter] }, done: Promise.resolve() };
      queues.set(id, entry);
      const worker = entry;
      if (get().document.id === id) set({ isSaving: true, error: null });
      worker.done = (async () => {
        try {
          while (worker.pending) {
            const batch = worker.pending;
            worker.pending = null;
            try {
              const saved = await saveDocumentOnServer(batch.document);
              failures.delete(id);
              if (unsaved.get(id) === batch.document) unsaved.delete(id);
              set((state) => ({
                // Reference identity remains safe even for edits within one ms.
                document: state.document === batch.document ? saved : state.document,
                documents: state.documents.map((item) => item.id === id ? saved : item),
                ...(state.document.id === id ? { error: null } : {}),
              }));
              batch.waiters.forEach(({ resolve }) => resolve());
            } catch (error) {
              failures.set(id, error);
              if (get().document.id === id) {
                set({ error: error instanceof Error ? error.message : "Unable to save document." });
              }
              batch.waiters.forEach(({ reject }) => reject(error));
            }
          }
        } finally {
          queues.delete(id);
          if (get().document.id === id) set({ isSaving: false });
        }
      })();
    });
    return result;
  };

  const drainQueue = async (id: string): Promise<void> => {
    while (queues.has(id)) await queues.get(id)!.done;
    // Do not navigate away from failed edits and discard the retryable copy.
    if (unsaved.has(id)) throw failures.get(id) ?? new Error("Document has unsaved changes. Retry saving first.");
  };

  const applyOriginResult = async (
    blockId: string,
    build: (block: ContentBlock, doc: OmniDocument) => OriginResult,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    assertEditable();
    const doc = get().document;
    const block = doc.blocks.find((b) => b.id === blockId);
    if (!block) return { ok: false, error: "That block does not exist." };
    const result = build(block, doc);
    if (!result.ok) return result;
    await get().updateContentBlock(blockId, { origin: result.origin });
    return { ok: true };
  };

  const assertEditable = () => {
    if (get().isLoading) throw new Error("Wait for the document to finish loading.");
  };

  // Error to show when an action starts: keep the message only if the current
  // document has a genuine failed save that is still unsaved (so the status
  // can't switch to "Saved" while edits are unsaved); otherwise clear it.
  const failedSaveError = (): string | null => {
    const id = get().document.id;
    if (!unsaved.has(id) || !failures.has(id)) return null;
    const failure = failures.get(id);
    return failure instanceof Error && failure.message ? failure.message : "Unable to save document.";
  };

  // Run lifecycle hooks (e.g. editors committing in-progress drafts) before
  // the current document is reloaded or replaced. If any hook fails, the
  // action is aborted: loading state is untouched, the current document stays
  // open, and the error is surfaced through the store's `error` field.
  const runLifecycleHooks = (): boolean => {
    try {
      runBeforeDocumentChange();
      return true;
    } catch (error) {
      set({
        error:
          error instanceof Error
            ? error.message
            : "Unable to save pending edits.",
      });
      return false;
    }
  };

  return {
    document: createEmptyDocument(),
    documents: [],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],

    // --- Assistant change sets ---

    applyAssistantChangeSet: async (documentId, changeSet, options) => {
      if (get().isLoading) {
        return {
          ok: false,
          error: { kind: "busy", message: "Wait for the document to finish loading." },
        };
      }
      if (get().document.id !== documentId) {
        return {
          ok: false,
          error: {
            kind: "document-changed",
            message: "The document changed before the assistant's edits could be applied.",
          },
        };
      }
      if (!runLifecycleHooks()) {
        return {
          ok: false,
          error: { kind: "pending-edits", message: "Unable to save pending edits." },
        };
      }
      if (changeSet.operations.length === 0) return { ok: true, record: null };

      // First layer: the Proposal's freshness snapshot. It runs before the confirmation check, so
      // a second confirmation can never bypass staleness. The `expected` check in applyChangeSet
      // stays as the second layer.
      if (options?.freshness) {
        const fresh = checkFreshness(options.freshness, get().document);
        if (fresh.state === "stale") {
          return {
            ok: false,
            error: {
              kind: "stale-proposal",
              reasons: fresh.reasons,
              message: `${fresh.reasons.map((r) => r.message).join(" ")} Nothing was applied.`,
            },
          };
        }
      }

      // Original text is changed or deleted only with explicit approval.
      if (options?.confirmedSourceChange !== true && classifyChangeSet(changeSet, get().document).needsConfirmation) {
        return {
          ok: false,
          error: {
            kind: "source-protected",
            message: "This change edits or deletes original content and needs your explicit approval. Nothing was applied.",
          },
        };
      }

      // Defensive scope check against the selection snapshot taken at send time.
      const selectedIds = options?.selectedBlockIds ?? [];
      const otherTargetView =
        options?.targetView !== undefined &&
        options?.activeView !== undefined &&
        options.targetView !== options.activeView;
      if (selectedIds.length > 0 && !otherTargetView) {
        const current = get().document;
        const simulated = applyChangeSet(current, changeSet);
        // If the simulation fails, the real apply below reports that error.
        if (simulated.ok) {
          const decision = evaluateScope({
            changeSet,
            document: current,
            resultingDocument: simulated.document,
            selectedIds,
            // Linking rules accept chains and adjacency in every view.
            view: "text",
            // A missing message makes any expansion quote-not-in-message.
            message: options?.sentMessage ?? "",
            expansion: options?.scopeExpansion,
          });
          if (!decision.ok) {
            return {
              ok: false,
              error: {
                kind: "out-of-scope",
                reason: decision.reason,
                violations: decision.violations,
                message: "The assistant's edits go beyond the selected blocks and were not applied.",
              },
            };
          }
        }
      }

      // A relationship joins blocks of one view only (NR3.7, NR3.8). Only added or updated
      // relationships are inspected; stored cross-owner ones are kept as they are.
      const crossOwner = findCrossOwnerRelationships(get().document, changeSet.operations);
      if (crossOwner.length > 0) {
        return {
          ok: false,
          error: {
            kind: "invalid-relationship",
            relationshipIds: crossOwner.map((c) => c.relationshipId),
            reason: "cross-owner",
          },
        };
      }

      const result = applyChangeSet(get().document, changeSet);
      if (!result.ok) return { ok: false, error: result.error };

      set((state) => ({
        document: result.document,
        undoLog: [...state.undoLog, result.record].slice(-UNDO_LOG_CAP),
      }));
      try {
        await persistDocument(result.document);
        return { ok: true, record: result.record };
      } catch (error) {
        return {
          ok: true,
          record: result.record,
          saveError: error instanceof Error ? error.message : "Unable to save document.",
        };
      }
    },

    undoAssistantChange: async (recordId, resolution = { mode: "auto" }) => {
      const log = get().undoLog;
      let record: UndoRecord | undefined;
      if (recordId !== undefined) {
        record = log.find((r) => r.id === recordId);
        if (!record) return { ok: false, reason: "not-found" };
        if (record.status !== "applied") return { ok: false, reason: "nothing-to-undo" };
      } else {
        record = [...log].reverse().find((r) => r.status === "applied");
        if (!record) return { ok: false, reason: "nothing-to-undo" };
      }
      if (get().isLoading) return { ok: false, reason: "busy" };
      if (!runLifecycleHooks()) return { ok: false, reason: "pending-edits" };

      const target = record;
      if (target.documentId !== get().document.id) {
        return { ok: false, reason: "not-found" };
      }
      const outcome = undoChangeSet(get().document, target, resolution);
      if (!outcome.ok) {
        return { ok: false, reason: "conflicts", conflicts: outcome.conflicts };
      }

      set((state) => ({
        document: outcome.document,
        undoLog: state.undoLog.map((r) =>
          r.id === target.id ? { ...r, status: "undone" as const } : r
        ),
      }));
      try {
        await persistDocument(outcome.document);
        return { ok: true, recordId: target.id, skipped: outcome.skipped };
      } catch (error) {
        return {
          ok: true,
          recordId: target.id,
          skipped: outcome.skipped,
          saveError: error instanceof Error ? error.message : "Unable to save document.",
        };
      }
    },

    // --- AI ---

    // Asks the AI for a NEW document. Nothing is created and the open document is left as it is:
    // the result is a proposal, and the document is created only if the user applies it.
    generateAIDocument: async (prompt) => {
      if (!runLifecycleHooks()) return;
      // Hosted: the AI privacy notice must be acknowledged before any AI request (T13.8).
      const gate = ensureAiNotice();
      if (gate !== true && !(await gate)) return;
      set({ isLoading: true, error: failedSaveError() });

      try {
        await drainQueue(get().document.id);
        const base = get().document;
        const result = await generateAIDocument(prompt);

        useProposalStore.getState().add({
          kind: "new-document",
          source: "legacy-generate",
          documentId: base.id,
          baseDocument: base,
          reply: result.message,
          changeSet: result.changeSet,
          warnings: result.warnings,
          newDocumentTitle: result.document.title,
          sentMessage: prompt,
        });
        set({ isLoading: false });
      } catch (error) {
        noteAiFailure(error);
        set({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : "Unable to generate AI document.",
        });
      }
    },

    // Legacy AI edit. Pending edits are saved first (so the AI works on the latest version),
    // then the AI result is turned into a proposal. The open document is not changed.
    // The user decides whether to apply it.

    editAIDocument: async (instruction) => {
      if (!runLifecycleHooks()) return;
      const currentDocument = get().document;

      if (!currentDocument.id) {
        set({ error: "Please open a document first." });
        return;
      }

      // Hosted: the AI privacy notice must be acknowledged before any AI request (T13.8).
      const gate = ensureAiNotice();
      if (gate !== true && !(await gate)) return;

      set({ isLoading: true, error: failedSaveError() });

      try {
        await drainQueue(currentDocument.id);
        const base = get().document;
        const result = await editAIDocumentOnServer(currentDocument.id, instruction);

        useProposalStore.getState().add({
          kind: "changes",
          source: "legacy-edit",
          documentId: base.id,
          baseDocument: base,
          reply: result.message,
          changeSet: result.changeSet,
          warnings: result.warnings,
          sentMessage: instruction,
        });
        set({ isLoading: false });
      } catch (error) {
        noteAiFailure(error);
        set({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : "Unable to edit document using AI.",
        });
      }
    },

    // --- Document lifecycle ---

    createDocument: async (title = "Untitled document") => {
      if (!runLifecycleHooks()) return;
      set({ isLoading: true, error: failedSaveError() });

      try {
        await drainQueue(get().document.id);
        const document = await createDocumentOnServer(title);

        // A new document must have a new id. If the id already exists (the open document or a
        // listed one), nothing is replaced: the existing document stays as it is (NR5.15).
        const known = get();
        if (known.document.id === document.id || known.documents.some((item) => item.id === document.id)) {
          throw new Error("A document with this id already exists. Nothing was changed.");
        }

        set((state) => ({
          document,
          documents: [
            document,
            ...state.documents.filter((item) => item.id !== document.id),
          ],
          isLoading: false,
          undoLog: [],
        }));
      } catch (error) {
        set({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : "Unable to create document.",
        });
      }
    },

    loadDocuments: async () => {
      if (!runLifecycleHooks()) return;
      set({ isLoading: true, error: failedSaveError() });

      try {
        const documents = await getAllDocuments();
        set({ documents, isLoading: false });
      } catch (error) {
        set({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : "Unable to load documents.",
        });
      }
    },

    openDocument: async (id) => {
      if (!runLifecycleHooks()) return;
      set({ isLoading: true, error: failedSaveError() });

      try {
        await drainQueue(get().document.id);
        const document = await getDocument(id);
        set({ document, isLoading: false, undoLog: [] });
      } catch (error) {
        set({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : "Unable to open document.",
        });
      }
    },

    deleteDocument: async (id) => {
      if (!runLifecycleHooks()) return false;
      set({ isLoading: true, error: failedSaveError() });

      try {
        // Let a save that is still in flight finish first, so it cannot arrive after the delete.
        while (queues.has(id)) await queues.get(id)!.done;
        await deleteDocumentOnServer(id);
        // Nothing is left to retry for a document that no longer exists.
        unsaved.delete(id);
        failures.delete(id);
        set((state) => {
          const documents = state.documents.filter((item) => item.id !== id);
          return state.document.id === id
            ? { documents, document: createEmptyDocument(), isLoading: false, error: null, undoLog: [] }
            : { documents, isLoading: false };
        });
        return true;
      } catch (error) {
        set({
          isLoading: false,
          error: error instanceof Error ? error.message : "Unable to delete document.",
        });
        return false;
      }
    },

    restoreDocumentVersion: async (versionId) => {
      const id = get().document.id;
      // Only a saved document has a history.
      if (!get().documents.some((item) => item.id === id)) return false;
      if (!runLifecycleHooks()) return false;
      set({ isLoading: true, error: failedSaveError() });

      try {
        // Save every pending edit first, so the version the server keeps before the
        // restore includes the latest edits and no later save can overwrite the result.
        await drainQueue(id);
        const restored = await restoreVersionOnServer(id, versionId);
        set((state) => ({
          document: state.document.id === id ? restored : state.document,
          documents: state.documents.map((item) => (item.id === id ? restored : item)),
          isLoading: false,
          error: null,
          undoLog: [],
        }));
        return true;
      } catch (error) {
        set({
          isLoading: false,
          error: error instanceof Error ? error.message : "Unable to restore document version.",
        });
        return false;
      }
    },

    saveCurrentDocument: async () => {
      assertEditable();
      await persistDocument(get().document);
    },

    // --- Block operations ---

    addContentBlock: async (type, content) => {
      assertEditable();
      const updatedDocument = addBlock(get().document, type, content);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    updateContentBlock: async (blockId, updates) => {
      assertEditable();
      const updatedDocument = updateBlock(get().document, blockId, updates);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // Origin bookkeeping actions (design §8.2). Only the block's `origin` changes, through the
    // same update and save path as any manual edit. Invalid input changes nothing.
    keepMine: (blockId) => applyOriginResult(blockId, (b, d) => keepMineOrigin(b, d)),
    detach: (blockId) => applyOriginResult(blockId, (b) => detachOrigin(b)),
    chooseSource: (blockId, refIndex, candidate) =>
      applyOriginResult(blockId, (b, d) => chooseSourceOrigin(b, refIndex, candidate, d)),

    deleteContentBlock: async (blockId) => {
      assertEditable();
      const updatedDocument = deleteBlock(get().document, blockId);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    insertContentBlock: async (index, input) => {
      assertEditable();
      const result = insertBlockAt(get().document, index, input);
      set({ document: result.document });
      await persistDocument(result.document);
      return result.blockId;
    },

    moveContentBlock: async (blockId, toIndex) => {
      assertEditable();
      const current = get().document;
      const updatedDocument = moveBlock(current, blockId, toIndex);
      if (updatedDocument === current) return;
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    updateTitle: async (title) => {
      assertEditable();
      const updatedDocument = updateDocumentTitle(get().document, title);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    pushToSource: async (blockId, confirmed, options) => {
      if (confirmed !== true) {
        return { ok: false, reason: "not-confirmed", message: "Confirm the change to update the text." };
      }
      if (get().isLoading) {
        return { ok: false, reason: "busy", message: "Wait for the document to finish loading." };
      }
      // Flush pending edits first, then plan against the document as it is now.
      if (!runLifecycleHooks()) {
        return { ok: false, reason: "pending-edits", message: "Unable to save pending edits." };
      }
      const plan = pushPlan(blockId, get().document, { rowKey: options?.rowKey });
      if (!plan.ok) return plan;
      // The plan the user reviewed must match the fresh plan. Both rejections happen before any change.
      const shown = options?.shown;
      if (!shown) {
        return { ok: false, reason: "missing-shown", message: "The plan you reviewed is missing. Nothing was updated." };
      }
      if (JSON.stringify([shown.source, shown.before, shown.after, shown.edit]) !== JSON.stringify([plan.source, plan.before, plan.after, plan.edit])) {
        return { ok: false, reason: "stale", message: "The text changed since you reviewed this. Nothing was updated." };
      }
      // One Change_Set: the Text edit (source block content or title) plus the derived block's
      // origin bookkeeping. It is classified modifies-source and applied with the user's confirmation.
      const current = get().document;
      const snapshotOf = (b: ContentBlock) => ({
        type: b.type,
        content: b.content,
        ...(b.level !== undefined ? { level: b.level } : {}),
        ...(b.ordered !== undefined ? { ordered: b.ordered } : {}),
        ...(b.origin !== undefined ? { origin: b.origin } : {}),
      });
      const { source, derived } = plan.edit;
      const operations: ChangeSet["operations"] = [];
      if (source.kind === "title") {
        operations.push({ op: "setTitle", title: source.title, expectedTitle: current.title });
      } else {
        const sourceBlock = current.blocks.find((b) => b.id === source.blockId);
        if (!sourceBlock) return { ok: false, reason: "source-missing", message: PUSH_REJECT_MESSAGES["source-missing"] };
        operations.push({ op: "updateBlock", id: sourceBlock.id, expected: snapshotOf(sourceBlock), changes: { content: source.content } });
      }
      const derivedBlock = current.blocks.find((b) => b.id === derived.blockId);
      if (!derivedBlock) return { ok: false, reason: "block-not-found", message: PUSH_REJECT_MESSAGES["block-not-found"] };
      operations.push({ op: "updateBlock", id: derivedBlock.id, expected: snapshotOf(derivedBlock), changes: { origin: derived.origin } });

      const result = await get().applyAssistantChangeSet(current.id, { operations }, { confirmedSourceChange: true });
      if (!result.ok) {
        const kind = result.error.kind;
        return {
          ok: false,
          reason: kind === "stale" || kind === "stale-proposal" ? "stale" : kind === "busy" || kind === "pending-edits" ? kind : "apply-failed",
          message: "message" in result.error ? result.error.message : "The text changed since you reviewed this. Nothing was updated.",
        };
      }
      return result.saveError !== undefined ? { ok: true, saveError: result.saveError } : { ok: true };
    },

    // --- Relationship operations ---

    addRelationship: async (sourceBlockId, targetBlockId, type, label) => {
      assertEditable();
      const result = addRelationship(
        get().document,
        sourceBlockId,
        targetBlockId,
        type,
        label
      );

      if (!result.ok) {
        const messages: Record<string, string> = {
          SELF_CONNECTION: "A block cannot connect to itself.",
          BLOCK_NOT_FOUND: "One or both block IDs do not exist in this document.",
          DUPLICATE: "This connection already exists.",
        };
        return { ok: false, error: messages[result.error] ?? result.error };
      }

      set({ document: result.document });

      try {
        await persistDocument(result.document);
        return { ok: true, relationshipId: result.relationshipId };
      } catch {
        return { ok: false, error: "Connection created but failed to save." };
      }
    },

    updateRelationship: async (relationshipId, updates) => {
      assertEditable();
      const updatedDocument = updateRelationship(
        get().document,
        relationshipId,
        updates
      );
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    deleteRelationship: async (relationshipId) => {
      assertEditable();
      const updatedDocument = deleteRelationship(
        get().document,
        relationshipId
      );
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // --- Node position operations ---

    setNodePosition: async (view, blockId, position) => {
      assertEditable();
      const updatedDocument = setNodePosition(
        get().document,
        view,
        blockId,
        position
      );
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    setViewNodePositions: async (view, positions) => {
      assertEditable();
      const updatedDocument = setViewNodePositions(
        get().document,
        view,
        positions
      );
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },
  };
});
