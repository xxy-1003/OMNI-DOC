// Flowchart extractor (T5.3). Requirements NR6.3, NR6.6, NR3.7; design §7 and §16.13.
// **Validates: Requirements NR6.3, NR6.6, NR3.7**
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OmniDocumentSchema } from "@shared/document/schema";
import { findCrossOwnerRelationships } from "@shared/document/relationshipRules";
import { validateModeConformance } from "@shared/assistant/conformance";
import { checkLabel } from "@shared/assistant/limits";
import { applyChangeSet } from "../core/document/changeSet";
import type { ContentBlock, OmniDocument } from "../core/document/types";
import { extractFlowchart } from "../core/views/extract/flowchart";

const dir = path.resolve(__dirname, "..", "..", "fixtures", "sandbox");
const load = (name: string): OmniDocument =>
  OmniDocumentSchema.parse(JSON.parse(readFileSync(path.join(dir, name), "utf8"))) as OmniDocument;

function authored(blocks: ContentBlock[]): OmniDocument {
  return {
    id: "doc-t",
    title: "Authored",
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks,
    relationships: [],
    views: {},
  };
}
const heading = (id: string, content: string): ContentBlock => ({ id, type: "heading", content });
const list = (id: string, content: string[], ordered?: boolean): ContentBlock => ({
  id,
  type: "list",
  content,
  ...(ordered === undefined ? {} : { ordered }),
});

function applied(doc: OmniDocument, result = extractFlowchart(doc)): OmniDocument {
  const out = applyChangeSet(doc, result.changeSet);
  if (!out.ok) throw new Error(JSON.stringify(out.error));
  return out.document;
}

const hackedDoc = () => load("cybersecurity.json");

describe("extractFlowchart: process sections", () => {
  it("builds a flow from 'What to Do If Your Account Is Hacked'", () => {
    const r = extractFlowchart(hackedDoc());
    expect(r.view).toBe("flowchart");
    expect(r.empty).toBeUndefined();
    expect(r.stats).toEqual({ sourcesUsed: 1, blocksAdded: 4, relationshipsAdded: 3, dropped: 0 });
    const ops = r.changeSet.operations;
    const blocks = ops.flatMap((o) => (o.op === "addBlock" ? [o.block] : []));
    expect(blocks.map((b) => b.type)).toEqual(["process", "process", "process", "process"]);
    for (const b of blocks) {
      expect(b.origin?.method).toBe("rule");
      expect(b.origin?.generatedHash).toBeTruthy();
      expect(b.origin?.refs[0]).toMatchObject({ kind: "item", blockId: "block-10" });
      expect(b.origin?.refs[0]).toMatchObject({ text: expect.any(String), aligned: expect.any(String) });
    }
    expect(ops.filter((o) => o.op === "addRelationship").every((o) => o.op === "addRelationship" && o.relationship.type === "next")).toBe(true);
  });

  it("scores a process-cue heading plus short instruction items, but not an ordinary heading", () => {
    const items = ["Open the settings page.", "Select the account tab.", "Press the reset button."];
    const cue = extractFlowchart(authored([heading("h", "How to Reset Your Device"), list("l", items)]));
    expect(cue.changeSet.operations.length).toBeGreaterThan(0);
    const plain = extractFlowchart(authored([heading("h", "Device Notes"), list("l", items)]));
    expect(plain.empty?.reason).toMatch(/No process found/);
  });

  it("reports a paragraph-only possible process as a warning with no blocks", () => {
    const r = extractFlowchart(
      authored([heading("h", "How to Apply"), { id: "p", type: "paragraph", content: "First fill the form, then pay, then wait. Finally collect it." }]),
    );
    expect(r.changeSet.operations).toEqual([]);
    expect(r.warnings.join(" ")).toMatch(/Possible process/);
    expect(r.empty).toBeDefined();
  });
});

describe("extractFlowchart: informational documents", () => {
  it("returns an empty result for the AI-in-education fixture", () => {
    const r = extractFlowchart(load("ai-education.json"));
    expect(r.changeSet.operations).toEqual([]);
    expect(r.empty?.reason).toMatch(/No process found/);
    expect(r.stats.blocksAdded).toBe(0);
  });

  it("yields none for a tips list under an ordinary heading", () => {
    const doc = authored([
      heading("h", "Best Practices for Students"),
      list("l", ["Enable MFA on all accounts.", "Use a password manager.", "Verify the sender before clicking links.", "Back up your files."]),
    ]);
    const r = extractFlowchart(doc);
    expect(r.changeSet.operations).toEqual([]);
    expect(r.empty).toBeDefined();
    // The cybersecurity fixture's own tips section adds nothing of its own.
    const blocks = extractFlowchart(hackedDoc()).changeSet.operations.flatMap((o) => (o.op === "addBlock" ? [o.block] : []));
    expect(blocks.every((b) => b.origin?.refs[0]?.kind === "item" && (b.origin.refs[0] as { blockId: string }).blockId === "block-10")).toBe(true);
  });

  it("does not treat a Term: description list under a cue heading as steps", () => {
    const doc = authored([
      heading("h", "Steps Overview"),
      list("l", ["Plan: decide the goal.", "Build: make the thing.", "Ship: release the thing."]),
    ]);
    expect(extractFlowchart(doc).empty).toBeDefined();
  });
});

