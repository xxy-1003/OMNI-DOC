
import type { OmniDocument } from "@shared/document";
import { AssistantResponseSchema, ChangeSetSchema } from "@shared/assistant";
import type { AssistantResponse, ChangeSet, ChatRequest } from "@shared/assistant";
import { resolveApiBase } from "./apiBase";
import { isHostedSession, notifyUnauthorized } from "./session";
import { workspaceLimitMessageFrom } from "./workspaceLimit";

// The dev default is unchanged. The sandbox launcher sets VITE_API_URL to the sandbox server.
// A production build without VITE_API_URL uses the relative "/api" on the page's own origin.
export const API_URL: string = resolveApiBase(
  import.meta.env.VITE_API_URL as string | undefined,
  import.meta.env.PROD === true,
);

/**
 * The one fetch for document and AI calls (T13.22). Hosted: sends the session cookie
 * (credentials "include") and reports any 401 to the auth store, which switches to signed out.
 * Local and sandbox: the request is exactly what it was before (no credentials option).
 */
async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const hosted = isHostedSession();
  const response = await fetch(input, hosted ? { ...init, credentials: "include" } : init);
  if (hosted && response.status === 401) notifyUnauthorized();
  return response;
}

// What /api/health reports. Servers older than the sandbox setup omit the extra fields.
export type BackendInfo = {
  success: boolean;
  message?: string;
  sandbox?: boolean;
  dataRoot?: string;
  port?: number;
};

// Check backend connection
export async function checkBackendHealth(): Promise<BackendInfo> {
  const response = await fetch(`${API_URL}/api/health`);

  if (!response.ok) {
    throw new Error("Unable to connect to OMNI backend");
  }

  return response.json();
}

