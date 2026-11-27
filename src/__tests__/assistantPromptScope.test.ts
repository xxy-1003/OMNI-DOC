/**
 * Prompt-content tests for selection scope in buildChatPrompt.
 *
 * Validates: Requirements 2.7, 2.8
 */

import { describe, it, expect } from "vitest";
import { OmniDocumentSchema } from "@shared/document";
import type { ChatRequest } from "@shared/assistant/changeSet";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";

function makeRequest(blockIds?: string[]): ChatRequest {
  const document = OmniDocumentSchema.parse({
    id: "doc-1",
    title: "Test Document",
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks: [
      { id: "h1", type: "heading", content: "Main Heading", level: 2 },
      { id: "p1", type: "paragraph", content: "Selected paragraph text." },
      { id: "p2", type: "paragraph", content: "Unselected paragraph text." },
    ],
    relationships: [],
    views: {},
  });
  return {
    message: "Make it shorter",
    document,
    view: "text",
    history: [],
    ...(blockIds ? { selectedContext: { blockIds } } : {}),
  } as ChatRequest;
}

describe("buildChatPrompt scope text", () => {
  it("with a selection lists ids and content, restriction, and scopeExpansion rule", () => {
    const prompt = buildChatPrompt({ request: makeRequest(["p1"]), attempt: 1 });
    const selection = prompt.slice(prompt.indexOf("SELECTION:"));

    expect(prompt).toContain("SELECTION:");
    expect(selection).toContain('"id": "p1"');
    expect(selection).toContain("Selected paragraph text.");
    expect(selection.split("CURRENT DOCUMENT")[0]).not.toContain("Unselected paragraph text.");

    expect(prompt).toMatch(/Only the selected block ids may be targeted by updateBlock, deleteBlock and moveBlock/);
    expect(prompt).toContain("scopeExpansion");
    expect(prompt).toContain("userRequestQuote");
    expect(prompt).toMatch(/copied verbatim from the user's current message/);
    expect(prompt).toMatch(/Do not use setTitle while a selection exists/);
  });

  it("without a selection contains no scope text", () => {
    for (const request of [makeRequest(), makeRequest([])]) {
      const prompt = buildChatPrompt({ request, attempt: 1 });
      expect(prompt).not.toContain("SELECTION");
      expect(prompt).not.toContain("scopeExpansion");
      expect(prompt).not.toContain("userRequestQuote");
      expect(prompt).not.toContain("Selection rules");
    }
  });
});
