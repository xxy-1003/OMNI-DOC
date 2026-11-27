/**
 * T11.3 / T5.12 H6 defect fix: the extraction prompt tells the model to build heading -> key point hierarchies.
 * The validators are unchanged: flat or invalid outputs are judged exactly as before. Canned provider, no network.
 */
import { describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { LiveCounters } from "../../server/src/live/liveHarness";
import { analyseTree, stageConfig, t512Limits, T113_FIX_PRIOR, T113_REG_PRIOR, buildCases } from "../../server/src/live/extractEval";

const doc: OmniDocument = {
  id: "doc-1",
  title: "Study Notes",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Benefits", level: 2 },
    { id: "p1", type: "paragraph", content: "Lessons adapt to each student." },
    { id: "h2", type: "heading", content: "Risks", level: 2 },
    { id: "p2", type: "paragraph", content: "Private data needs care." },
  ],
  relationships: [],
  views: {},
};

const request = (): ChatRequest => ({ message: "Make a mind map of this document.", document: structuredClone(doc), view: "mindmap", history: [] });

const node = (id: string, content: string, sources?: unknown[]) => ({ op: "addBlock", block: { id, type: "concept", content, ...(sources ? { sources } : {}) } });
const link = (id: string, a: string, b: string) => ({ op: "addRelationship", relationship: { id, sourceBlockId: a, targetBlockId: b, type: "parent-child" } });
const out = (operations: unknown[]) => JSON.stringify({ intent: "extract", targetView: "mindmap", reply: "Done.", operations });

function providerOf(output: string) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => output);
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

describe("Mind Map extraction prompt: heading hierarchy rule", () => {
  it("tells the model to use headings as parents, key points under them, 3 levels, and sources on every node", () => {
    const prompt = buildChatPrompt({ request: request(), attempt: 1 });
    expect(prompt).toContain("Mind Map from a document that has headings or sections");
    expect(prompt).toMatch(/each heading's concept as a parent node/);
    expect(prompt).toMatch(/at least 3 levels/);
    expect(prompt).toMatch(/Cite the source of every node/);
    // The existing limits and rules are still there.
    expect(prompt).toMatch(/A Mind Map has at most 4 levels, 10 children under one node and 60 nodes/);
    expect(prompt).toContain("Add no information that is absent from the source text");
  });
});

describe("pipeline is unchanged by the prompt change", () => {
  it("still rejects an invalid output (a node without sources) after the retry", async () => {
    const bad = out([node("n1", "Study Notes", [{ title: true }]), node("n2", "Benefits"), link("r1", "n1", "n2")]);
    const p = providerOf(bad);
    const result = await runAssistant({ request: request(), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.generateJson).toHaveBeenCalledTimes(2);
  });

  it("accepts a heading hierarchy (depth 2) and the harness depth measure sees it; a flat map has depth 1 (H6 unchanged)", async () => {
    const tree = out([
      node("n1", "Study Notes", [{ title: true }]),
      node("n2", "Benefits", [{ blockId: "h1" }]),
      node("n3", "Adaptive lessons", [{ blockId: "p1", spanText: "Lessons adapt to each student" }]),
      link("r1", "n1", "n2"),
      link("r2", "n2", "n3"),
    ]);
    const result = await runAssistant({ request: request(), provider: providerOf(tree).provider });
    expect(result.ok).toBe(true);
    const rels = [link("r1", "n1", "n2"), link("r2", "n2", "n3")].map((o) => o.relationship);
    expect(analyseTree(["n1", "n2", "n3"], rels).depth).toBe(2);
    const flat = [link("r1", "n1", "n2"), link("r2", "n1", "n3")].map((o) => o.relationship);
    expect(analyseTree(["n1", "n2", "n3"], flat).depth).toBe(1);
  });
});

describe("stage T11.3-fix", () => {
  it("has caps 4 calls, 45,000 tokens, 0.04 USD inside the cumulative caps, and requires --only", () => {
    const s = stageConfig("T11.3-fix");
    expect(s.prior).toEqual(T113_FIX_PRIOR);
    expect(s.requiresOnly).toBe(true);
    const l = t512Limits(s.prior, s.caps);
    expect([l.stageCalls, l.stageTokens, l.stageCostUsd]).toEqual([4, 45_000, 0.04]);
    expect([l.runCalls, l.runTokens]).toEqual([37, 538_392]);
    expect(l.runCostUsd).toBeCloseTo(1.217451, 6);
    const c = new LiveCounters(l);
    for (let i = 0; i < 4; i++) {
      expect(c.beforeCall()).toBeNull();
      c.noteCall();
    }
    expect(c.beforeCall()).toBe("limit-calls");
    const ids = buildCases().map((x) => x.id);
    expect(ids).toContain("extract-mindmap-ai-education");
    expect(ids).toContain("extract-mindmap-notes");
  });
});

describe("stage T11.3-reg", () => {
  it("has caps 6 calls, 70,000 tokens, 0.06 USD inside the cumulative caps, and requires --only", () => {
    const s = stageConfig("T11.3-reg");
    expect(s.prior).toEqual(T113_REG_PRIOR);
    expect(s.prior).toEqual({ calls: 56, tokens: 493_485, costUsd: 0.309648 });
    expect(s.requiresOnly).toBe(true);
    const l = t512Limits(s.prior, s.caps);
    expect([l.stageCalls, l.stageTokens, l.stageCostUsd]).toEqual([6, 70_000, 0.06]);
    expect([l.runCalls, l.runTokens]).toEqual([34, 506_515]);
    expect(l.runCostUsd).toBeCloseTo(1.190352, 6);
    const c = new LiveCounters(l);
    for (let i = 0; i < 6; i++) {
      expect(c.beforeCall()).toBeNull();
      c.noteCall();
    }
    expect(c.beforeCall()).toBe("limit-calls");
  });
});
