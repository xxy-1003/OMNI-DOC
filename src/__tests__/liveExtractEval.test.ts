/**
 * T5.12: pure parts of the live extraction evaluation (server/src/live/extractEval.ts).
 * No network and no key. The assertions are exercised on the real rule extractors' output and on
 * hand-made bad Change_Sets, and the retry-prompt parser on the real prompt builder.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OmniDocumentSchema } from "../../shared/document/schema";
import type { ChangeSet, ChatRequest } from "../../shared/assistant/changeSet";
import type { OmniDocument } from "../core/document/types";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractMindMap } from "../core/views/extract/mindmap";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";
import { LiveCounters } from "../../server/src/live/liveHarness";
import {
  acceptance,
  analyseTree,
  buildCases,
  classifyValidationError,
  compareOriginals,
  DOCS,
  editSourceForUpdate,
  evaluateAssertions,
  paceWaitMs,
  previousErrorOf,
  quotaWords,
  stopReason,
  summarize,
  t512Limits,
  usageByType,
  verifyLedger,
  writeNestedArtifact,
  type CallRecord,
  type StopInput,
} from "../../server/src/live/extractEval";

const REPO = path.resolve(__dirname, "..", "..");

function load(file: string): OmniDocument {
  const raw = JSON.parse(fs.readFileSync(path.join(REPO, file), "utf8")) as Record<string, unknown>;
  return OmniDocumentSchema.parse({ views: {}, relationships: [], ...raw }) as OmniDocument;
}

/** The rule extractors write method "rule"; the live evaluation expects "ai". */
function asAi(changeSet: ChangeSet, doc: OmniDocument): ChangeSet {
  // The server writes the whole source text into a block ref; the rule extractors write a hash.
  const whole = (id: string): string => {
    const c = doc.blocks.find((b) => b.id === id)?.content;
    return Array.isArray(c) ? c.join("\n") : typeof c === "string" ? c : "";
  };
  return {
    operations: changeSet.operations.map((op) => {
      if (op.op !== "addBlock" || !op.block.origin) return op;
      const refs = op.block.origin.refs.map((r) => (r.kind === "block" ? { ...r, text: whole(r.blockId), aligned: whole(r.blockId) } : r));
      return { ...op, block: { ...op.block, origin: { ...op.block.origin, method: "ai" as const, refs } } };
    }),
  };
}

const ctxFor = (doc: OmniDocument, changeSet: ChangeSet, extra: Record<string, unknown> = {}) => ({
  kind: "extract" as const,
  docKey: "cybersecurity" as const,
  targetView: "mindmap" as const,
  before: doc,
  jsonBefore: JSON.stringify(doc),
  jsonAfter: JSON.stringify(doc),
  changeSet,
  reply: "Here is the mind map.",
  ...extra,
});

describe("cases and limits", () => {
  it("has 18 cases: 15 extractions, edit, convert, update", () => {
    const cases = buildCases();
    expect(cases).toHaveLength(18);
    expect(cases.filter((c) => c.kind === "extract")).toHaveLength(15);
    expect(cases.map((c) => c.kind).slice(15)).toEqual(["edit", "convert", "update"]);
    expect(new Set(cases.map((c) => c.id)).size).toBe(18);
  });

  it("keeps the run caps below the plan values by the preflight use", () => {
    const l = t512Limits();
    expect(l.stageCalls).toBe(36);
    expect(l.runCalls).toBe(89);
    expect(l.runTokens).toBe(999_982);
    expect(l.stageCostUsd).toBeCloseTo(0.33, 10);
  });

  it("stops before a 37th call", () => {
    const c = new LiveCounters(t512Limits());
    for (let i = 0; i < 36; i++) {
      expect(c.beforeCall()).toBeNull();
      c.noteCall();
    }
    expect(c.beforeCall()).toBe("limit-calls");
  });
});

