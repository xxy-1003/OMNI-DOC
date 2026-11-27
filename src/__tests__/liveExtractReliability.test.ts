/**
 * T5.12 final-resume preparation: harness false positives (H7 and the empty-flowchart flag when the rule
 * extractor is also empty), the provider-error gate for reruns, the Reliability section and the two acceptance
 * bases. Mock data only: no network, no key, no files outside the repository fixtures.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OmniDocumentSchema } from "../../shared/document/schema";
import type { ChangeSet } from "../../shared/assistant/changeSet";
import type { OmniDocument } from "../core/document/types";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import {
  acceptance,
  buildCases,
  collectProviderErrors,
  estimatePlan,
  evaluateAssertions,
  manualReviewFor,
  parsePriorUsage,
  planResume,
  providerErrorOf,
  renderAcceptance,
  renderPlan,
  renderReliability,
  ruleContextOf,
  t512Limits,
  type AcceptanceInput,
  type CallRecord,
  type EvalContext,
} from "../../server/src/live/extractEval";

const REPO = path.resolve(__dirname, "..", "..");
const load = (file: string): OmniDocument =>
  OmniDocumentSchema.parse({ views: {}, relationships: [], ...(JSON.parse(fs.readFileSync(path.join(REPO, file), "utf8")) as object) }) as OmniDocument;

const EMPTY: ChangeSet = { operations: [] };

function ctxFor(doc: OmniDocument, docKey: EvalContext["docKey"], targetView: EvalContext["targetView"], changeSet: ChangeSet, extra: Partial<EvalContext> = {}): EvalContext {
  const json = JSON.stringify(doc);
  return { kind: "extract", docKey, targetView, before: doc, jsonBefore: json, jsonAfter: json, changeSet, reply: "No terms were found.", ...extra };
}

const status = (out: ReturnType<typeof evaluateAssertions>, id: string): string | undefined => out.results.find((r) => r.id === id)?.status;

describe("H7 when the rule extractor is also empty", () => {
  const procedure = load("fixtures/live/procedure.json");

  it("the procedure document has no term and description list: the rule Grid builds nothing", () => {
    expect(ruleContextOf("grid", extractGrid(procedure).changeSet)).toEqual({ ruleEmpty: true });
  });

  it("is not applicable (pass) when both are empty", () => {
    const out = evaluateAssertions(ctxFor(procedure, "procedure", "grid", EMPTY, { ruleEmpty: true }));
    expect(status(out, "H7")).toBe("na");
    expect(out.results.find((r) => r.id === "H7")?.detail).toContain("both empty");
    expect(out.results.filter((r) => r.status === "fail")).toEqual([]);
  });

  it("still fails when the rule extractor can build a table and the model did not", () => {
    const spec = load("fixtures/live/specification.json");
    const rule = extractGrid(spec);
    expect(ruleContextOf("grid", rule.changeSet).ruleEmpty).toBe(false);
    expect(status(evaluateAssertions(ctxFor(spec, "specification", "grid", EMPTY, { ruleEmpty: false })), "H7")).toBe("fail");
  });

  it("still fails when the rule extractor result is unknown", () => {
    expect(status(evaluateAssertions(ctxFor(procedure, "procedure", "grid", EMPTY)), "H7")).toBe("fail");
  });

  it("still fails when the model's table rows are not from real term and description items", () => {
    const table: ChangeSet = {
      operations: [
        {
          op: "addBlock",
          block: {
            id: "ai-t1",
            type: "table",
            content: { columns: ["Term", "Description"], rows: [["Zebra crossing", "Striped animals galloping across savannah plains"], ["Quantum flux", "Imaginary particles drifting between galaxies"]] },
            origin: { method: "ai", refs: [{ kind: "block", blockId: procedure.blocks[0].id, text: "x" }] },
          },
        } as ChangeSet["operations"][number],
      ],
    };
    const out = evaluateAssertions(ctxFor(procedure, "procedure", "grid", table, { ruleEmpty: true }));
    expect(status(out, "H7")).toBe("fail");
  });
});

describe("empty flowchart flag", () => {
  const edu = load("fixtures/sandbox/ai-education.json");
  const flag = "empty flowchart for a document that is not marked informational";

  it("the rule flowchart finds no process in the AI education document", () => {
    expect(ruleContextOf("flowchart", extractFlowchart(edu).changeSet).ruleEmpty).toBe(true);
  });

  it("is not raised when both the model and the rule extractor are empty", () => {
    const out = evaluateAssertions(ctxFor(edu, "ai-education", "flowchart", EMPTY, { ruleEmpty: true }));
    expect(out.manualReview).not.toContain(flag);
  });

  it("is raised when the model is empty but the rule extractor finds a process", () => {
    const proc = load("fixtures/live/procedure.json");
    expect(ruleContextOf("flowchart", extractFlowchart(proc).changeSet).ruleEmpty).toBe(false);
    const specification = load("fixtures/live/specification.json");
    const out = evaluateAssertions(ctxFor(specification, "specification", "flowchart", EMPTY, { ruleEmpty: false }));
    expect(out.manualReview).toContain(flag);
  });

  it("is raised when the rule result is unknown", () => {
    expect(evaluateAssertions(ctxFor(edu, "ai-education", "flowchart", EMPTY)).manualReview).toContain(flag);
  });

  it("still fails H8 when the model finds a process in an informational document", () => {
    const notes = load("fixtures/live/notes.json");
    const proc = load("fixtures/live/procedure.json");
    const added = extractFlowchart(proc).changeSet;
    const out = evaluateAssertions({ ...ctxFor(notes, "notes", "flowchart", added, { ruleEmpty: true }) });
    expect(status(out, "H8")).toBe("fail");
  });
});

describe("H6 is not relaxed", () => {
  it("a flat Mind Map still fails, and the detail only notes the depth the rule extractor builds", () => {
    const edu = load("fixtures/sandbox/ai-education.json");
    const rule = extractMindMap(edu);
    const ctx = ruleContextOf("mindmap", rule.changeSet);
    expect(ctx.ruleDepth).toBeGreaterThanOrEqual(2);
    // A one-level tree: the root and its children, as the model returned for this document.
    const ops = rule.changeSet.operations.filter((op) => op.op === "addBlock" || op.op === "addRelationship");
    const nodes = ops.flatMap((op) => (op.op === "addBlock" ? [op.block.id] : []));
    const flat: ChangeSet = {
      operations: [
        ...ops.filter((op) => op.op === "addBlock"),
        ...nodes.slice(1).map((id, i) => ({
          op: "addRelationship" as const,
          relationship: { id: `flat-${i}`, type: "parent-child" as const, sourceBlockId: nodes[0], targetBlockId: id },
        })),
      ],
    };
    const out = evaluateAssertions(ctxFor(edu, "ai-education", "mindmap", flat, { ...ctx }));
    const h6 = out.results.find((r) => r.id === "H6");
    expect(h6?.status).toBe("fail");
    expect(h6?.detail).toContain(`the rule extractor builds depth ${ctx.ruleDepth}`);
  });
});

// ---------------------------------------------------------------------------
// Provider errors, the rerun gate, the Reliability section
// ---------------------------------------------------------------------------

const UP503 = "status 503, error name ApiError, code none";

/** usage.json after the resume of the stage: one validation failure, one upstream error, 10 accepted, the rest not run. */
function priorJson(overrides: Record<string, unknown> = {}): unknown {
  const ids = buildCases().map((c) => c.id);
  const status = (i: number): string => (i === 0 ? "failed" : i < 10 ? "accepted" : i === 10 ? "failed" : "not run");
  const calls: Record<string, unknown>[] = [];
  const mk = (index: number, c: string, type: string, attempt: number, input: number, output: number): void => {
    calls.push({ index, case: c, type, attempt, promptChars: 27000, inputTokens: input, outputTokens: output, thinkingTokens: 0, totalTokens: input + output, reportedTotalTokens: input + output, ms: 1000 });
  };
  mk(1, ids[0], "extract-grid", 1, 7700, 700);
  mk(2, ids[0], "extract-grid", 2, 7800, 500);
  mk(3, ids[1], "extract-mindmap", 1, 7600, 2500);
  mk(4, ids[2], "extract-flowchart", 1, 7500, 600);
  const totals = { calls: 6, inputTokens: 30600, outputTokens: 4300, thinkingTokens: 0, totalTokens: 34900, costUsd: 0.0199 };
  return {
    runId: "20261126-151027-5148f",
    stopped: `upstream: overloaded (5xx) (case ${ids[10]})`,
    calls,
    totals,
    failedCalls: 2,
    cases: ids.map((id, i) => ({
      case: id,
      status: status(i),
      calls: i === 0 ? 2 : i === 10 ? 1 : i < 10 ? 1 : 0,
      firstAttempt: i > 0 && i < 10,
      ...(i === 10 ? { upstream: UP503 } : {}),
    })),
    ...overrides,
  };
}

