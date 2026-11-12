import { create } from "zustand";

import type {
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
  /**
   * Persist the given document to the backend.
   *
   * Concurrency strategy: we snapshot the in-flight document version
   * (by its updatedAt) before the await. After the save resolves we only
   * apply the server response if the store's current document is still the
   * same version we sent — a newer edit that arrived mid-flight will have
   * already bumped updatedAt, so we leave it untouched and let its own
   * in-flight persist win.
   */
  const persistDocument = async (document: OmniDocument) => {
    set({ isSaving: true, error: null });

    const sentVersion = document.updatedAt;

    try {
      const savedDocument = await saveDocumentOnServer(document);

      set((state) => {
        // Only replace if this save corresponds to the version we're
        // currently holding (not superseded by a newer local edit).
        const stillCurrent =
          state.document.id === savedDocument.id &&
          state.document.updatedAt === sentVersion;

        return {
          document: stillCurrent ? savedDocument : state.document,
          isSaving: false,
        };
      });
    } catch (error) {
      set({
        isSaving: false,
        error:
          error instanceof Error
            ? error.message
            : "Unable to save document.",
      });
      // Re-throw so callers that care (e.g. REPL) can detect the failure.
      throw error;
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
      set({ isLoading: true, error: null });

      try {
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
      const currentDocument = get().document;

      if (!currentDocument.id) {
        set({ error: "Please open a document first." });
        return;
      }

      set({ isLoading: true, error: null });

      try {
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
      set({ isLoading: true, error: null });

      try {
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
      set({ isLoading: true, error: null });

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
      set({ isLoading: true, error: null });

      try {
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
      await persistDocument(get().document);
    },

    // --- Block operations ---

    addContentBlock: async (type, content) => {
      const updatedDocument = addBlock(get().document, type, content);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    updateContentBlock: async (blockId, updates) => {
      const updatedDocument = updateBlock(get().document, blockId, updates);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    deleteContentBlock: async (blockId) => {
      const updatedDocument = deleteBlock(get().document, blockId);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    updateTitle: async (title) => {
      const updatedDocument = updateDocumentTitle(get().document, title);
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // --- Relationship operations ---

    addRelationship: async (sourceBlockId, targetBlockId, type, label) => {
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
      const updatedDocument = updateRelationship(
        get().document,
        relationshipId,
        updates
      );
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    deleteRelationship: async (relationshipId) => {
      const updatedDocument = deleteRelationship(
        get().document,
        relationshipId
      );
      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // --- Node position operations ---

    setNodePosition: async (view, blockId, position) => {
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