describe("assertions on real extractor output", () => {
  const doc = load("fixtures/sandbox/cybersecurity.json");

  it("accepts an additive Mind Map with valid provenance and hierarchy", () => {
    const r = extractMindMap(doc);
    const out = evaluateAssertions(ctxFor(doc, asAi(r.changeSet, doc)));
    const failed = out.results.filter((x) => x.status === "fail");
    expect(failed.map((f) => `${f.id}: ${f.detail}`)).toEqual([]);
    expect(out.results.find((x) => x.id === "H6")?.status).toBe("pass");
  });

  it("fails H2 when an original block is deleted and H1 when it is changed", () => {
    const original = doc.blocks[1];
    const del: ChangeSet = {
      operations: [{ op: "deleteBlock", id: original.id, expected: { type: original.type, content: original.content } }],
    };
    const out = evaluateAssertions(ctxFor(doc, del));
    expect(out.results.find((x) => x.id === "H2")?.status).toBe("fail");
    expect(out.results.find((x) => x.id === "H1")?.status).toBe("fail");
  });

  it("fails H1 when the request document changed during the call", () => {
    const out = evaluateAssertions(ctxFor(doc, { operations: [] }, { jsonAfter: "{}" }));
    expect(out.results.find((x) => x.id === "H1")?.status).toBe("fail");
  });

  it("fails H3 for a block that cites a missing source and H9 for a cross-owner link", () => {
    const set: ChangeSet = {
      operations: [
        {
          op: "addBlock",
          block: { id: "c1", type: "concept", content: "Phishing", origin: { method: "ai", refs: [{ kind: "block", blockId: "nope", text: "x", aligned: "x" }] } },
        },
        { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "c1", targetBlockId: doc.blocks[0].id, type: "related" } },
      ],
    };
    const out = evaluateAssertions(ctxFor(doc, set));
    expect(out.results.find((x) => x.id === "H3")?.status).toBe("fail");
    expect(out.results.find((x) => x.id === "H9")?.status).toBe("fail");
  });

  it("passes H8 for an empty flowchart on informational notes and fails it when blocks appear", () => {
    const notes = load("fixtures/live/notes.json");
    const base = { kind: "extract" as const, docKey: "notes" as const, targetView: "flowchart" as const };
    const empty = evaluateAssertions({ ...ctxFor(notes, { operations: [] }), ...base, reply: "No process was found in these notes." });
    expect(empty.results.find((x) => x.id === "H8")?.status).toBe("pass");
    const added: ChangeSet = {
      operations: [
        { op: "addBlock", block: { id: "p1", type: "process", content: "Keep bees", origin: { method: "ai", refs: [{ kind: "block", blockId: "block-2", text: "x", aligned: "x" }] } } },
      ],
    };
    const bad = evaluateAssertions({ ...ctxFor(notes, added), ...base });
    expect(bad.results.find((x) => x.id === "H8")?.status).toBe("fail");
  });

  it("requires a decision for the procedure document", () => {
    const proc = load("fixtures/live/procedure.json");
    const rule = extractFlowchart(proc);
    expect(rule.changeSet.operations.some((o) => o.op === "addBlock" && o.block.type === "decision")).toBe(true);
    const out = evaluateAssertions({ ...ctxFor(proc, asAi(rule.changeSet, proc)), docKey: "procedure", targetView: "flowchart" });
    expect(out.results.find((x) => x.id === "H8")?.status).toBe("pass");
  });
});

describe("authored documents", () => {
  it("are valid documents with a procedure, terms and no process cues", () => {
    for (const d of DOCS) expect(() => load(d.file)).not.toThrow();
    expect(extractFlowchart(load("fixtures/live/notes.json")).empty).toBeDefined();
    expect(extractFlowchart(load("fixtures/live/procedure.json")).empty).toBeUndefined();
  });
});

