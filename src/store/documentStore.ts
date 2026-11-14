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
} from "../services/api";

import {
  generateAIDocument,
  editAIDocument,
} from "../services/api";

import { runBeforeDocumentChange } from "./documentLifecycle";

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

  deleteContentBlock: (blockId: string) => Promise<void>;

  // Insert a block at a position. The document is updated synchronously;
  // the returned promise resolves with the block ID once it has been saved.
  insertContentBlock: (index: number, input: NewBlockInput) => Promise<string>;

  // Move a block to a new position (reordering only; IDs are preserved).
  moveContentBlock: (blockId: string, toIndex: number) => Promise<void>;

  updateTitle: (title: string) => Promise<void>;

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

    // --- AI ---

    generateAIDocument: async (prompt) => {
      if (!runLifecycleHooks()) return;
      set({ isLoading: true, error: failedSaveError() });

      try {
        await drainQueue(get().document.id);
        const generatedDocument = await generateAIDocument(prompt);

        set((state) => ({
          document: generatedDocument,
          documents: [
            generatedDocument,
            ...state.documents.filter(
              (item) => item.id !== generatedDocument.id
            ),
          ],
          isLoading: false,
        }));
      } catch (error) {
        set({
          isLoading: false,
          error:
            error instanceof Error
              ? error.message
              : "Unable to generate AI document.",
        });
      }
    },

    editAIDocument: async (instruction) => {
      if (!runLifecycleHooks()) return;
      const currentDocument = get().document;

      if (!currentDocument.id) {
        set({ error: "Please open a document first." });
        return;
      }

      set({ isLoading: true, error: failedSaveError() });

      try {
        await drainQueue(currentDocument.id);
        const updatedDocument = await editAIDocument(
          currentDocument.id,
          instruction
        );

        set((state) => ({
          document: updatedDocument,
          documents: state.documents.map((item) =>
            item.id === updatedDocument.id ? updatedDocument : item
          ),
          isLoading: false,
        }));
      } catch (error) {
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

        set((state) => ({
          document,
          documents: [
            document,
            ...state.documents.filter((item) => item.id !== document.id),
          ],
          isLoading: false,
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
        set({ document, isLoading: false });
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
