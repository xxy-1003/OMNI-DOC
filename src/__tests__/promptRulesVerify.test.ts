// T3.5 [VERIFY]: the assistant prompt carries the ownership and additive rules, the
// targetView and intent fields, and no retention-by-quota wording. Gaps (plain-text label
// guidance, concise/no-invention/do-not-force-structure guidance, block-level Markdown
// stripping) are recorded as todo tests and belong to T5.7. Validates: NR2, NR6.7, NR6.8.
import { describe, it, expect } from "vitest";
import { OmniDocumentSchema } from "@shared/document";
import type { ChatRequest, ViewId } from "@shared/assistant/changeSet";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";
import { stripModelBlockMarkdown } from "../../server/src/services/assistantPipeline";

function makeRequest(view: ViewId = "text"): ChatRequest {
  const document = OmniDocumentSchema.parse({
    id: "doc-1",
    title: "Doc",
    schemaVersion: 1,
    blocks: [{ id: "p1", type: "paragraph", content: "Tea is a drink." }],
    relationships: [],
    views: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return { message: "Make a mind map", view, document, history: [] } as unknown as ChatRequest;
}

const prompt = buildChatPrompt({ request: makeRequest(), attempt: 1 });

describe("assistant prompt rules (T3.5)", () => {
  it("carries the ownership rules (one view per block kind, same-view connections)", () => {
    expect(prompt).toContain("Each kind of block belongs to one view");
    expect(prompt).toContain("concept to Mind Map");
    expect(prompt).toContain("connect only blocks of the same view");
    expect(prompt).toContain("never change an existing block into another view's kind");
  });

  it("carries the additive rules for convert, extract and generate", () => {
    expect(prompt).toContain("use only addBlock and addRelationship operations");
    expect(prompt).toContain("Keep every original block");
    expect(prompt).toContain("Nothing is applied until the user approves it");
  });

  it("declares the targetView and intent fields", () => {
    expect(prompt).toContain('"targetView": "text" | "grid" | "mindmap" | "flowchart"');
    expect(prompt).toMatch(/"intent": "generate" \| "edit" \| "explain" \| "convert"/);
    expect(prompt).toContain('Set "targetView"');
  });

  it("no longer contains '100%' retention or 'remove nothing' wording", () => {
    expect(prompt).not.toMatch(/100\s*%/);
    expect(prompt).not.toMatch(/remove nothing/i);
    expect(prompt).not.toMatch(/every fact/i);
    expect(prompt).not.toMatch(/all facts/i);
  });

  // Gaps found by T3.5, closed by T5.7.
  it("asks for plain-text labels (no Markdown markers, no leading bullets or numbers)", () => {
    expect(prompt).toContain("Plain text only");
    expect(prompt).toContain("Do not use Markdown markers");
    expect(prompt).toContain("no leading bullets or numbers");
  });

  it("asks for concise, point-form output", () => {
    expect(prompt).toContain("Be concise and use point form");
  });

  it("forbids inventing content that is not in the source", () => {
    expect(prompt).toContain("Add no information that is absent from the source text");
  });

  it("says not to force structure the content lacks", () => {
    expect(prompt).toContain("Do not force structure the content lacks");
    expect(prompt).toContain('return "operations": []');
  });

  it("strips leading block-level Markdown from list items and headings in the pipeline", () => {
    const ops = stripModelBlockMarkdown([
      { op: "addBlock", block: { id: "n1", type: "heading", content: "## Title", level: 2 } },
      { op: "addBlock", block: { id: "n2", type: "list", content: ["- one", "1. two", "* three", "plain"] } },
    ] as never);
    expect(ops).toMatchObject([
      { block: { content: "Title" } },
      { block: { content: ["one", "two", "three", "plain"] } },
    ]);
  });
});
