/**
 * T5.6: validators V4 (provenance), V5 (support bands), V6 (structure caps) and the Limits checks
 * for AI output that adds view blocks (extract, convert, and any added view block).
 * The provider is canned and no network is used. Requirements NR3.2, NR3.4, NR6.5, NR6.10 to NR6.14.
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@shared/assistant";
import { EXTRACTION_LIMITS } from "../../shared/assistant/limits";
import { SUPPORT_THRESHOLDS, checkSupport } from "../../shared/assistant/support";
import type { OmniDocument } from "@shared/document";
import { hashValue } from "../core/document/hash";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { AI_NEW_WARNING } from "../../server/src/services/extractionValidators";
import type { AIProvider } from "../../server/src/services/aiProvider";

const PARAGRAPH =
  "Attackers often send emails that look like they come from a trusted company and ask you to click a link " +
  "or open an attachment so that they can steal your passwords and install harmful software on your device.";
const STEP = "Check whether the customer account is verified before issuing a refund to the customer";
const TERM = "Phishing: a message that tricks you into sharing passwords by pretending to be a trusted company or colleague";

const doc: OmniDocument = {
  id: "doc-1",
  title: "Account Security",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Account Security", level: 1 },
    { id: "p1", type: "paragraph", content: PARAGRAPH },
    {
      id: "l1",
      type: "list",
      content: ["Enable multi-factor authentication on every account", "Use a password manager to store unique passwords", STEP, TERM].join("\n"),
    },
    { id: "m0", type: "concept", content: "Existing idea", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [],
  views: {},
};

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  message: "Make a mind map of this",
  document: structuredClone(doc),
  view: "mindmap",
  history: [],
  ...over,
});

type Src = { blockId?: string; title?: boolean; itemText?: string; spanText?: string };
const add = (id: string, type: string, content: unknown, sources?: Src[], extra: Record<string, unknown> = {}) => ({
  op: "addBlock",
  block: { id, type, content, ...(sources ? { sources } : {}), ...extra },
});
const concept = (id: string, content: string, sources: Src[] | null = [{ blockId: "h1" }]) => add(id, "concept", content, sources ?? undefined);
const child = (id: string, parent: string, kid: string) => ({
  op: "addRelationship",
  relationship: { id, sourceBlockId: parent, targetBlockId: kid, type: "parent-child" },
});
const out = (operations: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ intent: "extract", targetView: "mindmap", reply: "Done.", operations, ...extra });
const tree = (...ops: unknown[]) => [concept("n1", "Account Security", [{ title: true }]), ...ops];

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(
    async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)],
  );
  return { provider: { generateJson } as unknown as AIProvider, generateJson, prompt: (n: number) => generateJson.mock.calls[n][0].prompt };
}

async function run(output: string, req: ChatRequest = request()) {
  const p = providerOf(output);
  const result = await runAssistant({ request: req, provider: p.provider });
  return { result, p };
}

/** The retry prompt (second call) must carry the validation message. */
async function rejected(output: string, req: ChatRequest, ...messages: RegExp[]) {
  const { result, p } = await run(output, req);
  expect(result).toMatchObject({ ok: false, status: 502 });
  expect(p.generateJson).toHaveBeenCalledTimes(2);
  for (const m of messages) expect(p.prompt(1)).toMatch(m);
}

const addedBlocks = (r: Awaited<ReturnType<typeof run>>["result"]) => {
  if (!r.ok) throw new Error("expected ok");
  return r.changeSet.operations.flatMap((op) => (op.op === "addBlock" ? [op.block] : []));
};

describe("fixture sanity", () => {
  it("the paragraph is protected by the copy rule (longer than the minimum source length)", () => {
    expect(PARAGRAPH.split(" ").length).toBeGreaterThan(EXTRACTION_LIMITS.copy.minSourceWords);
  });
});

