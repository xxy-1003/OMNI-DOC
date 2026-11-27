/**
 * T13.4 frontend: friendly wording for a refused save, mapped from the server's code only.
 *
 * **Validates: Requirements NR15.18, NR15.21**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DOCUMENT_TOO_LARGE_MESSAGE,
  UNVERIFIED_LIMIT_MESSAGE,
  WORKSPACE_FULL_MESSAGE,
  workspaceLimitMessage,
} from "../services/workspaceLimit";
import { createDocument, saveDocument } from "../services/api";
import type { OmniDocument } from "@shared/document";

describe("workspaceLimitMessage", () => {
  it("maps every code to its friendly text", () => {
    expect(workspaceLimitMessage(409, "WORKSPACE_LIMIT", "DOC_COUNT")).toBe(WORKSPACE_FULL_MESSAGE);
    expect(workspaceLimitMessage(409, "WORKSPACE_LIMIT", "WORKSPACE_SIZE")).toBe(WORKSPACE_FULL_MESSAGE);
    expect(workspaceLimitMessage(413, "WORKSPACE_LIMIT", "DOC_SIZE")).toBe(DOCUMENT_TOO_LARGE_MESSAGE);
    expect(workspaceLimitMessage(409, "WORKSPACE_LIMIT", "UNVERIFIED_LIMIT")).toBe(UNVERIFIED_LIMIT_MESSAGE);
    expect(workspaceLimitMessage(409, "DOC_COUNT")).toBe(WORKSPACE_FULL_MESSAGE);
    expect(workspaceLimitMessage(409, "DOC_SIZE")).toBe(DOCUMENT_TOO_LARGE_MESSAGE);
    expect(workspaceLimitMessage(409, "UNVERIFIED_LIMIT")).toBe(UNVERIFIED_LIMIT_MESSAGE);
    expect(workspaceLimitMessage(409, "WORKSPACE_LIMIT")).toBe(WORKSPACE_FULL_MESSAGE);
  });

  it("the exact wording and no digits", () => {
    expect(WORKSPACE_FULL_MESSAGE).toBe("Your workspace is full. Delete or export documents to free space.");
    expect(DOCUMENT_TOO_LARGE_MESSAGE).toBe("This document is too large to save.");
    expect(UNVERIFIED_LIMIT_MESSAGE).toBe("Verify your email to create more documents.");
    for (const m of [WORKSPACE_FULL_MESSAGE, DOCUMENT_TOO_LARGE_MESSAGE, UNVERIFIED_LIMIT_MESSAGE]) expect(m).not.toMatch(/\d/);
  });

  it("a bare 413 is a too-large document; anything else is not a cap", () => {
    expect(workspaceLimitMessage(413)).toBe(DOCUMENT_TOO_LARGE_MESSAGE);
    expect(workspaceLimitMessage(500)).toBeNull();
    expect(workspaceLimitMessage(400, "SNAPSHOT_FAILED")).toBeNull();
    expect(workspaceLimitMessage(409, "__proto__", "constructor")).toBeNull();
    expect(workspaceLimitMessage(409, 7, {})).toBeNull();
  });
});

describe("save errors through the API client", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

  it("saveDocument and createDocument throw the friendly message and never the server's text", async () => {
    reply(409, { success: false, error: "Workspace limit reached", code: "WORKSPACE_LIMIT", limit: "DOC_COUNT", message: "Workspace limit reached" });
    await expect(createDocument("x")).rejects.toThrow(WORKSPACE_FULL_MESSAGE);
    reply(413, { success: false, error: "Workspace limit reached", code: "WORKSPACE_LIMIT", limit: "DOC_SIZE", message: "Workspace limit reached" });
    await expect(saveDocument({ id: "a" } as OmniDocument)).rejects.toThrow(DOCUMENT_TOO_LARGE_MESSAGE);
    reply(409, { code: "WORKSPACE_LIMIT", limit: "UNVERIFIED_LIMIT" });
    await expect(createDocument("x")).rejects.toThrow(UNVERIFIED_LIMIT_MESSAGE);
  });

  it("other failures keep their existing messages", async () => {
    reply(400, { success: false, message: "Unable to save document." });
    await expect(saveDocument({ id: "a" } as OmniDocument)).rejects.toThrow("Failed to save document");
    reply(500, { success: false });
    await expect(createDocument("x")).rejects.toThrow("Failed to create document");
  });
});
