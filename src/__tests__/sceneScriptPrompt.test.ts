/**
 * kiroween-demo-readiness task 10.6: the default "Improve with AI" requests for a scene-based script.
 * Prompt rules (Grid one table per scene, character links, Yes/No decisions), the scene-structure hint,
 * the heading-source collapse that keeps the 8-source limit, the character-link review warning, and
 * the sandbox-only validation detail log. Canned provider, no network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { MAX_ORIGIN_REFS } from "@shared/document/schema";
import { buildChatPrompt, sceneStructure } from "../../server/src/services/assistantPrompt";
import { runAssistant, validationDetailEnabled, type PipelineLogEntry } from "../../server/src/services/assistantPipeline";
import { collapseHeadingSources, nameKey } from "../../server/src/services/extractionValidators";
import type { AIProvider } from "../../server/src/services/aiProvider";

const T0 = "2026-01-01T00:00:00.000Z";
const SCENES = [
  ["The Message", "Maya's dorm room", "11:30 p.m.", "Maya, Leo", "Maya receives a voice message from Nora."],
  ["The Locked Door", "Abandoned library entrance", "11:40 p.m.", "Maya, Leo, Dr. Vale", "Dr. Vale unlocks the basement door."],
  ["The Discovery", "Basement archive", "11:50 p.m.", "Maya, Leo, Nora, Dr. Vale", "Leo reads Vale's journal."],
  ["The Choice", "Archive control room", "11:58 p.m.", "Maya, Leo, Nora, Dr. Vale", "Maya reaches the emergency switch."],
  ["Ending A: Release", "Library courtyard", "Midnight", "Maya, Leo, Nora", "Maya pulls the switch and Nora is free."],
  ["Ending B: The Collection", "Basement archive", "Midnight", "Maya, Nora", "Maya leaves the switch and both are trapped."],
] as const;

function script(): OmniDocument {
  const blocks: OmniDocument["blocks"] = [
    { id: "intro", type: "paragraph", content: "A short mystery with two endings." },
    { id: "hc", type: "heading", content: "Characters" },
    { id: "pc", type: "paragraph", content: "Maya Chen is the older sister of Nora Chen. Leo Tan is Maya's close friend. Dr. Vale is Maya's former lecturer. Vale imprisons Nora." },
  ];
  SCENES.forEach(([title, loc, time, who, event], i) => {
    blocks.push({ id: `h${i + 1}`, type: "heading", content: `Scene ${i + 1} — ${title}` });
    blocks.push({ id: `p${i + 1}`, type: "paragraph", content: `Location: ${loc}\nTime: ${time}\nCharacters present: ${who}\n\n${event}` });
  });
  return { id: "script", title: "The Archive", schemaVersion: 1, createdAt: T0, updatedAt: T0, blocks, relationships: [], views: {} } as OmniDocument;
}
const request = (view: ChatRequest["view"], message: string, document: OmniDocument = script()): ChatRequest => ({ message, document, view, history: [] });

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)]);
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

/** A scene table as Gemini wrote it in the live run: heading AND paragraph cited for every scene. */
const sceneTable = (sources: Array<{ blockId: string }>) =>
  JSON.stringify({
    intent: "extract",
    targetView: "grid",
    tabular: true,
    reply: "I added a table of the six scenes.",
    operations: [{
      op: "addBlock",
      block: {
        id: "new-1",
        type: "table",
        content: {
          columns: ["Scene", "Time", "Location", "Main Event", "Next Scene or Ending"],
          rows: SCENES.map(([, loc, time, , event], i) => [`Scene ${i + 1}`, time, loc, event, i < 4 ? `Scene ${i + 2}` : i === 4 ? "Ending A" : "Ending B"]),
        },
        sources,
      },
    }],
  });