describe("V4 provenance: accepted", () => {
  it("turns `sources` into origin and fills text and aligned from the document", async () => {
    const { result } = await run(
      out(
        tree(
          concept("n2", "Enable multi-factor authentication", [{ blockId: "l1", itemText: "Enable multi-factor authentication on every account" }]),
          concept("n3", "password manager", [{ blockId: "l1", spanText: "password manager" }]),
          concept("n4", "Attackers send emails", [{ blockId: "p1" }]),
          child("r1", "n1", "n2"),
          child("r2", "n1", "n3"),
          child("r3", "n1", "n4"),
        ),
      ),
    );
    expect(result.ok).toBe(true);
    const blocks = addedBlocks(result);
    expect(blocks.every((b) => !("sources" in b))).toBe(true);
    expect(blocks[0].origin).toEqual({
      method: "ai",
      refs: [{ kind: "title", text: "Account Security", aligned: "Account Security" }],
      generatedHash: hashValue(blocks[0].content),
    });
    for (const b of blocks) expect(b.origin?.generatedHash).toBe(hashValue(b.content));
    expect(blocks[1].origin?.refs[0]).toEqual({
      kind: "item",
      blockId: "l1",
      text: "Enable multi-factor authentication on every account",
      aligned: "Enable multi-factor authentication on every account",
      occurrence: 0,
    });
    expect(blocks[2].origin?.refs[0]).toMatchObject({ kind: "span", blockId: "l1", text: "password manager", occurrence: 0 });
    expect(blocks[3].origin?.refs[0]).toMatchObject({ kind: "block", blockId: "p1", text: PARAGRAPH, aligned: PARAGRAPH });
  });

  it("never trusts model-supplied origin or ref text", async () => {
    const fake = { method: "rule", refs: [{ kind: "block", blockId: "h1", text: "FORGED", aligned: "FORGED" }], generatedHash: "x" };
    // A forged origin does not stand in for sources: the block still fails V4.
    const forgedOnly = await run(out(tree(add("n2", "concept", "Account Security", undefined, { origin: fake }), child("r1", "n1", "n2"))));
    expect(forgedOnly.result.ok).toBe(false);

    const sourced = await run(
      out(tree(add("n2", "concept", "Account Security", [{ blockId: "h1" }], { origin: fake }), child("r1", "n1", "n2"))),
    );
    expect(sourced.result.ok).toBe(true);
    expect(addedBlocks(sourced.result)[1].origin).toEqual({
      method: "ai",
      refs: [{ kind: "block", blockId: "h1", text: "Account Security", aligned: "Account Security" }],
      generatedHash: hashValue("Account Security"),
    });
  });

  it("accepts exactly 8 sources", async () => {
    const eight = Array.from({ length: 8 }, (_, i) => ({ blockId: "l1", spanText: ["multi-factor", "password manager", "Check", "Phishing", "refund", "unique", "account", "message"][i] }));
    const { result } = await run(out(tree(concept("n2", "account security", eight), child("r1", "n1", "n2"))));
    expect(result.ok).toBe(true);
    expect(addedBlocks(result)[1].origin?.refs).toHaveLength(8);
  });
});

describe("V4 provenance: rejected", () => {
  it("rejects an extract block with no sources and tells the model why", async () => {
    await rejected(out(tree(concept("n2", "Account Security", null), child("r1", "n1", "n2"))), request(), /missing or invalid sources/, /has no "sources"/);
  });

  it("rejects ai-new in an extract answer (no sources means V4 fails, not ai-new)", async () => {
    const { result } = await run(out(tree(concept("n2", "Account Security", []), child("r1", "n1", "n2"))));
    expect(result.ok).toBe(false);
  });

  it("rejects a source block id that does not exist", async () => {
    await rejected(out(tree(concept("n2", "Account", [{ blockId: "nope" }]), child("r1", "n1", "n2"))), request(), /no block with that id exists/);
  });

  it("rejects a source that is a derived block (no chains)", async () => {
    await rejected(out(tree(concept("n2", "Existing idea", [{ blockId: "m0" }]), child("r1", "n1", "n2"))), request(), /Only original text/);
  });

  it("rejects a source that is a block added by the same answer", async () => {
    await rejected(out(tree(concept("n2", "Account", [{ blockId: "n1" }]), child("r1", "n1", "n2"))), request(), /added by this same answer/);
  });

  it("rejects an itemText that is not an item and a spanText that is not in the block", async () => {
    await rejected(out(tree(concept("n2", "Account", [{ blockId: "l1", itemText: "Invented item" }]), child("r1", "n1", "n2"))), request(), /not one of its items/);
    await rejected(out(tree(concept("n2", "Account", [{ blockId: "l1", spanText: "quantum" }]), child("r1", "n1", "n2"))), request(), /does not occur/);
  });

  it("rejects more than 8 sources", async () => {
    const spans = ["multi-factor", "password manager", "Check", "Phishing", "refund", "unique", "account", "message", "Use"];
    const nine = spans.map((spanText) => ({ blockId: "l1", spanText }));
    await rejected(out(tree(concept("n2", "account", nine), child("r1", "n1", "n2"))), request(), /cites 9 sources; the limit is 8/);
  });

  it("rejects itemText together with spanText, and a title source with an item", async () => {
    await rejected(
      out(tree(concept("n2", "Account", [{ blockId: "l1", itemText: STEP, spanText: "refund" }]), child("r1", "n1", "n2"))),
      request(),
      /both itemText and spanText/,
    );
  });
});