describe("rerun approval gate", () => {
  const prior = parsePriorUsage(priorJson());

  it("lists an upstream-error case as needing explicit approval and does not run it", () => {
    const plan = planResume(buildCases(), prior, t512Limits());
    expect(plan.needsApproval).toEqual(["extract-mindmap-specification"]);
    expect(plan.run).not.toContain("extract-mindmap-specification");
    expect(plan.reruns).toEqual([]);
    expect(plan.skipped.find((s) => s.id === "extract-mindmap-specification")?.reason).toContain("needs explicit approval");
    expect(renderPlan(plan, "r", t512Limits()).join("\n")).toContain("upstream error, needs explicit approval");
  });

  it("--from cannot bypass the gate", () => {
    const plan = planResume(buildCases(), prior, t512Limits(), { from: "extract-mindmap-specification" });
    expect(plan.run).not.toContain("extract-mindmap-specification");
    expect(plan.needsApproval).toContain("extract-mindmap-specification");
  });

  it("an explicit approval runs that case, once, marked as a rerun, in its place in the order", () => {
    const plan = planResume(buildCases(), prior, t512Limits(), { approveRerun: ["extract-mindmap-specification"] });
    expect(plan.run[0]).toBe("extract-mindmap-specification");
    expect(plan.reruns).toEqual(["extract-mindmap-specification"]);
    expect(plan.needsApproval).toEqual([]);
    expect(plan.run.filter((id) => id === "extract-mindmap-specification")).toHaveLength(1);
    expect(renderPlan(plan, "r", t512Limits()).join("\n")).toContain("RERUN of an upstream error, explicitly approved, once");
  });

  it("refuses an approval for a case that did not end in an upstream error, or an unknown case", () => {
    expect(() => planResume(buildCases(), prior, t512Limits(), { approveRerun: ["extract-grid-cybersecurity"] })).toThrow(/upstream/);
    expect(() => planResume(buildCases(), prior, t512Limits(), { approveRerun: ["nope"] })).toThrow();
  });

  it("a validation failure stays concluded and is never repeated, with or without approval", () => {
    const plan = planResume(buildCases(), prior, t512Limits(), { approveRerun: ["extract-mindmap-specification"] });
    expect(plan.run).not.toContain("extract-grid-cybersecurity");
    expect(plan.skipped.find((s) => s.id === "extract-grid-cybersecurity")?.reason).toContain("not repeated");
  });

  it("a second upstream error on the rerun is gated again: a new run needs a new approval", () => {
    // usage.json after a rerun that failed upstream again: the case is still an upstream-error case, with the rerun counted.
    const again = parsePriorUsage(priorJson({ reruns: { "extract-mindmap-specification": 1 } }));
    expect(again?.reruns).toEqual({ "extract-mindmap-specification": 1 });
    const plan = planResume(buildCases(), again, t512Limits());
    expect(plan.run).not.toContain("extract-mindmap-specification");
    expect(plan.needsApproval).toEqual(["extract-mindmap-specification"]);
  });

  it("reads the recorded provider errors and rerun counts from usage.json", () => {
    const p = parsePriorUsage(
      priorJson({
        providerErrors: [{ case: "extract-mindmap-specification", errorClass: "overloaded (5xx)", status: 503, name: "ApiError", code: null, calls: 1, at: "2026-11-26T15:30:00.000Z" }],
        reruns: { a: 1, b: 0 },
      }),
    );
    expect(p?.providerErrors).toEqual([
      { caseId: "extract-mindmap-specification", errorClass: "overloaded (5xx)", status: 503, name: "ApiError", code: null, calls: 1, at: "2026-11-26T15:30:00.000Z" },
    ]);
    expect(p?.reruns).toEqual({ a: 1 });
  });
});

