// T5.7: the `extract` intent, the extraction prompt guidance and examples, and the pipeline's
// removal of block-level Markdown. Mock provider only. Validates: NR2.1 to NR2.10, NR6.1 to NR6.9.
import { describe, it, expect, vi } from "vitest";
import { OmniDocumentSchema } from "@shared/document";
import { ModelResponseSchema } from "@shared/assistant/changeSet";
import type { ChatRequest, ViewId } from "@shared/assistant/changeSet";
import { EXTRACTION_LIMITS } from "@shared/assistant/limits";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";

const SOURCE_TEXT = "Tea is a popular drink made from leaves.";

function makeRequest(view: ViewId, message: string): ChatRequest {
  const document = OmniDocumentSchema.parse({
    id: "doc-1",
    title: "Tea",
    schemaVersion: 1,
    blocks: [{ id: "p1", type: "paragraph", content: SOURCE_TEXT }],
    relationships: [],
    views: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return { message, view, document, history: [] } as unknown as ChatRequest;
}

function providerOf(output: unknown) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => JSON.stringify(output));
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

describe("extract intent (T5.7)", () => {
  it("is accepted by the model response schema, with sources and targetView", () => {
    const parsed = ModelResponseSchema.safeParse({
      intent: "extract",
      targetView: "mindmap",
      reply: "ok",
      operations: [{ op: "addBlock", block: { id: "new-1", type: "concept", content: "Tea", sources: [{ blockId: "p1" }] } }],
    });
    expect(parsed.success).toBe(true);
  });

  it("is declared in the prompt's output contract with the sources field", () => {
    const prompt = buildChatPrompt({ request: makeRequest("text", "hi"), attempt: 1 });
    expect(prompt).toMatch(/"intent": "generate" \| "edit" \| "explain" \| "convert" \| "extract"/);
    expect(prompt).toContain('"sources"');
    expect(prompt).toContain("itemText");
    expect(prompt).toContain("spanText");
  });
});

describe("extraction prompt guidance and examples", () => {
  const prompt = buildChatPrompt({ request: makeRequest("mindmap", "Make a mind map"), attempt: 1 });

  it("carries the guidance", () => {
    for (const phrase of [
      "Plain text only",
      "Be concise and use point form",
      "Preserve the meaning and the important information",
      "say so in \"reply\"",
      "Do not repeat one idea in several blocks",
      "Add no information that is absent from the source text",
      "Do not force structure the content lacks",
      "only through \"sources\"",
      "Never add a relationship between a Mind Map, Grid or Flowchart block and a source text block",
    ]) {
      expect(prompt).toContain(phrase);
    }
  });

  it("carries a per-view example for Mind Map, Grid, Flowchart with a decision, and the empty flowchart", () => {
    expect(prompt).toContain("Mind Map: a hierarchy from paragraphs");
    expect(prompt).toContain("Benefits of AI in education");
    expect(prompt).toContain("Grid: a table from a list of terms and descriptions");
    expect(prompt).toContain("Flowchart: a process that contains a decision");
    expect(prompt).toContain('"type": "decision"');
    expect(prompt).toContain("Flowchart: EMPTY outcome");
    expect(prompt).toMatch(/"operations": \[\]/);
  });

  it("has no retention-by-quota wording", () => {
    expect(prompt).not.toMatch(/100\s*%/);
    expect(prompt).not.toMatch(/remove nothing/i);
    expect(prompt).not.toMatch(/every fact|all facts/i);
  });

  it("builds its numbers from EXTRACTION_LIMITS at runtime", () => {
    const { label, cell, header, size } = EXTRACTION_LIMITS;
    expect(prompt).toContain(`about ${label.targetWords} words, and never more than ${label.hardWords} words or ${label.hardChars} characters`);
    expect(prompt).toContain(`at most ${header.hardChars} characters`);
    expect(prompt).toContain(`never more than ${cell.hardChars} characters or ${cell.hardSentences} sentences`);
    expect(prompt).toContain(`${size.mindMapNodes} nodes`);

    const limits = EXTRACTION_LIMITS as unknown as { label: { targetWords: number } };
    const original = limits.label.targetWords;
    try {
      limits.label.targetWords = 987;
      const changed = buildChatPrompt({ request: makeRequest("mindmap", "Make a mind map"), attempt: 1 });
      expect(changed).toContain("about 987 words");
    } finally {
      limits.label.targetWords = original;
    }
  });
});

describe("pipeline for extract", () => {
  it("strips leading block-level Markdown from model heading and list text", async () => {
    const p = providerOf({
      intent: "generate",
      reply: "Added a short section.",
      operations: [
        { op: "addBlock", block: { id: "new-1", type: "heading", content: "## Steps", level: 2 } },
        { op: "addBlock", block: { id: "new-2", type: "list", content: ["- Boil water", "2. Steep leaves", "* Serve"], ordered: false } },
      ],
    });
    const result = await runAssistant({ request: makeRequest("text", "Add steps"), provider: p.provider });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const adds = result.changeSet.operations.flatMap((op) => (op.op === "addBlock" ? [op.block] : []));
    expect(adds.find((b) => b.type === "heading")?.content).toBe("Steps");
    expect(adds.find((b) => b.type === "list")?.content).toEqual(["Boil water", "Steep leaves", "Serve"]);
  });

  it("never trusts origin text from the model: the stored origin is read from the document", async () => {
    const p = providerOf({
      intent: "extract",
      targetView: "mindmap",
      reply: "Added a mind map.",
      operations: [
        {
          op: "addBlock",
          block: {
            id: "new-1",
            type: "concept",
            content: "Tea",
            origin: { method: "ai", refs: [{ kind: "block", blockId: "p1", text: "FORGED TEXT", aligned: "FORGED TEXT" }] },
            sources: [{ blockId: "p1" }],
          },
        },
        { op: "addBlock", block: { id: "new-2", type: "concept", content: "Popular drink", sources: [{ blockId: "p1", spanText: "popular drink" }] } },
        { op: "addRelationship", relationship: { id: "new-r1", sourceBlockId: "new-1", targetBlockId: "new-2", type: "parent-child" } },
      ],
    });
    const result = await runAssistant({ request: makeRequest("mindmap", "Make a mind map"), provider: p.provider });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const blocks = result.changeSet.operations.flatMap((op) => (op.op === "addBlock" ? [op.block] : []));
    const root = blocks.find((b) => b.content === "Tea");
    expect(root?.origin?.method).toBe("ai");
    const refs = root?.origin?.refs ?? [];
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ kind: "block", blockId: "p1", text: SOURCE_TEXT });
    expect(JSON.stringify(result.changeSet)).not.toContain("FORGED");
  });

  it("rejects a cited span that is not in the source", async () => {
    const p = providerOf({
      intent: "extract",
      targetView: "mindmap",
      reply: "x",
      operations: [
        { op: "addBlock", block: { id: "new-1", type: "concept", content: "Tea", sources: [{ blockId: "p1", spanText: "invented quote" }] } },
        { op: "addBlock", block: { id: "new-2", type: "concept", content: "Drink", sources: [{ blockId: "p1" }] } },
        { op: "addRelationship", relationship: { id: "new-r1", sourceBlockId: "new-1", targetBlockId: "new-2", type: "parent-child" } },
      ],
    });
    const result = await runAssistant({ request: makeRequest("mindmap", "Make a mind map"), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
  });

  it("accepts the empty flowchart outcome as a reply with an empty change set", async () => {
    const p = providerOf({
      intent: "extract",
      targetView: "flowchart",
      reply: "This text describes a drink. It has no steps or decisions, so I added no flowchart.",
      operations: [],
    });
    const result = await runAssistant({ request: makeRequest("flowchart", "Make a flowchart of this document"), provider: p.provider });
    expect(result).toMatchObject({ ok: true, intent: "extract", targetView: "flowchart" });
    if (!result.ok) return;
    expect(result.changeSet.operations).toEqual([]);
    expect(result.reply).toContain("no steps");
    expect(p.generateJson).toHaveBeenCalledTimes(1);
  });
});