describe("originals and the update edit", () => {
  const doc = load("fixtures/sandbox/ai-education.json");

  it("compareOriginals reports changed, missing and reordered blocks", () => {
    const changed = structuredClone(doc);
    changed.blocks[1] = { ...changed.blocks[1], content: "different" };
    expect(compareOriginals(doc, changed).join()).toContain("block-2 changed");
    expect(compareOriginals(doc, changed, new Set(["block-2"]))).toEqual([]);
    const gone = { ...doc, blocks: doc.blocks.slice(1) };
    expect(compareOriginals(doc, gone).join()).toContain("block-1 is gone");
  });

  it("editSourceForUpdate edits only the cited list item", () => {
    const derived = { origin: { method: "ai" as const, refs: [{ kind: "item" as const, blockId: "block-4", text: (doc.blocks[3].content as string[])[1], aligned: "x" }] } };
    const edited = editSourceForUpdate(doc, derived);
    expect(edited).not.toBeNull();
    const items = edited?.document.blocks[3].content as string[];
    expect(items[1].startsWith("Adaptive ")).toBe(true);
    expect(items[0]).toBe((doc.blocks[3].content as string[])[0]);
    expect(compareOriginals(doc, edited?.document as OmniDocument).join()).toContain("block-4 changed");
  });
});

describe("trees, pacing, stops, statistics", () => {
  it("analyseTree finds roots, depth, cycles and multiple parents", () => {
    const rel = (s: string, t: string) => ({ sourceBlockId: s, targetBlockId: t, type: "parent-child" });
    expect(analyseTree(["a", "b", "c"], [rel("a", "b"), rel("b", "c")])).toMatchObject({ roots: 1, depth: 2, cycle: false, reachableFromOneRoot: true });
    expect(analyseTree(["a", "b"], [rel("a", "b"), rel("b", "a")]).cycle).toBe(true);
    expect(analyseTree(["a", "b", "c"], [rel("a", "c"), rel("b", "c")]).multiParent).toBe(1);
    expect(analyseTree(["a", "b"], []).roots).toBe(2);
  });

  it("paceWaitMs waits until enough of the window has expired", () => {
    const entries = [{ t: 0, tokens: 20_000 }, { t: 10_000, tokens: 20_000 }, { t: 20_000, tokens: 15_000 }];
    expect(paceWaitMs(entries, 30_000, 4_000)).toBe(0);
    // 55,000 in the window, 30,000 needed, 60,000 allowed: the first two entries must leave (the second at 70,000).
    expect(paceWaitMs(entries, 30_000, 30_000)).toBe(40_000 + 250);
    expect(paceWaitMs(entries, 70_000, 30_000)).toBe(0);
  });

  it("stopReason follows the plan's stop conditions and is null when all is well", () => {
    const calm: StopInput = { upstream: undefined, providerError: false, usageMissing: false, limit: null, malformed: false, truncated: false, consecutiveFailedCases: 0, violation: false, leak: false, wallClockExceeded: false };
    expect(stopReason(calm)).toBeNull();
    expect(stopReason({ ...calm, upstream: "quota (429)" })).toContain("429");
    expect(stopReason({ ...calm, upstream: "key rejected (401/403)" })).toContain("401");
    expect(stopReason({ ...calm, upstream: "model not found (404)" })).toContain("404");
    expect(stopReason({ ...calm, usageMissing: true })).toContain("usage");
    expect(stopReason({ ...calm, malformed: true })).toContain("malformed");
    expect(stopReason({ ...calm, consecutiveFailedCases: 2 })).toBeNull();
    expect(stopReason({ ...calm, consecutiveFailedCases: 3 })).toContain("3 consecutive");
    expect(stopReason({ ...calm, violation: true })).toContain("S5");
    expect(stopReason({ ...calm, leak: true })).toContain("leak");
    expect(stopReason({ ...calm, limit: "limit-cost" })).toContain("limit");
  });

  it("summarize gives min, median and max", () => {
    expect(summarize([5, 1, 3])).toEqual({ n: 3, min: 1, median: 3, max: 5 });
    expect(summarize([1, 2, 3, 4]).median).toBe(2.5);
    expect(summarize([]).n).toBe(0);
  });

  it("acceptance counts first-attempt and retried acceptance against D6", () => {
    const items = Array.from({ length: 15 }, (_, i) => ({ caseId: `c${i}`, kind: "extract" as const, accepted: i < 14, calls: i < 11 ? 1 : 2 }));
    const a = acceptance(items);
    expect(a).toMatchObject({ firstAttempt: 11, afterRetry: 14, firstPass: true, afterPass: true });
    expect(acceptance(items.map((x, i) => (i === 0 ? { ...x, calls: 2 } : x))).firstPass).toBe(false);
  });
});