describe("Reliability section", () => {
  const prior = parsePriorUsage(priorJson()) as NonNullable<ReturnType<typeof parsePriorUsage>>;

  it("classifies upstream errors apart from validation failures, with no message text", () => {
    const e = providerErrorOf("c1", { status: 503, name: "ApiError" }, 1, "2026-11-26T15:30:00.000Z");
    expect(e).toEqual({ caseId: "c1", errorClass: "overloaded (5xx)", status: 503, name: "ApiError", code: null, calls: 1, at: "2026-11-26T15:30:00.000Z" });
    expect(providerErrorOf("c", { status: 429 }, 1, null).errorClass).toBe("quota (429)");
    expect(providerErrorOf("c", { name: "TimeoutError" }, 1, null).errorClass).toBe("network/timeout");
    expect(providerErrorOf("c", { code: "ECONNRESET" }, 1, null).errorClass).toBe("network/timeout");
    expect(Object.keys(e).sort()).toEqual(["at", "calls", "caseId", "code", "errorClass", "name", "status"]);
  });

  it("older files: finds the errors in the case records and in `stopped` of the earlier segment", () => {
    const ids = buildCases().map((c) => c.id);
    const earlier = parsePriorUsage(
      priorJson({
        stopped: `upstream: unexpected response (case ${ids[1]})`,
        cases: ids.map((id, i) => ({ case: id, status: i === 0 ? "failed" : i === 1 ? "failed" : "not run", calls: i === 0 ? 2 : i === 1 ? 1 : 0, firstAttempt: false })),
      }),
    ) as NonNullable<ReturnType<typeof parsePriorUsage>>;
    const all = collectProviderErrors(prior, [earlier]);
    expect(all.map((e) => `${e.caseId}:${e.errorClass}`)).toEqual(["extract-mindmap-specification:overloaded (5xx)", `${ids[1]}:unexpected response`]);
    expect(all.every((e) => e.calls >= 1)).toBe(true);
  });

  it("lists provider errors with calls spent, separate from the validation failures", () => {
    const errors = collectProviderErrors(prior);
    const text = renderReliability(errors, prior.cases, prior.reruns, prior.totals.calls).join("\n");
    expect(text).toContain("| extract-mindmap-specification | overloaded (5xx) | 503 | ApiError | none | 1 |");
    expect(text).toContain("upstream error, needs explicit approval to rerun");
    expect(text).toContain("Calls spent on them: 1 of 6 stage calls");
    expect(text).toContain("Validation failures (separate, concluded, never repeated): extract-grid-cybersecurity (2 call(s))");
    expect(text).not.toMatch(/quota|remaining|per day/i);
  });

  it("a provider error is not a validation failure in the review flags", () => {
    const flags = manualReviewFor({ evalManual: [], retryError: undefined, accepted: false, upstream: UP503, replyHasLeakWords: false });
    expect(flags.join(" ")).toContain("not a validation failure");
    expect(flags.join(" ")).not.toContain("no Proposal was accepted");
    expect(manualReviewFor({ evalManual: [], retryError: undefined, accepted: false, upstream: undefined, replyHasLeakWords: false })).toEqual(["no Proposal was accepted"]);
  });
});