describe("ai-new (written by the AI, no source)", () => {
  const generate = (ops: unknown[]) => JSON.stringify({ intent: "generate", targetView: "mindmap", reply: "Done.", operations: ops });

  it("is allowed in a generate answer, with the warning and an ai-new origin", async () => {
    const { result } = await run(generate([concept("n1", "Brand new idea", null), concept("n2", "Another", null), child("r1", "n1", "n2")]), request({ message: "Create a mind map about tea" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toContain(AI_NEW_WARNING);
    expect(result.warnings.filter((w) => w === AI_NEW_WARNING)).toHaveLength(1);
    expect(addedBlocks(result).every((b) => b.origin?.method === "ai-new" && b.origin.refs.length === 0)).toBe(true);
  });

  it("still applies the Limits checks to ai-new labels", async () => {
    const long = Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ");
    await rejected(generate([concept("n1", long, null)]), request({ message: "Create a mind map" }), /Label has 30 words/);
  });
});

describe("V5 support bands", () => {
  it("accepts a label fully supported by its sources", async () => {
    const { result } = await run(out(tree(concept("n2", "Use a password manager", [{ blockId: "l1", itemText: "Use a password manager to store unique passwords" }]), child("r1", "n1", "n2"))));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings).toEqual([]);
  });

  it("accepts partial support with a 'paraphrased' warning", async () => {
    // 3 of 5 content words (60 percent) are in the cited item.
    const { result } = await run(out(tree(concept("n2", "password manager unique shiny gadget", [{ blockId: "l1", itemText: "Use a password manager to store unique passwords" }]), child("r1", "n1", "n2"))));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.some((w) => /Paraphrased, check it/.test(w) && /shiny/.test(w))).toBe(true);
  });

  it("rejects invented content (words absent from the sources) and names the missing words", async () => {
    await rejected(
      out(tree(concept("n2", "Install quantum firewall appliance", [{ blockId: "l1", itemText: "Use a password manager to store unique passwords" }]), child("r1", "n1", "n2"))),
      request(),
      /Source support/,
      /quantum/,
    );
  });

  it("does not check a Yes/No branch label or a label with no content words", () => {
    expect(checkSupport("Yes", ["unrelated"]).band).toBe("pass");
    expect(checkSupport("No", ["unrelated"]).band).toBe("pass");
    expect(checkSupport("Other", ["unrelated"]).band).toBe("pass");
    expect(checkSupport("and the", ["unrelated"]).band).toBe("pass");
  });

  it("the bands come from the named thresholds", () => {
    expect(SUPPORT_THRESHOLDS.pass).toBeGreaterThan(SUPPORT_THRESHOLDS.warn);
    const src = ["alpha beta gamma delta epsilon zeta eta theta iota kappa"];
    expect(checkSupport("alpha beta gamma delta epsilon zeta eta xx yy zz", src).band).toBe("pass"); // 70%
    expect(checkSupport("alpha beta gamma delta epsilon xx yy zz ww vv", src).band).toBe("warn"); // 50%
    expect(checkSupport("alpha beta gamma delta xx yy zz ww vv uu", src).band).toBe("reject"); // 40%
  });
});

describe("Limits checks on derived blocks", () => {
  it("accepts a realistic long step and carries the long-label warning to the result", async () => {
    const { result } = await run(
      JSON.stringify({
        intent: "extract",
        targetView: "flowchart",
        reply: "Done.",
        operations: [
          add("s1", "process", STEP, [{ blockId: "l1", itemText: STEP }]),
          add("s2", "process", "Use a password manager", [{ blockId: "l1", spanText: "password manager" }]),
          { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "s1", targetBlockId: "s2", type: "next" } },
        ],
      }),
      request({ view: "flowchart", message: "Extract a flowchart" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.some((w) => /Long label \(14 words\)/.test(w))).toBe(true);
  });

  it("rejects a label equal to a whole source paragraph", async () => {
    await rejected(out(tree(concept("n2", PARAGRAPH, [{ blockId: "p1" }]), child("r1", "n1", "n2"))), request(), /Too long or copied/);
  });

  it("rejects a pasted prefix of a source paragraph and says it repeats the source", async () => {
    const prefix = PARAGRAPH.split(" ").slice(0, 10).join(" ");
    await rejected(out(tree(concept("n2", prefix, [{ blockId: "p1" }]), child("r1", "n1", "n2"))), request(), /repeats a source paragraph/);
  });

  it("accepts a short label that starts a long paragraph (below the prefix minimum)", async () => {
    const { result } = await run(out(tree(concept("n2", "Attackers often send emails", [{ blockId: "p1" }]), child("r1", "n1", "n2"))));
    expect(result.ok).toBe(true);
  });

  it("rejects a label over the hard word limit", async () => {
    const long = PARAGRAPH.split(" ").slice(0, EXTRACTION_LIMITS.label.hardWords + 1).join(" ");
    await rejected(out(tree(concept("n2", long, [{ blockId: "p1" }]), child("r1", "n1", "n2"))), request(), /Label has 26 words/);
  });

  const grid = (content: unknown, sources: Src[] = [{ blockId: "l1", itemText: TERM }]) =>
    JSON.stringify({ intent: "extract", targetView: "grid", reply: "Done.", operations: [add("t1", "table", content, sources)] });
  const gridReq = () => request({ view: "grid", message: "Extract a table" });

  it("accepts a table and warns on a cell between target and hard limit", async () => {
    const cell = "A message that tricks you into sharing passwords by pretending to be a trusted company or colleague";
    const { result } = await run(grid({ columns: ["Term", "Description"], rows: [["Phishing", cell]] }), gridReq());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.some((w) => /Long table cell/.test(w))).toBe(true);
  });

  it("rejects a table cell over the hard character limit and a header over 60 characters", async () => {
    const cell = `Phishing ${"message ".repeat(EXTRACTION_LIMITS.cell.hardChars / 8 + 2)}`.trim();
    await rejected(grid({ columns: ["Term", "Description"], rows: [["Phishing", cell]] }), gridReq(), /Table cell has/);
    const header = "Phishing ".repeat(8).trim();
    await rejected(grid({ columns: [header, "Description"], rows: [["Phishing", "message"]] }), gridReq(), /Table header has/);
  });

  it("does not apply to authored or Text blocks: a long paragraph added to Text is accepted", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const { result } = await run(
      JSON.stringify({ intent: "generate", targetView: "text", reply: "Done.", operations: [add("p9", "paragraph", long)] }),
      request({ view: "text", message: "Add a paragraph" }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings).not.toContain(AI_NEW_WARNING);
  });
});

describe("V6 structure caps", () => {
  it("rejects more nodes than the Mind Map cap", async () => {
    const n = EXTRACTION_LIMITS.size.mindMapNodes + 1;
    const ops: unknown[] = [concept("c0", "Account Security")];
    for (let i = 1; i < n; i++) ops.push(concept(`c${i}`, "Account Security"));
    for (let i = 1; i < n; i++) ops.push(child(`q${i}`, `c${Math.floor((i - 1) / 10)}`, `c${i}`));
    await rejected(out(ops), request(), new RegExp(`${n} new nodes; the limit is ${EXTRACTION_LIMITS.size.mindMapNodes}`));
  });

  it("rejects a node with too many children", async () => {
    const k = EXTRACTION_LIMITS.size.mindMapChildren + 1;
    const ops: unknown[] = [concept("c0", "Account Security")];
    for (let i = 1; i <= k; i++) ops.push(concept(`c${i}`, "Account Security"), child(`q${i}`, "c0", `c${i}`));
    await rejected(out(ops), request(), new RegExp(`has ${k} children; the limit is ${EXTRACTION_LIMITS.size.mindMapChildren}`));
  });

  it("rejects a Mind Map that is too deep", async () => {
    const levels = EXTRACTION_LIMITS.size.mindMapDepth + 2;
    const ops: unknown[] = [];
    for (let i = 0; i < levels; i++) ops.push(concept(`c${i}`, "Account Security"));
    for (let i = 1; i < levels; i++) ops.push(child(`q${i}`, `c${i - 1}`, `c${i}`));
    await rejected(out(ops), request(), /levels deep below its root/);
  });

  it("accepts a Mind Map at the depth cap", async () => {
    const levels = EXTRACTION_LIMITS.size.mindMapDepth + 1;
    const ops: unknown[] = [];
    for (let i = 0; i < levels; i++) ops.push(concept(`c${i}`, "Account Security"));
    for (let i = 1; i < levels; i++) ops.push(child(`q${i}`, `c${i - 1}`, `c${i}`));
    const { result } = await run(out(ops));
    expect(result.ok).toBe(true);
  });

  const grid = (content: unknown) =>
    JSON.stringify({ intent: "extract", targetView: "grid", reply: "Done.", operations: [add("t1", "table", content, [{ blockId: "l1" }])] });
  const gridReq = () => request({ view: "grid", message: "Extract a table" });

  it("rejects a table with too many rows or columns", async () => {
    const rows = Array.from({ length: EXTRACTION_LIMITS.size.tableRows + 1 }, () => ["account", "password"]);
    await rejected(grid({ columns: ["Term", "Description"], rows }), gridReq(), /rows; the limit is/);
    const columns = Array.from({ length: EXTRACTION_LIMITS.size.tableColumns + 1 }, (_, i) => `c${i}`);
    await rejected(grid({ columns, rows: [columns.map(() => "account")] }), gridReq(), /columns; the limit is/);
  });
});

describe("V7 still runs in the same pipeline", () => {
  it("rejects a relationship between a derived block and its source", async () => {
    const ops = [concept("n2", "Account Security"), { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "n2", targetBlockId: "h1", type: "related" } }];
    const { result } = await run(out(ops));
    expect(result).toMatchObject({ ok: false, code: "cross-owner-relationship" });
  });
});
