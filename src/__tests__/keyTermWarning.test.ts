/**
 * T5.15 / NR6.15: key-term warning for the convert intent. Warning only, never a rejection.
 * The provider is a mock returning canned text. Nothing calls Gemini.
 */
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ChatRequest } from "@shared/assistant";
import { warnKeyTerms, missingKeyTerms } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";

const heading = (content: string) => ({ type: "heading", content });
const para = (content: string) => ({ type: "paragraph", content });

describe("warnKeyTerms", () => {
  it("warns about a heading that is in neither the extracted text nor the reply", () => {
    const w = warnKeyTerms([heading("Brewing")], ["Tea", "Leaves"], "Here is the map.");
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("Brewing");
  });

  it("does not warn when the term is in the extracted text", () => {
    expect(warnKeyTerms([heading("Brewing")], ["Brewing", "Leaves"], "ok")).toEqual([]);
  });

  it("does not warn when the term is in the reply", () => {
    expect(warnKeyTerms([heading("Brewing")], ["Leaves"], "I covered brewing as well.")).toEqual([]);
  });

  it("treats bold spans of any cited source as key terms", () => {
    expect(missingKeyTerms([para("Tea is a **hot drink**, and __Oolong__ is one.")], ["Tea"], "")).toEqual(["hot drink", "Oolong"]);
    expect(warnKeyTerms([para("Tea is a **hot drink**.")], ["A hot drink"], "")).toEqual([]);
  });

  it("does not treat plain paragraph text as a key term", () => {
    expect(warnKeyTerms([para("Tea is a hot drink.")], [], "")).toEqual([]);
  });

  it("compares plain text, case-insensitively, ignoring markers and block markers", () => {
    expect(warnKeyTerms([heading("## Brewing *Time*")], ["brewing TIME"], "")).toEqual([]);
    expect(warnKeyTerms([para("Use **Green Tea**")], ["- **green tea** leaves"], "")).toEqual([]);
    expect(warnKeyTerms([para("Use **Green Tea**")], ["greenhouse tea"], "")).toHaveLength(1);
  });

  it("reads list items and does not repeat a term", () => {
    const list = { type: "list", content: ["**Boil** water", "then **boil** again"] };
    expect(missingKeyTerms([list], [], "")).toEqual(["Boil"]);
  });

  it("returns no warning for any text when no source has key terms (property)", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (extracted, reply) => {
        expect(warnKeyTerms([para("no emphasis here")], extracted, reply)).toEqual([]);
      }),
    );
  });
});

const doc: OmniDocument = {
  id: "doc-1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Tea", level: 1 },
    { id: "h2", type: "heading", content: "Brewing", level: 2 },
    { id: "p1", type: "paragraph", content: "Tea is a **hot drink**." },
  ],
  relationships: [],
  views: {},
};

const request = (message: string): ChatRequest => ({ message, document: structuredClone(doc), view: "mindmap", history: [] });
const concept = (id: string, content: string) => ({
  op: "addBlock",
  block: { id, type: "concept", content, sources: [{ blockId: "h1" }, { blockId: "h2" }, { blockId: "p1" }] },
});
const link = (id: string, from: string, to: string) => ({
  op: "addRelationship",
  relationship: { id, sourceBlockId: from, targetBlockId: to, type: "parent-child" },
});
const out = (operations: unknown[], extra: Record<string, unknown>) => JSON.stringify({ reply: "Done.", operations, ...extra });

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(
    async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)],
  );
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

describe("key-term warning in the pipeline", () => {
  const missing = [concept("n1", "Tea"), concept("n2", "hot drink"), link("r1", "n1", "n2")];
  const all = [concept("n1", "Tea"), concept("n2", "Brewing"), concept("n3", "hot drink"), link("r1", "n1", "n2"), link("r2", "n1", "n3")];

  it("accepts a convert output that misses a key term, with a warning and a single provider call", async () => {
    const p = providerOf(out(missing, { intent: "convert", targetView: "mindmap" }));
    const result = await runAssistant({ request: request("Convert this text into a mind map"), provider: p.provider });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(p.generateJson).toHaveBeenCalledTimes(1);
    expect(result.warnings.some((w) => w.includes("Brewing"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("Tea"))).toBe(false);
  });

  it("adds no key-term warning when every term is present", async () => {
    const p = providerOf(out(all, { intent: "convert", targetView: "mindmap" }));
    const result = await runAssistant({ request: request("Convert this text into a mind map"), provider: p.provider });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings).toEqual([]);
  });

  it("does not warn when the reply mentions the term", async () => {
    const p = providerOf(out(missing, { intent: "convert", targetView: "mindmap", reply: "Brewing is left out." }));
    const result = await runAssistant({ request: request("Convert this text into a mind map"), provider: p.provider });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings).toEqual([]);
  });

  it("does not run for other intents (generate)", async () => {
    const generated = [
      { op: "addBlock", block: { id: "n1", type: "concept", content: "Tea" } },
      { op: "addBlock", block: { id: "n2", type: "concept", content: "Cups" } },
      link("r1", "n1", "n2"),
    ];
    const p = providerOf(out(generated, { intent: "generate", targetView: "mindmap" }));
    const result = await runAssistant({ request: request("Add a mind map about cups"), provider: p.provider });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings.some((w) => /Key terms/.test(w))).toBe(false);
  });
});