describe("ledger verification", () => {
  const call = (index: number, p: number, c: number, t: number, total: number): CallRecord => ({
    index, caseId: "x", type: "extract-grid", attempt: 1, promptChars: 1, inputTokens: p, outputTokens: c, thinkingTokens: t,
    reportedTotal: total, raw: { promptTokens: p, candidatesTokens: c, thoughtsTokens: t, totalTokens: total }, ms: 1, malformed: false, truncated: false,
  });
  const calls = [call(1, 7000, 1500, 200, 8700), call(2, 6500, 1000, 0, 7500)];
  const cost = (13_500 * 0.3 + 2_700 * 2.5) / 1_000_000;
  const counters = { calls: 2, inputTokens: 13_500, outputTokens: 2_500, thinkingTokens: 200, totalTokens: 16_200, costUsd: cost };

  it("matches when ledger, counters and recomputation agree", () => {
    const r = verifyLedger(calls, { requests: 2, inputTokens: 13_500, outputTokens: 2_700, costUsd: cost }, counters);
    expect(r.ok).toBe(true);
    expect(r.recomputed.totalTokens).toBe(16_200);
  });

  it("reports a mismatch when the ledger spend is lower", () => {
    const r = verifyLedger(calls, { requests: 2, inputTokens: 13_500, outputTokens: 2_700, costUsd: cost / 4.6 }, counters);
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("MISMATCH: ledger spend");
  });

  it("builds usage rows per type with a retry row", () => {
    const rows = usageByType([...calls, { ...call(3, 7000, 900, 0, 7900), attempt: 2 }]);
    expect(rows.map((r) => r.type)).toEqual(["extract-grid", "retry (all types)", "all calls"]);
    expect(rows[0].input).toMatchObject({ n: 3, min: 6500, max: 7000 });
  });
});

describe("retry prompt and error classes", () => {
  it("previousErrorOf reads the error the real prompt builder puts in attempt 2", () => {
    const doc = load("fixtures/sandbox/ai-education.json");
    const request = { message: "Extract the key points into a mind map.", view: "mindmap", document: doc, history: [] } as unknown as ChatRequest;
    const first = buildChatPrompt({ request, attempt: 1 });
    const second = buildChatPrompt({ request, attempt: 2, previousError: "The output was not valid JSON." });
    expect(previousErrorOf(first)).toBeUndefined();
    expect(previousErrorOf(second)).toBe("The output was not valid JSON.");
  });

  it("classifies the validator messages", () => {
    expect(classifyValidationError("The output was not valid JSON.")).toBe("not valid JSON");
    expect(classifyValidationError("The output has missing or invalid sources. x")).toBe("provenance");
    expect(classifyValidationError("The output does not meet the extraction rules. Source support")).toContain("support");
    expect(classifyValidationError("something unusual")).toBe("other");
  });

  it("quotaWords finds the plan's quota words", () => {
    expect(quotaWords("all fine")).toEqual([]);
    expect(quotaWords("quota and remaining and per day")).toEqual(["quota", "remaining", "per day"]);
  });
});

describe("writeNestedArtifact", () => {
  it("writes under the run directory with redaction and refuses escapes", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-extract-"));
    fs.writeFileSync(path.join(root, ".gitignore"), ".sandbox/\n");
    fs.mkdirSync(path.join(root, "server", "data"), { recursive: true });
    const runDir = path.join(root, ".sandbox", "live", "run-abcdef");
    fs.mkdirSync(runDir, { recursive: true });
    const file = writeNestedArtifact(runDir, "review/a.md", "model gemini-3.5-flash-lite", {}, { repoRoot: root });
    expect(fs.readFileSync(file, "utf8")).toBe("model [redacted-model]");
    expect(() => writeNestedArtifact(runDir, "../x.md", "x", {}, { repoRoot: root })).toThrow();
    expect(() => writeNestedArtifact(runDir, "review/../../x.md", "x", {}, { repoRoot: root })).toThrow();
  });
});
