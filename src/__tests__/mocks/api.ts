/**
 * Controllable mock for src/services/api.ts used in save-queue tests.
 *
 * Each call to `saveDocument` goes through the `mockSave` spy, which
 * callers can replace with `vi.fn()` implementations that resolve/reject
 * on demand.
 */
import type { OmniDocument } from "@shared/document";
import { vi } from "vitest";

export const mockSaveDocument = vi.fn(async (doc: OmniDocument): Promise<OmniDocument> => {
  // Default: echo the document back unchanged (simulates a successful save)
  return { ...doc };
});

export const mockGetDocument = vi.fn(async (id: string): Promise<OmniDocument> => {
  throw new Error(`getDocument(${id}) not configured in mock`);
});

export const mockGetAllDocuments = vi.fn(async (): Promise<OmniDocument[]> => []);

export const mockCreateDocument = vi.fn(async (title: string): Promise<OmniDocument> => {
  throw new Error(`createDocument(${title}) not configured in mock`);
});

export async function saveDocument(doc: OmniDocument): Promise<OmniDocument> {
  return mockSaveDocument(doc);
}

export async function getDocument(id: string): Promise<OmniDocument> {
  return mockGetDocument(id);
}

export async function getAllDocuments(): Promise<OmniDocument[]> {
  return mockGetAllDocuments();
}

export async function createDocument(title: string): Promise<OmniDocument> {
  return mockCreateDocument(title);
}

export async function checkBackendHealth(): Promise<unknown> {
  return { ok: true };
}

export async function generateAIDocument(): Promise<OmniDocument> {
  throw new Error("generateAIDocument not configured in mock");
}

export async function editAIDocument(): Promise<OmniDocument> {
  throw new Error("editAIDocument not configured in mock");
}