// Create a new document
export async function createDocument(title: string) {
  const response = await apiFetch(`${API_URL}/api/documents`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title }),
  });

  if (!response.ok) {
    throw new Error((await workspaceLimitMessageFrom(response)) ?? "Failed to create document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}

// Get all documents
export async function getAllDocuments() {
  const response = await apiFetch(`${API_URL}/api/documents`);

  if (!response.ok) {
    throw new Error("Failed to retrieve documents");
  }

  const data = await response.json();
  return data.documents as OmniDocument[];
}

// Get one document
export async function getDocument(id: string) {
  const response = await apiFetch(`${API_URL}/api/documents/${id}`);

  if (!response.ok) {
    throw new Error("Failed to retrieve document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}

// Save an existing document
export async function saveDocument(document: OmniDocument) {
  const response = await apiFetch(
    `${API_URL}/api/documents/${document.id}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(document),
    }
  );

  if (!response.ok) {
    throw new Error((await workspaceLimitMessageFrom(response)) ?? "Failed to save document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}


// What the legacy AI routes return. Nothing here has been saved: it is a PROPOSAL.
export type AIProposalResponse = {
  /** The document as it would look if the proposal were applied. Not saved. */
  document: OmniDocument;
  /** The changes, as a Change_Set to review and apply. */
  changeSet: ChangeSet;
  message: string;
  warnings: string[];
};

async function readProposalResponse(response: Response, fallback: string): Promise<AIProposalResponse> {
  if (!response.ok) {
    let message = fallback;
    let code: string | undefined;
    try {
      const error = (await response.json()) as { message?: unknown };
      if (typeof error.message === "string" && error.message) message = error.message;
      code = bodyCode(error);
    } catch {
      // keep the fallback
    }
    throw code ? new ChatApiError(message, "http", response.status, code) : new Error(message);
  }
  const data = (await response.json()) as Record<string, unknown> | null;
  const changeSet = ChangeSetSchema.safeParse(data?.changeSet);
  if (!data || data.persisted !== false || !changeSet.success || typeof data.document !== "object" || data.document === null) {
    // A reply that is not a well-formed, unsaved proposal is never used.
    throw new Error("The server returned an invalid AI proposal. Nothing was changed.");
  }
  const warnings = Array.isArray(data.warnings) ? data.warnings.filter((w): w is string => typeof w === "string") : [];
  return {
    document: data.document as OmniDocument,
    changeSet: changeSet.data,
    message: typeof data.message === "string" ? data.message : "",
    warnings,
  };
}

// Ask the AI for a NEW document. The server does not create it: the result is a proposal
// (persisted: false) that the user can apply or discard.
export async function generateAIDocument(prompt: string): Promise<AIProposalResponse> {
  const response = await apiFetch(`${API_URL}/api/ai/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prompt }),
  });
  return readProposalResponse(response, "Failed to generate document");
}

// Ask the AI to edit an existing document. The server does not save anything: the result is a
// proposal (persisted: false, with the changes as a Change_Set) that the user can apply or discard.
export async function editAIDocument(
  documentId: string,
  instruction: string
): Promise<AIProposalResponse> {
  const response = await apiFetch(`${API_URL}/api/ai/edit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      documentId,
      instruction,
    }),
  });
  return readProposalResponse(response, "Failed to edit document");
}

// --- Document deletion and history ---------------------------------------

/** One saved earlier version of a document (newest first from the server). */
export type DocumentVersion = {
  versionId: string;
  savedAt: string;
  title: string | null;
  blockCount: number | null;
};

// The server's own message (for example "could not create a safety snapshot")
// is more useful to the user than a generic failure text.
async function responseMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await response.json();
    const message = (body as { message?: unknown } | null)?.message;
    if (typeof message === "string" && message) return message;
  } catch {
    // not JSON: use the fallback
  }
  return fallback;
}

// Delete a document. The server keeps a snapshot of its last saved version.
export async function deleteDocument(id: string): Promise<void> {
  const response = await apiFetch(`${API_URL}/api/documents/${id}`, { method: "DELETE" });
  if (!response.ok) {
    throw new Error(await responseMessage(response, "Failed to delete document"));
  }
}

// List the earlier versions of a document, newest first.
export async function getDocumentHistory(id: string): Promise<DocumentVersion[]> {
  const response = await apiFetch(`${API_URL}/api/documents/${id}/history`);
  if (!response.ok) {
    throw new Error(await responseMessage(response, "Failed to load document history"));
  }
  const data = await response.json();
  return data.versions as DocumentVersion[];
}

// Restore an earlier version. The server first keeps the current version in the history.
export async function restoreDocumentVersion(id: string, versionId: string): Promise<OmniDocument> {
  const response = await apiFetch(`${API_URL}/api/documents/${id}/history/${versionId}/restore`, {
    method: "POST",
  });
  if (!response.ok) {
    const limited = await workspaceLimitMessageFrom(response);
    throw new Error(limited ?? (await responseMessage(response, "Failed to restore document version")));
  }
  const data = await response.json();
  return data.document as OmniDocument;
}

export class ChatApiError extends Error {
  status: number | null;
  kind: "http" | "network" | "aborted";
  /** The server's failure code (for example "ai-unavailable-soon"), when it sent one. */
  code?: string;

  constructor(message: string, kind: "http" | "network" | "aborted", status: number | null = null, code?: string) {
    super(message);
    this.name = "ChatApiError";
    this.kind = kind;
    this.status = status;
    if (code) this.code = code;
  }
}

function bodyCode(body: unknown): string | undefined {
  const code = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  return typeof code === "string" && code ? code : undefined;
}

/** What GET /api/ai/status reports. "unknown" means the check itself failed: AI controls stay enabled. */
export type AiStatusResult =
  | { state: "available" }
  | { state: "unavailable"; tryAgain: "soon" | "later" }
  | { state: "unknown" };

/** Asks whether AI is available. Never throws: any failure is "unknown". */
export async function getAiStatus(): Promise<AiStatusResult> {
  try {
    const response = await apiFetch(`${API_URL}/api/ai/status`);
    if (!response.ok) return { state: "unknown" };
    const body = (await response.json()) as { available?: unknown; try?: unknown } | null;
    if (body?.available === true) return { state: "available" };
    if (body?.available === false) {
      return { state: "unavailable", tryAgain: body.try === "later" ? "later" : "soon" };
    }
    return { state: "unknown" };
  } catch {
    return { state: "unknown" };
  }
}

// Send an assistant chat message. Only Content-Type is sent; the server holds any credentials.
export async function sendChatMessage(
  req: ChatRequest,
  opts: { signal?: AbortSignal } = {}
): Promise<AssistantResponse> {
  let response: Response;
  try {
    response = await apiFetch(`${API_URL}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: opts.signal,
    });
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
      throw new ChatApiError("Request cancelled", "aborted");
    }
    throw new ChatApiError("Unable to reach the OMNI backend", "network");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  if (!response.ok) {
    const message =
      body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : "The assistant request failed";
    throw new ChatApiError(message, "http", response.status, bodyCode(body));
  }

  const parsed = AssistantResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new ChatApiError("The assistant returned an invalid response", "http", response.status);
  }
  return parsed.data;
}
