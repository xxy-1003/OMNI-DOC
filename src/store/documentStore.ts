
import { create } from "zustand";

import type {
  OmniDocument,
  BlockType,
  ContentBlock,
} from "../core/document";

import {
  createEmptyDocument,
  addBlock,
  updateBlock,
  deleteBlock,
  updateDocumentTitle,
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

  createDocument: (title?: string) => Promise<void>;
  loadDocuments: () => Promise<void>;
  openDocument: (id: string) => Promise<void>;
  saveCurrentDocument: () => Promise<void>;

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

  generateAIDocument: (prompt: string) => Promise<void>;
  editAIDocument: (instruction: string) => Promise<void>;
}

export const useDocumentStore = create<DocumentState>((set, get) => {
  // Save updated document to backend
  const persistDocument = async (document: OmniDocument) => {
    set({ isSaving: true, error: null });

    try {
      const savedDocument = await saveDocumentOnServer(document);

      set((state) => ({
        document:
          state.document.id === savedDocument.id &&
            state.document.updatedAt === document.updatedAt
            ? savedDocument
            : state.document,
        isSaving: false,
      }));
    } catch (error) {
      set({
        isSaving: false,
        error:
          error instanceof Error
            ? error.message
            : "Unable to save document.",
      });
    }
  };

  return {
    document: createEmptyDocument(),
    documents: [],
    isLoading: false,
    isSaving: false,
    error: null,


    // Generate a document using AI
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

    // Edit the current document using AI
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

    // Create and save a new document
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

    // Retrieve all saved documents
    loadDocuments: async () => {
      set({ isLoading: true, error: null });

      try {
        const documents = await getAllDocuments();

        set({
          documents,
          isLoading: false,
        });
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

    // Open an existing document
    openDocument: async (id) => {
      set({ isLoading: true, error: null });

      try {
        const document = await getDocument(id);

        set({
          document,
          isLoading: false,
        });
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

    // Save the currently opened document
    saveCurrentDocument: async () => {
      await persistDocument(get().document);
    },

    // Add a content block
    addContentBlock: async (type, content) => {
      const updatedDocument = addBlock(get().document, type, content);

      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // Update a content block
    updateContentBlock: async (blockId, updates) => {
      const updatedDocument = updateBlock(
        get().document,
        blockId,
        updates
      );

      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // Delete a content block
    deleteContentBlock: async (blockId) => {
      const updatedDocument = deleteBlock(get().document, blockId);

      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },

    // Update document title
    updateTitle: async (title) => {
      const updatedDocument = updateDocumentTitle(
        get().document,
        title
      );

      set({ document: updatedDocument });
      await persistDocument(updatedDocument);
    },
  };
});