const both = SCENES.flatMap((_, i) => [{ blockId: `h${i + 1}` }, { blockId: `p${i + 1}` }]);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("prompt rules for the default Improve with AI requests", () => {
  const prompt = buildChatPrompt({ request: request("grid", "Extract a table from this document"), attempt: 1 });

  it("the Grid one-shot example adds no heading block (a Grid answer may not add one)", () => {
    const example = prompt.slice(prompt.indexOf("ONE-SHOT EXAMPLE (Grid view)"), prompt.indexOf("ONE-SHOT EXAMPLE (Mind Map view)"));
    expect(example).toContain('"type": "table"');
    expect(example).not.toContain('"type": "heading"');
  });

  it("asks for one table per scene, body paragraphs cited once, headers in the table and names instead of pronouns", () => {
    expect(prompt).toMatch(/Grid from a scene-based script/);
    expect(prompt).toMatch(/exactly ONE table with one row per scene/);
    expect(prompt).toMatch(/Cite each scene's body paragraph once/);
    expect(prompt).toMatch(/never add a heading or title block/);
    expect(prompt).toMatch(/"Vale's journal", not "his journal"/);
  });

  it("asks for labelled links between characters, checked for who did what", () => {
    expect(prompt).toMatch(/Mind Map of a story with characters/);
    expect(prompt).toMatch(/"related" relationship directly between the two character nodes/);
    expect(prompt).toMatch(/check who did what/);
  });

  it("asks for a short question with Yes and No branches on a yes-or-no decision", () => {
    expect(prompt).toMatch(/short question ending with "\?"/);
    expect(prompt).toMatch(/label its two branches exactly "Yes" and "No"/);
  });

  it("adds the scene structure for a scene script in a view request, and not for Text or other documents", () => {
    expect(prompt).toContain("SCENE STRUCTURE");
    expect(prompt).toContain("scene-based script with 6 scenes");
    expect(buildChatPrompt({ request: request("text", "Tidy this up"), attempt: 1 })).not.toContain("SCENE STRUCTURE");
    const plain = { ...script(), blocks: [{ id: "x", type: "heading", content: "Tea" }, { id: "y", type: "paragraph", content: "Green tea." }] } as OmniDocument;
    expect(buildChatPrompt({ request: request("grid", "Extract a table", plain), attempt: 1 })).not.toContain("SCENE STRUCTURE");
  });

  it("sceneStructure lists each scene's heading and the body blocks under it", () => {
    const s = sceneStructure(script());
    expect(s.map((x) => x.scene)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(s.map((x) => x.bodyBlockIds)).toEqual([["p1"], ["p2"], ["p3"], ["p4"], ["p5"], ["p6"]]);
  });
});

describe("table sources: heading plus body of one scene count once (8-source limit kept)", () => {
  it("collapseHeadingSources keeps the six paragraphs and drops the six headings", () => {
    const r = collapseHeadingSources(both, script());
    expect(r.kept.map((s) => s.blockId)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(r.headingTexts).toHaveLength(6);
  });

  it("keeps a heading that is cited alone, or with a quoted span, and drops exact duplicates", () => {
    const r = collapseHeadingSources([{ blockId: "h1" }, { blockId: "h2", spanText: "Scene 2" }, { blockId: "p2" }, { blockId: "p2" }], script());
    expect(r.kept).toEqual([{ blockId: "h1" }, { blockId: "h2", spanText: "Scene 2" }, { blockId: "p2" }]);
  });

  it("the live run's 12-source scene table is now accepted with 6 sources (it failed before)", async () => {
    const p = providerOf(sceneTable(both));
    const result = await runAssistant({ request: request("grid", "Extract a table from this document"), provider: p.provider });
    expect(p.generateJson).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const op = result.changeSet.operations[0] as { block: { origin: { refs: Array<{ blockId: string }> } } };
    expect(op.block.origin.refs.map((r) => r.blockId)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
  });

  it("the limit is unchanged: nine distinct body sources are still refused", async () => {
    const doc = script();
    doc.blocks.push(
      { id: "q1", type: "paragraph", content: "Extra one." },
      { id: "q2", type: "paragraph", content: "Extra two." },
      { id: "q3", type: "paragraph", content: "Extra three." },
    );
    const nine = ["p1", "p2", "p3", "p4", "p5", "p6", "q1", "q2", "q3"].map((blockId) => ({ blockId }));
    expect(nine.length).toBeGreaterThan(MAX_ORIGIN_REFS);
    const p = providerOf(sceneTable(nine));
    const result = await runAssistant({ request: request("grid", "Extract a table", doc), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.generateJson.mock.calls[1][0].prompt).toMatch(/cites 9 sources; the limit is 8/);
  });

  it("a Grid answer that adds a heading block is still refused", async () => {
    const withHeading = JSON.stringify({ ...JSON.parse(sceneTable(both.filter((s) => s.blockId.startsWith("p")))), operations: [{ op: "addBlock", block: { id: "new-0", type: "heading", content: "Scenes", level: 1 } }, ...JSON.parse(sceneTable([{ blockId: "p1" }])).operations] });
    const p = providerOf(withHeading);
    const result = await runAssistant({ request: request("grid", "Extract a table"), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
  });
});

describe("character links get a review warning when no paragraph supports them", () => {
  const map = (label: string, a: string, b: string, bSource = "pc") =>
    JSON.stringify({
      intent: "extract",
      targetView: "mindmap",
      reply: "A map of the characters.",
      operations: [
        { op: "addBlock", block: { id: "new-1", type: "concept", content: "Characters", sources: [{ blockId: "hc" }] } },
        { op: "addBlock", block: { id: "new-2", type: "concept", content: a, sources: [{ blockId: "pc" }] } },
        { op: "addBlock", block: { id: "new-3", type: "concept", content: b, sources: [{ blockId: bSource }] } },
        { op: "addRelationship", relationship: { id: "new-r1", sourceBlockId: "new-1", targetBlockId: "new-2", type: "parent-child" } },
        { op: "addRelationship", relationship: { id: "new-r2", sourceBlockId: "new-1", targetBlockId: "new-3", type: "parent-child" } },
        { op: "addRelationship", relationship: { id: "new-r3", sourceBlockId: "new-2", targetBlockId: "new-3", type: "related", label } },
      ],
    });

  it("no warning for a link the text states (Maya older sister of Nora)", async () => {
    const result = await runAssistant({ request: request("mindmap", "Make a mind map"), provider: providerOf(map("older sister of", "Maya Chen", "Nora Chen")).provider });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings.join(" ")).not.toMatch(/mentions both/);
  });

  it("a warning for a link no paragraph supports (Leo and a character named only elsewhere)", async () => {
    const doc = script();
    doc.blocks.push({ id: "px", type: "paragraph", content: "Omar Reyes runs the library cafe." });
    const result = await runAssistant({ request: request("mindmap", "Make a mind map", doc), provider: providerOf(map("rival of", "Leo Tan", "Omar Reyes", "px")).provider });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings.join(" ")).toMatch(/"Leo Tan" rival of "Omar Reyes": No paragraph of the text mentions both/);
  });

  it("nameKey uses the first name, or the surname after a title", () => {
    expect(nameKey("Maya Chen")).toBe("maya");
    expect(nameKey("Dr. Vale")).toBe("vale");
    expect(nameKey("Al")).toBeNull();
  });
});

describe("sandbox-only validation detail in the pipeline log", () => {
  const bad = JSON.stringify({ intent: "extract", targetView: "grid", reply: "x", operations: [{ op: "addBlock", block: { id: "new-1", type: "heading", content: "Scenes", level: 1 } }] });
  const logged = async () => {
    const entries: PipelineLogEntry[] = [];
    await runAssistant({ request: request("grid", "Extract a table"), provider: providerOf(bad).provider, log: (e) => entries.push(e) });
    return entries.filter((e) => e.stage === "output-validation");
  };

  it("is off by default and outside the sandbox", async () => {
    vi.stubEnv("OMNI_SANDBOX", "");
    vi.stubEnv("OMNI_LOG_VALIDATION_DETAIL", "1");
    expect(validationDetailEnabled()).toBe(false);
    expect((await logged()).every((e) => e.detail === undefined)).toBe(true);
  });

  it("carries the validation message in the sandbox with the opt-in", async () => {
    vi.stubEnv("OMNI_SANDBOX", "1");
    vi.stubEnv("OMNI_LOG_VALIDATION_DETAIL", "1");
    const entries = await logged();
    expect(entries).toHaveLength(2);
    expect(entries[0].detail).toMatch(/view/);
  });
});