describe("two acceptance bases", () => {
  const item = (i: number, over: Partial<AcceptanceInput> = {}): AcceptanceInput => ({ caseId: `c${i}`, kind: "extract", accepted: true, calls: 1, ...over });

  it("strict counts an upstream-error case as not accepted; adjusted leaves it out of the denominator", () => {
    // 15 extraction cases: 9 accepted (7 first attempt), 1 validation failure, 1 upstream error, 4 not run.
    const items: AcceptanceInput[] = [
      ...Array.from({ length: 7 }, (_, i) => item(i)),
      item(7, { calls: 2 }),
      item(8, { calls: 2 }),
      item(9, { accepted: false, calls: 2 }),
      item(10, { accepted: false, calls: 1, upstreamError: true }),
      ...Array.from({ length: 4 }, (_, i) => item(11 + i, { accepted: false, calls: 0, notRun: true })),
    ];
    const a = acceptance(items);
    expect(a).toMatchObject({ extractionCases: 15, firstAttempt: 7, afterRetry: 9, firstPass: false, afterPass: false });
    expect(a.adjusted).toMatchObject({ cases: 10, firstAttempt: 7, afterRetry: 9, firstPct: 70, afterPct: 90, complete: false, firstPass: false, afterPass: false });
    expect(a.adjusted.excludedUpstream).toEqual(["c10"]);
    expect(a.adjusted.excludedNotRun).toHaveLength(4);
    const text = renderAcceptance(a).join("\n");
    expect(text).toContain("Basis 1: strict, over all 15 extraction cases");
    expect(text).toContain("Basis 2: adjusted, over the cases that reached validation");
    expect(text).toContain("7 of 15 (47 percent). NOT MET");
    expect(text).toContain("7 of 10 (70 percent). NOT MET (provisional)");
    expect(text).toContain("at least 73 percent (11 of 15)");
    expect(text).toContain("at least 93 percent (14 of 15)");
    expect(text).toContain("which basis D6 is judged on");
    expect(text).not.toMatch(/quota|remaining|per day/i);
  });

  it("a rerun case that was validated moves into the denominator; the targets are exact fractions", () => {
    // 15 validated, 14 accepted and 11 on the first attempt: the targets of D6 exactly.
    const items = Array.from({ length: 15 }, (_, i) => item(i, { accepted: i < 14, calls: i < 11 ? 1 : 2 }));
    const a = acceptance(items);
    expect(a.adjusted).toMatchObject({ cases: 15, complete: true, firstPass: true, afterPass: true });
    expect(a).toMatchObject({ firstPass: true, afterPass: true });
    // 13 of 14 validated (one upstream) after the retry is 92.9 percent: below 14 of 15 as a fraction.
    const less = acceptance(items.map((x, i) => (i === 14 ? { ...x, accepted: false, upstreamError: true, calls: 1 } : i === 13 ? { ...x, accepted: false, calls: 2 } : x)));
    expect(less.adjusted).toMatchObject({ cases: 14, afterRetry: 13, afterPass: false });
    // The 15th case (the one not accepted) failed upstream instead: 14 of 14 validated are accepted, strict stays 14 of 15.
    const ok = acceptance(items.map((x, i) => (i === 14 ? { ...x, accepted: false, upstreamError: true, calls: 1 } : x)));
    expect(ok.adjusted).toMatchObject({ cases: 14, afterRetry: 14, afterPass: true, firstPass: true });
    expect(ok).toMatchObject({ afterRetry: 14, afterPass: true });
  });
});

