/**
 * kiroween-demo-readiness task 10.6 (local fixes after the live retest): the Grid of a scene script needs
 * "Main Event" and "Next Scene or Ending" columns built from the whole scene, and the Mind Map of a script
 * with a cast list lists every character with labelled links between them. The Midnight Archive script is
 * embedded verbatim; the failed live proposals are replayed through the real pipeline with a canned
 * provider (no network, no Gemini call).
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { MAX_ORIGIN_REFS } from "@shared/document/schema";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { castList, checkSceneTable, sceneDetails } from "../../server/src/services/sceneScript";
import type { AIProvider } from "../../server/src/services/aiProvider";

const T0 = "2026-01-01T00:00:00.000Z";
const q = (s: string) => `\u201C${s}\u201D`;

const CAST_LINES = [
  "Maya Chen: A university student searching for her missing younger sister, Nora.",
  "Leo Tan: Maya's close friend, who helps her investigate.",
  "Nora Chen: Maya's younger sister, trapped inside a supernatural archive.",
  "Dr. Vale: Maya's former lecturer and the archive's keeper. He imprisoned Nora after she discovered his secret.",
];
const SCENE_BODIES = [
  `Location: Maya's dorm room\nTime: Halloween, 11:30 p.m.\nCharacters present: Maya, Leo\n\nMaya receives a voice message from Nora, who disappeared one year earlier.\n\nNORA, through the phone: ${q("I'm beneath the old library. Come before midnight. Don't trust Vale.")}\n\nLeo recognises a bell ringing in the recording. It belongs to the university's abandoned library.\n\nLEO: ${q("If this is real, you're not going alone.")}\n\nMaya and Leo leave for the library.`,
  `Location: Abandoned library entrance\nTime: 11:40 p.m.\nCharacters present: Maya, Leo, Dr. Vale\n\nDr. Vale is waiting beside a locked basement door.\n\nVALE: ${q("Your sister is alive. Help me repair the archive, and I'll bring her back.")}\n\nMaya hides the warning in Nora's message. She pretends to trust him.\n\nVale unlocks the door and leads them downstairs.`,
  `Location: Basement archive\nTime: 11:50 p.m.\nCharacters present: Maya, Leo, Nora, Dr. Vale\n\nBehind a wall of glass, Maya sees Nora. The archive has trapped her between the living world and its collection of memories.\n\nWhile Vale prepares a ritual, Leo finds his journal. It reveals that Vale imprisoned Nora because she discovered he was stealing students' memories.\n\nLEO, whispering: ${q("He doesn't want us to repair it. He needs another prisoner.")}\n\nNora points towards a red emergency switch.\n\nNORA: ${q("That will release me. But the archive will burn.")}`,
  `Location: Archive control room\nTime: 11:58 p.m.\nCharacters present: Maya, Leo, Nora, Dr. Vale\n\nVale discovers that Leo has read the journal.\n\nVALE: ${q("Destroy this place and every memory inside it disappears.")}\n\nMaya reaches the emergency switch. Leo holds the door against Vale.\n\nMaya must choose:\n\nPull the switch: Continue to Scene 5.\nLeave the switch untouched: Continue to Scene 6.\n\nScenes 5 and 6 are mutually exclusive alternate endings.`,
  `Location: Archive, then library courtyard\nTime: Midnight\nCharacters present: Maya, Leo, Nora, Dr. Vale\n\nMaya pulls the switch. The glass breaks and Nora falls into her arms.\n\nLeo guides the sisters upstairs. Vale stays behind, trying to protect his collection as the archive burns.\n\nOutside, Nora watches the library clock strike twelve.\n\nNORA: ${q("You came back for me.")}\n\nMAYA: ${q("Always.")}\n\nMaya, Nora and Leo escape. The archive is destroyed. Vale's fate is unknown.`,
  `Location: Basement archive\nTime: Midnight\nCharacters present: Maya, Leo, Nora, Dr. Vale\n\nMaya lowers her hand, unwilling to destroy the stolen memories.\n\nThe clock strikes twelve. The emergency switch goes dark. Vale activates the ritual, trapping Maya beside Nora.\n\nLeo escapes upstairs carrying Vale's journal.\n\nLEO: ${q("I'll find another way.")}\n\nMaya and Nora remain imprisoned. The archive survives, and Leo leaves with evidence of Vale's crimes.`,
];
const HEADINGS = ["Scene 1 \u2014 The Message", "Scene 2 \u2014 The Locked Door", "Scene 3 \u2014 The Discovery", "Scene 4 \u2014 The Choice", "Scene 5 \u2014 Ending A: Release", "Scene 6 \u2014 Ending B: The Collection"];

function midnight(): OmniDocument {
  const blocks: OmniDocument["blocks"] = [
    { id: "premise", type: "paragraph", content: "A short supernatural mystery with two alternate endings." },
    { id: "section-0", type: "heading", content: "Characters", level: 2 },
    { id: "script-0", type: "paragraph", content: CAST_LINES.join("\n") },
  ];
  HEADINGS.forEach((h, i) => {
    blocks.push({ id: `section-${i + 1}`, type: "heading", content: h, level: 2 });
    blocks.push({ id: `script-${i + 1}`, type: "paragraph", content: SCENE_BODIES[i] });
  });
  return { id: "midnight", title: "The Midnight Archive", schemaVersion: 1, createdAt: T0, updatedAt: T0, blocks, relationships: [], views: {} } as OmniDocument;
}
function ordinary(): OmniDocument {
  return {
    id: "tea",
    title: "Tea",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "h1", type: "heading", content: "Brewing", level: 2 },
      { id: "p1", type: "paragraph", content: "Boil the water. Steep for three minutes." },
      { id: "h2", type: "heading", content: "Serving", level: 2 },
      { id: "p2", type: "paragraph", content: "Pour into a warm cup." },
    ],
    relationships: [],
    views: {},
  } as OmniDocument;
}
const request = (view: ChatRequest["view"], message: string, document: OmniDocument = midnight()): ChatRequest => ({ message, document, view, history: [] });
function providerOf(...outputs: string[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)]);
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

// --- the failed live Grid (r10-grid-proposal): 5 columns, each summary only the opening paragraph ---------
const failedGridRows = [
  ["Scene 1", "Maya's dorm room", "Halloween, 11:30 p.m.", "Maya, Leo", "Maya receives a voice message from Nora, who disappeared one year earlier."],
  ["Scene 2", "Abandoned library entrance", "11:40 p.m.", "Maya, Leo, Dr. Vale", "Dr. Vale is waiting beside a locked basement door."],
  ["Scene 3", "Basement archive", "11:50 p.m.", "Maya, Leo, Nora, Dr. Vale", "Behind a wall of glass, Maya sees Nora. The archive has trapped her between the living world and its collection of memories."],
  ["Scene 4", "Archive control room", "11:58 p.m.", "Maya, Leo, Nora, Dr. Vale", "Vale discovers that Leo has read the journal."],
  ["Scene 5", "Archive, then library courtyard", "Midnight", "Maya, Leo, Nora, Dr. Vale", "Maya pulls the switch. The glass breaks and Nora falls into her arms."],
  ["Scene 6", "Basement archive", "Midnight", "Maya, Leo, Nora, Dr. Vale", "Maya lowers her hand, unwilling to destroy the stolen memories."],
];
const gridAnswer = (columns: string[], rows: string[][]) =>
  JSON.stringify({
    intent: "extract",
    targetView: "grid",
    tabular: true,
    reply: "I added a table with one row for each scene.",
    operations: [{ op: "addBlock", block: { id: "new-1", type: "table", content: { columns, rows }, sources: [1, 2, 3, 4, 5, 6].map((i) => ({ blockId: `script-${i}` })) } }],
  });
const failedGrid = gridAnswer(["Scene", "Location", "Time", "Characters", "Summary"], failedGridRows);

// A corrected table: Main Event built from the whole scene, Next Scene or Ending in the last column.
const goodGridRows = [
  ["Scene 1", "Halloween, 11:30 p.m.", "Maya's dorm room", "Maya, Leo", "Maya receives a voice message from Nora; Leo recognises the library bell and they leave for the library.", "Scene 2"],
  ["Scene 2", "11:40 p.m.", "Abandoned library entrance", "Maya, Leo, Dr. Vale", "Vale offers to bring Nora back; Maya hides Nora's warning and pretends to trust him; Vale unlocks the door.", "Scene 3"],
  ["Scene 3", "11:50 p.m.", "Basement archive", "Maya, Leo, Nora, Dr. Vale", "Maya sees Nora behind glass; Leo finds Vale's journal showing Vale imprisoned Nora; Nora points to the emergency switch.", "Scene 4"],
  ["Scene 4", "11:58 p.m.", "Archive control room", "Maya, Leo, Nora, Dr. Vale", "Vale learns Leo read the journal; Maya reaches the emergency switch and must choose.", "Scene 5 or Scene 6"],
  ["Scene 5", "Midnight", "Archive, then library courtyard", "Maya, Leo, Nora, Dr. Vale", "Maya pulls the switch and frees Nora; the archive burns and Maya, Nora and Leo escape.", "Ending A"],
  ["Scene 6", "Midnight", "Basement archive", "Maya, Leo, Nora, Dr. Vale", "Maya lowers her hand; Vale traps Maya beside Nora and Leo leaves with the journal.", "Ending B"],
];
const goodGridColumns = ["Scene", "Time", "Location", "Characters", "Main Event", "Next Scene or Ending"];

// --- the failed live Mind Map (r10-mm-proposal): no Nora node, no character links, scenes as branches ---------
type Node = { id: string; label: string; source: Record<string, string> };
const castSource = (i: number) => ({ blockId: "script-0", spanText: CAST_LINES[i] });
const mapAnswer = (nodes: Node[], rels: Array<{ from: string; to: string; type: "parent-child" | "related"; label?: string }>) =>
  JSON.stringify({
    intent: "extract",
    targetView: "mindmap",
    reply: "A map of the characters.",
    operations: [
      ...nodes.map((n) => ({ op: "addBlock", block: { id: n.id, type: "concept", content: n.label, sources: [n.source] } })),
      ...rels.map((r, i) => ({ op: "addRelationship", relationship: { id: `new-r${i + 1}`, sourceBlockId: r.from, targetBlockId: r.to, type: r.type, ...(r.label ? { label: r.label } : {}) } })),
    ],
  });
const failedMap = mapAnswer(
  [
    { id: "n0", label: "Characters", source: { blockId: "section-0" } },
    { id: "n1", label: "Maya Chen searching for Nora", source: castSource(0) },
    { id: "n2", label: "Leo Tan investigating", source: castSource(1) },
    { id: "n3", label: "Dr. Vale archive keeper", source: castSource(3) },
    { id: "n4", label: "Scene 1 The Message", source: { blockId: "section-1" } },
    { id: "n5", label: "Voice message from Nora", source: { blockId: "script-1", spanText: "Maya receives a voice message from Nora" } },
  ],
  [
    { from: "n0", to: "n1", type: "parent-child" },
    { from: "n0", to: "n2", type: "parent-child" },
    { from: "n0", to: "n3", type: "parent-child" },
    { from: "n0", to: "n4", type: "parent-child" },
    { from: "n4", to: "n5", type: "parent-child" },
  ],
);
const goodMapNodes: Node[] = [
  { id: "n0", label: "Characters", source: { blockId: "section-0" } },
  { id: "n1", label: "Maya Chen, university student", source: castSource(0) },
  { id: "n2", label: "Leo Tan, Maya's close friend", source: castSource(1) },
  { id: "n3", label: "Nora Chen, trapped younger sister", source: castSource(2) },
  { id: "n4", label: "Dr. Vale, archive keeper", source: castSource(3) },
];
const goodMapRels = [
  { from: "n0", to: "n1", type: "parent-child" as const },
  { from: "n0", to: "n2", type: "parent-child" as const },
  { from: "n0", to: "n3", type: "parent-child" as const },
  { from: "n0", to: "n4", type: "parent-child" as const },
  { from: "n1", to: "n3", type: "related" as const, label: "older sister of" },
  { from: "n2", to: "n1", type: "related" as const, label: "close friend of" },
  { from: "n4", to: "n3", type: "related" as const, label: "imprisons" },
];

describe("scene details of the Midnight Archive script", () => {
  const scenes = sceneDetails(midnight());

  it("reads six scenes with their whole text, fields and next step", () => {
    expect(scenes.map((s) => s.scene)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(scenes[0]).toMatchObject({ time: "Halloween, 11:30 p.m.", location: "Maya's dorm room", characters: "Maya, Leo", next: "Scene 2" });
    expect(scenes[2].paragraphs.join(" ")).toContain("Leo finds his journal");
  });

  it("Scene 4 leads to both Scene 5 and Scene 6; Scenes 5 and 6 are terminal endings", () => {
    expect(scenes[3].leadsTo).toEqual([5, 6]);
    expect(scenes[3].next).toBe("Scene 5 or Scene 6");
    expect(scenes[3].transitions.map((t) => [t.label, t.toScene])).toEqual([["Pull the switch", 5], ["Leave the switch untouched", 6]]);
    expect(scenes.map((s) => s.terminal)).toEqual([false, false, false, false, true, true]);
    expect(scenes[4].next).toBe("Ending A");
    expect(scenes[5].next).toBe("Ending B");
  });
});

describe("Grid prompt for a scene script", () => {
  const prompt = buildChatPrompt({ request: request("grid", "Improve this view with AI"), attempt: 1 });

  it("requires the Main Event and Next Scene or Ending columns, built from the whole scene", () => {
    expect(prompt).toContain(`"Main Event", "Next Scene or Ending"`);
    expect(prompt).toMatch(/built from the WHOLE scene/);
    expect(prompt).toMatch(/not from its first paragraph/);
    expect(prompt).toContain(`"Scene 5 or Scene 6"`);
  });

  it("shows each scene's whole text and transitions: Scene 3's journal, Scene 4 to Scenes 5 and 6, endings terminal", () => {
    expect(prompt).toContain("Leo finds his journal");
    const data = JSON.parse(prompt.slice(prompt.indexOf("[\n  {\n    \"scene\": 1"), prompt.indexOf("\nGrid rules for this script"))) as Array<{ scene: number; choices?: Array<{ toScene: number }>; ending: boolean; next: string }>;
    expect(data[3].choices?.map((c) => c.toScene)).toEqual([5, 6]);
    expect(data.map((d) => d.ending)).toEqual([false, false, false, false, true, true]);
  });

  it("keeps one body block per scene and the 8-source limit", () => {
    expect(prompt).toContain("Cite each scene's body block (bodyBlockIds) once and never a heading: 6 sources, and the limit is 8.");
    expect(MAX_ORIGIN_REFS).toBe(8);
  });
});

describe("failed live Grid proposal, replayed", () => {
  it("is flagged by the table check: the Main Event and Next Scene or Ending columns are missing", () => {
    const r = checkSceneTable({ columns: ["Scene", "Location", "Time", "Characters", "Summary"], rows: failedGridRows }, sceneDetails(midnight()));
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/no "Main Event" and "Next Scene or Ending" column/);
  });

  it("is refused by the pipeline, and the retry prompt names the missing columns", async () => {
    const p = providerOf(failedGrid);
    const result = await runAssistant({ request: request("grid", "Improve this view with AI"), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.generateJson).toHaveBeenCalledTimes(2);
    expect(p.generateJson.mock.calls[1][0].prompt).toMatch(/no "Main Event" and "Next Scene or Ending" column/);
  });

  it("opening-only summaries are flagged when the columns exist, and a missing next target is flagged", () => {
    const rows = failedGridRows.map((r, i) => [r[0], r[2], r[1], r[3], r[4], i === 3 ? "Scene 5" : i < 4 ? `Scene ${i + 2}` : "Ending"]);
    const r = checkSceneTable({ columns: goodGridColumns, rows }, sceneDetails(midnight()));
    expect(r.errors).toEqual([]);
    expect(r.warnings.filter((w) => /repeats only the scene's opening/.test(w)).length).toBeGreaterThanOrEqual(4);
    expect(r.warnings.some((w) => /Scene 4: the "Next Scene or Ending" cell should lead to Scene 6/.test(w))).toBe(true);
  });

  it("a corrected table passes with no warning about the new rules, inside the 8-source limit", async () => {
    const p = providerOf(gridAnswer(goodGridColumns, goodGridRows));
    const result = await runAssistant({ request: request("grid", "Improve this view with AI"), provider: p.provider });
    expect(p.generateJson).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const op = result.changeSet.operations[0] as { block: { origin: { refs: unknown[] } } };
    expect(op.block.origin.refs).toHaveLength(6);
    expect(op.block.origin.refs.length).toBeLessThanOrEqual(MAX_ORIGIN_REFS);
    expect(result.warnings.filter((w) => /opening paragraph|Next Scene or Ending|rows for/.test(w))).toEqual([]);
  });

  it("a Next cell may name the ending by its heading words, which the table does not cite", async () => {
    const doc = midnight();
    doc.blocks = doc.blocks.map((b) => (b.id === "section-6" ? { ...b, content: "Scene 6 \u2014 Ending B: Epilogue Redux" } : b));
    const rows = goodGridRows.map((r, i) => (i === 5 ? [...r.slice(0, 5), "Ending B: Epilogue Redux"] : r));
    const result = await runAssistant({ request: request("grid", "Improve this view with AI", doc), provider: providerOf(gridAnswer(goodGridColumns, rows)).provider });
    expect(result.ok).toBe(true);
  });

  it("a table of the characters in a scene script is not held to the scene columns", async () => {
    const answer = JSON.stringify({
      intent: "extract",
      targetView: "grid",
      tabular: true,
      reply: "A table of the characters.",
      operations: [{ op: "addBlock", block: { id: "new-1", type: "table", content: { columns: ["Name", "Role"], rows: [["Maya Chen", "University student"], ["Leo Tan", "Maya's close friend"]] }, sources: [{ blockId: "script-0" }] } }],
    });
    const result = await runAssistant({ request: request("grid", "Table of the characters"), provider: providerOf(answer).provider });
    expect(result.ok).toBe(true);
  });
});

describe("Mind Map prompt: cast mode", () => {
  it("a script with a cast list gets the cast-focused prompt listing all four characters", () => {
    const cast = castList(midnight());
    expect(cast.map((c) => c.name)).toEqual(["Maya Chen", "Leo Tan", "Nora Chen", "Dr. Vale"]);
    const prompt = buildChatPrompt({ request: request("mindmap", "Improve this view with AI"), attempt: 1 });
    expect(prompt).toContain("CAST LIST");
    expect(prompt).toContain("CAST MODE");
    for (const name of ["Maya Chen", "Leo Tan", "Nora Chen", "Dr. Vale"]) expect(prompt).toContain(name);
    expect(prompt).toMatch(/one child concept for EVERY listed character: Maya Chen, Leo Tan, Nora Chen, Dr\. Vale/);
    expect(prompt).toMatch(/Do not add the scenes, scene headings, the premise or the plot as branches/);
    expect(prompt).not.toContain("Mind Map from a document that has headings or sections");
  });

  it("an ordinary heading-based document still gets the general prompt", () => {
    const prompt = buildChatPrompt({ request: request("mindmap", "Make a mind map", ordinary()), attempt: 1 });
    expect(prompt).not.toContain("CAST LIST");
    expect(prompt).not.toContain("CAST MODE");
    expect(prompt).toContain("Mind Map from a document that has headings or sections");
  });

  it("the Text view and update requests do not get the cast section", () => {
    expect(buildChatPrompt({ request: request("text", "Tidy this up"), attempt: 1 })).not.toContain("CAST LIST");
  });
});

describe("failed live Mind Map proposal, replayed", () => {
  it("is refused by the pipeline: Nora is missing and the retry prompt says so; no character links; scenes as branches", async () => {
    const p = providerOf(failedMap);
    const result = await runAssistant({ request: request("mindmap", "Improve this view with AI"), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.generateJson).toHaveBeenCalledTimes(2);
    const retry = p.generateJson.mock.calls[1][0].prompt;
    expect(retry).toMatch(/Missing: Nora Chen\./);
    expect(retry).toMatch(/no labelled link between two characters/);
    expect(retry).toMatch(/Do not add the scenes as branches/);
  });

  it("a corrected map with every character and labelled links is accepted", async () => {
    const p = providerOf(mapAnswer(goodMapNodes, goodMapRels));
    const result = await runAssistant({ request: request("mindmap", "Improve this view with AI"), provider: p.provider });
    expect(p.generateJson).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
  });

  it("the links check applies only when the cast lines state relations, and a scene-focused request is not held to the cast", async () => {
    const noLinks = mapAnswer(goodMapNodes, goodMapRels.filter((r) => r.type === "parent-child"));
    const bad = await runAssistant({ request: request("mindmap", "Improve this view with AI"), provider: providerOf(noLinks).provider });
    expect(bad).toMatchObject({ ok: false });

    const doc = midnight();
    doc.blocks = doc.blocks.map((b) => (b.id === "script-0" ? { ...b, content: "Maya Chen: A student.\nLeo Tan: A friend." } : b));
    const second = mapAnswer(
      [{ id: "n0", label: "Characters", source: { blockId: "section-0" } }, { id: "n1", label: "Maya Chen, student", source: { blockId: "script-0", spanText: "Maya Chen: A student." } }, { id: "n2", label: "Leo Tan, friend", source: { blockId: "script-0", spanText: "Leo Tan: A friend." } }],
      [{ from: "n0", to: "n1", type: "parent-child" }, { from: "n0", to: "n2", type: "parent-child" }],
    );
    const ok = await runAssistant({ request: request("mindmap", "Improve this view with AI", doc), provider: providerOf(second).provider });
    expect(ok.ok).toBe(true);

    const scenesMap = mapAnswer(
      [{ id: "n0", label: "Supernatural mystery", source: { blockId: "premise" } }, { id: "n1", label: "Scene 1 The Message", source: { blockId: "section-1" } }],
      [{ from: "n0", to: "n1", type: "parent-child" }],
    );
    const plot = await runAssistant({ request: request("mindmap", "Map the scenes of the plot"), provider: providerOf(scenesMap).provider });
    expect(plot.ok).toBe(true);
  });
});