describe("extractFlowchart: decisions", () => {
  const doc = authored([
    heading("h", "Steps to Handle a Refund"),
    list("l", ["Check the account.", "If the account is verified, issue the refund; otherwise ask for documents.", "Close the ticket."], true),
  ]);

  it("creates a decision only for stated outcomes, with branches labelled from the text", () => {
    const r = extractFlowchart(doc);
    const ops = r.changeSet.operations;
    const decisions = ops.flatMap((o) => (o.op === "addBlock" && o.block.type === "decision" ? [o.block] : []));
    expect(decisions).toHaveLength(1);
    const branches = ops.flatMap((o) => (o.op === "addRelationship" && o.relationship.type === "branch" ? [o.relationship] : []));
    expect(branches.map((b) => b.label)).toEqual(["issue the refund", "ask for documents"]);
    expect(branches.every((b) => b.sourceBlockId === (decisions[0] as { id: string }).id)).toBe(true);
  });

  it("invents no decision or branch when an item states one outcome only", () => {
    const one = authored([
      heading("h", "Steps"),
      list("l", ["Check the account.", "If the account is verified, issue the refund.", "Close the ticket."], true),
    ]);
    const ops = extractFlowchart(one).changeSet.operations;
    expect(ops.some((o) => o.op === "addBlock" && o.block.type === "decision")).toBe(false);
    expect(ops.some((o) => o.op === "addRelationship" && o.relationship.type === "branch")).toBe(false);
  });
});

describe("extractFlowchart: invariants", () => {
  const docs: [string, OmniDocument][] = [
    ["cybersecurity", hackedDoc()],
    [
      "decision",
      authored([
        heading("h", "Steps"),
        list("l", ["Check the account.", "If the account is verified, issue the refund; otherwise ask for documents.", "Close the ticket."], true),
      ]),
    ],
  ];

  for (const [name, doc] of docs) {
    it(`passes limits, ownership, conformance and apply (${name})`, () => {
      const before = JSON.stringify(doc);
      const r = extractFlowchart(doc);
      const ops = r.changeSet.operations;
      for (const o of ops) {
        if (o.op === "addBlock") expect(checkLabel(String(o.block.content)).status).not.toBe("reject");
        if (o.op === "addRelationship" && o.relationship.label) expect(checkLabel(o.relationship.label).status).not.toBe("reject");
      }
      expect(findCrossOwnerRelationships(doc, ops)).toEqual([]);
      const next = applied(doc, r);
      expect(validateModeConformance(r.changeSet, "flowchart", next)).toEqual({ ok: true });
      expect(JSON.stringify(doc)).toBe(before);
      // sources unchanged
      for (const b of doc.blocks) expect(next.blocks.find((x) => x.id === b.id)).toEqual(b);
      expect(next.relationships.slice(0, doc.relationships.length)).toEqual(doc.relationships);
      expect(next.title).toBe(doc.title);
    });

    it(`gives additions only on re-run (${name})`, () => {
      const first = applied(doc);
      const second = extractFlowchart(first);
      expect(second.changeSet.operations).toEqual([]);
      expect(second.empty).toBeDefined();
      expect(second.empty?.reason).not.toMatch(/No process found/);
    });
  }

  it("adds only the missing step when one derived block was removed", () => {
    const doc = hackedDoc();
    const first = applied(doc);
    const derived = first.blocks.filter((b) => b.type === "process");
    const removed = derived[1];
    const partial: OmniDocument = {
      ...first,
      blocks: first.blocks.filter((b) => b.id !== removed.id),
      relationships: first.relationships.filter((r) => r.sourceBlockId !== removed.id && r.targetBlockId !== removed.id),
    };
    const r = extractFlowchart(partial);
    const adds = r.changeSet.operations.filter((o) => o.op === "addBlock");
    expect(adds).toHaveLength(1);
    expect(r.changeSet.operations.every((o) => o.op === "addBlock" || o.op === "addRelationship")).toBe(true);
    const next = applied(partial, r);
    expect(validateModeConformance(r.changeSet, "flowchart", next)).toEqual({ ok: true });
  });
});