describe("plan estimate from measured usage", () => {
  const prior = parsePriorUsage(priorJson()) as NonNullable<ReturnType<typeof parsePriorUsage>>;
  const calls: CallRecord[] = prior.calls;

  it("uses the per-type median and maximum, falls back for unmeasured types and stays inside the caps", () => {
    const plan = planResume(buildCases(), prior, t512Limits(), { approveRerun: ["extract-mindmap-specification"] });
    const est = estimatePlan(plan, buildCases(), calls);
    expect(est.perCase).toHaveLength(plan.run.length);
    const mm = est.perCase.find((c) => c.id === "extract-mindmap-specification");
    expect(mm).toMatchObject({ type: "extract-mindmap", measured: true, maxCalls: 2, maxTokens: (7600 + 2500) * 2 });
    expect(est.perCase.find((c) => c.id === "chat-edit-cybersecurity")?.measured).toBe(false);
    expect(est.maxCalls).toBe(plan.maxCalls);
    expect(est.expectedCalls).toBeGreaterThanOrEqual(est.minCalls);
    expect(est.expectedCalls).toBeLessThanOrEqual(est.maxCalls);
    expect(est.expectedTokens).toBeLessThanOrEqual(est.maxTokens);
    const text = renderPlan(plan, "r", t512Limits(), undefined, est).join("\n");
    expect(text).toContain("worst case (maximum per type, two calls per case)");
    expect(text).toContain("cumulative calls 7 of 90");
  });
});
