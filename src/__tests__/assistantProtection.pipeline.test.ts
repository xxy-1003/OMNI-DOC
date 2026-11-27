/**
 * Phase 3: the server pipeline refuses model output that would damage original content.
 * The provider is a mock that returns canned text. Nothing calls Gemini.
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { createChatHandler } from "../../server/src/routes/chat";
import type { AIProvider } from "../../server/src/services/aiProvider";

const doc: OmniDocument = {
  id: "doc-1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Tea", level: 1 },
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "m0", type: "concept", content: "Existing idea" },
  ],
  relationships: [],
  views: {},
};

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  message: "Tidy this up",
  document: structuredClone(doc),
  view: "text",
  history: [],
  ...over,
});

const out = (operations: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ reply: "Done.", operations, ...extra });
const del = (id: string) => ({ op: "deleteBlock", id });
const upd = (id: string, content: string) => ({ op: "updateBlock", id, changes: { content } });
// A conversion must cite the original text it comes from (V4).
const concept = (id: string, content: string) => ({ op: "addBlock", block: { id, type: "concept", content, sources: [{ blockId: "h1" }, { blockId: "p2" }] } });
const child = (id: string, from: string, to: string) => ({ op: "addRelationship", relationship: { id, sourceBlockId: from, targetBlockId: to, type: "parent-child" } });
const tree = [concept("n1", "Tea"), concept("n2", "Leaves"), child("nr1", "n1", "n2")];

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)]);
  return { provider: { generateJson } as unknown as AIProvider, generateJson, prompt: (n: number) => generateJson.mock.calls[n][0].prompt };
}

describe("original content is protected by the server", () => {
  it("rejects a conversion that adds concepts but deletes the original blocks, and tells the model why on the retry", async () => {
    const damaging = out([...tree, del("h1"), del("p1"), del("p2")], { intent: "convert", targetView: "mindmap" });
    const p = providerOf(damaging, damaging);

    const result = await runAssistant({ request: request({ view: "mindmap", message: "Convert this text into a mind map" }), provider: p.provider });

    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.generateJson).toHaveBeenCalledTimes(2);
    expect(p.prompt(1)).toMatch(/would change original content/);
    expect(p.prompt(1)).toMatch(/only add new blocks and relationships/);
  });

  it("accepts the corrected answer that only adds, with no warnings about original content", async () => {
    const damaging = out([...tree, del("p1")], { intent: "convert", targetView: "mindmap" });
    const additive = out(tree, { intent: "convert", targetView: "mindmap" });
    const p = providerOf(damaging, additive);

    const result = await runAssistant({ request: request({ view: "mindmap", message: "Convert this text into a mind map" }), provider: p.provider });

    expect(result).toMatchObject({ ok: true, intent: "convert", targetView: "mindmap", warnings: [] });
    if (result.ok) expect(result.changeSet.operations.every((op) => op.op === "addBlock" || op.op === "addRelationship")).toBe(true);
  });

  it("the model cannot avoid the rule by calling a conversion an edit", async () => {
    const sneaky = out([...tree, del("p1")], { intent: "edit", targetView: "mindmap" });
    const p = providerOf(sneaky, sneaky);
    const result = await runAssistant({ request: request({ view: "mindmap", message: "Make this a mind map" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.prompt(1)).toMatch(/would change original content/);
  });

  it("a Mind Map request cannot target Text, so it cannot edit original text", async () => {
    const edit = out([upd("p1", "Rewritten")], { intent: "edit", targetView: "text" });
    const p = providerOf(edit, edit);
    const result = await runAssistant({ request: request({ view: "mindmap", message: "Improve the ideas" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.prompt(1)).toMatch(/request allows only: mindmap/);
  });

  it("a Mind Map request may target Text only when the message names it", async () => {
    const ok = await runAssistant({
      request: request({ view: "mindmap", message: "Rewrite this in the text view" }),
      provider: providerOf(out([{ op: "addBlock", block: { id: "n9", type: "paragraph", content: "A summary." } }], { intent: "generate", targetView: "text" })).provider,
    });
    expect(ok).toMatchObject({ ok: true, targetView: "text" });
  });

  it("a Text request naming a mind map allows the mind map but still protects original text", async () => {
    const bad = out([...tree, del("p1")], { intent: "edit", targetView: "mindmap" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: request({ message: "Turn this into a mind map" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false });
    expect(p.prompt(1)).toMatch(/only add new blocks/);
    // Naming a mind map does not allow a flowchart.
    const flow = out(tree, { intent: "convert", targetView: "flowchart" });
    const q = providerOf(flow, flow);
    expect(await runAssistant({ request: request({ message: "Turn this into a mind map" }), provider: q.provider })).toMatchObject({ ok: false });
  });

  it("rejects a targetView the request does not allow, and accepts one the message names", async () => {
    const wrong = out(tree, { intent: "convert", targetView: "flowchart" });
    const p = providerOf(wrong, wrong);
    expect(await runAssistant({ request: request(), provider: p.provider })).toMatchObject({ ok: false, status: 502 });
    expect(p.prompt(1)).toMatch(/request allows only: text/);

    const named = providerOf(out(tree, { intent: "convert", targetView: "mindmap" }));
    const ok = await runAssistant({ request: request({ message: "Also give me a mind map of this" }), provider: named.provider });
    expect(ok).toMatchObject({ ok: true, targetView: "mindmap" });
  });

  it("a plain Text edit may rewrite or delete original text, and the response says so", async () => {
    const p = providerOf(out([upd("p1", "Tea is a hot drink."), del("p2")], { intent: "edit" }));
    const result = await runAssistant({ request: request({ message: "Reword the first paragraph and drop the second" }), provider: p.provider });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.targetView).toBe("text");
      expect(result.warnings.join(" ")).toMatch(/Rewrites 1 original text block/);
      expect(result.warnings.join(" ")).toMatch(/Deletes 1 original text block/);
    }
  });

  it("outside a Text edit, unselected original text cannot be rewritten, but selected text can", async () => {
    const message = "Tidy this and also build a mind map";
    const unselected = providerOf(out([upd("p1", "x")], { intent: "edit" }), out([upd("p1", "x")], { intent: "edit" }));
    expect(await runAssistant({ request: request({ message }), provider: unselected.provider })).toMatchObject({ ok: false, status: 502 });

    const selected = providerOf(out([upd("p1", "x")], { intent: "edit" }));
    const result = await runAssistant({ request: request({ message, selectedContext: { blockIds: ["p1"] } }), provider: selected.provider });
    expect(result.ok).toBe(true);
  });

  it("the document title is changed only by an edit of the Text itself", async () => {
    const rename = out([{ op: "setTitle", title: "Tea notes" }], { intent: "edit" });
    const inText = providerOf(rename);
    expect((await runAssistant({ request: request({ message: "Rename this document" }), provider: inText.provider })).ok).toBe(true);

    const inMap = providerOf(rename, rename);
    expect(await runAssistant({ request: request({ view: "mindmap", message: "Rename this" }), provider: inMap.provider })).toMatchObject({ ok: false });
  });

  it("changes to blocks that are not original text are not restricted", async () => {
    const p = providerOf(out([upd("m0", "Renamed idea")], { intent: "edit", targetView: "mindmap" }));
    const result = await runAssistant({ request: request({ view: "mindmap", message: "Rename the idea" }), provider: p.provider });
    expect(result.ok).toBe(true);
  });

  it("output that is not JSON or does not match the schema is rejected, never passed on", async () => {
    for (const bad of ["not json", "{}", JSON.stringify({ reply: "x", operations: "nope" })]) {
      const p = providerOf(bad, bad);
      expect(await runAssistant({ request: request(), provider: p.provider })).toMatchObject({ ok: false, status: 502 });
    }
  });
});

describe("each view owns its own kinds of block (V1)", () => {
  const para = (id: string) => ({ op: "addBlock", block: { id, type: "paragraph", content: "New text." } });

  it("rejects a Text answer that adds a concept, and tells the model why", async () => {
    const bad = out([concept("n1", "Idea")], { intent: "edit" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: request({ message: "Add something" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.prompt(1)).toMatch(/does not respect which view owns which content/);
    expect(p.prompt(1)).toMatch(/concept block belongs to the Mind Map view/);
  });

  it("accepts the corrected answer, a paragraph for the Text view", async () => {
    const p = providerOf(out([concept("n1", "Idea")], { intent: "edit" }), out([para("n1")], { intent: "edit" }));
    const result = await runAssistant({ request: request({ message: "Add something" }), provider: p.provider });
    expect(result.ok).toBe(true);
  });

  it("rejects a Mind Map answer that joins a concept to original text", async () => {
    const link = { op: "addRelationship", relationship: { id: "x1", sourceBlockId: "m0", targetBlockId: "p1", type: "related" } };
    const bad = out([link], { intent: "edit", targetView: "mindmap" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: request({ view: "mindmap", message: "Link the idea to the text" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.prompt(1)).toMatch(/must join two Mind Map blocks/);
  });

  it("rejects turning a paragraph into a concept", async () => {
    const retype = out([{ op: "updateBlock", id: "p1", changes: { type: "concept" } }], { intent: "edit" });
    const p = providerOf(retype, retype);
    expect(await runAssistant({ request: request({ message: "Make this a concept" }), provider: p.provider })).toMatchObject({ ok: false });
    expect(p.prompt(1)).toMatch(/cannot be turned into a concept block/);
  });
});

describe("the chat route reports what the server decided", () => {
  it("includes targetView, intent and warnings in the response", async () => {
    const p = providerOf(out([del("p2")], { intent: "edit" }));
    const handler = createChatHandler({ provider: p.provider, getApiKey: () => "k", maxPromptChars: 200000, now: () => 0, log: () => undefined });
    let body: unknown;
    const res = { status: () => res, json: (b: unknown) => ((body = b), res) };
    await handler({ body: request({ message: "Drop the second paragraph" }) } as never, res as never);
    expect(body).toMatchObject({ documentId: "doc-1", targetView: "text", intent: "edit", warnings: ["Deletes 1 original text block."] });
  });
});
