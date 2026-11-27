/**
 * T11.3 preparation: stage parameters of the live extraction runner, the H6 rule for chat-update,
 * and the comparison section against the T5.12 run. Pure data, no network, no key.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OmniDocumentSchema } from "../../shared/document/schema";
import type { ChangeSet } from "../../shared/assistant/changeSet";
import type { OmniDocument } from "../core/document/types";
import { extractMindMap } from "../core/views/extract/mindmap";
import { LiveCounters } from "../../server/src/live/liveHarness";
import {
  buildCases,
  caseResultOf,
  estimatePlan,
  evaluateAssertions,
  planResume,
  renderComparison,
  stageConfig,
  t512Limits,
  T113_PRIOR,
  T511_PRIOR,
  T512_RUN_ID,
  type CallRecord,
  type PriorCase,
  type PriorState,
} from "../../server/src/live/extractEval";

const REPO = path.resolve(__dirname, "..", "..");
const doc = OmniDocumentSchema.parse({
  views: {},
  relationships: [],
  ...(JSON.parse(fs.readFileSync(path.join(REPO, "fixtures/sandbox/cybersecurity.json"), "utf8")) as Record<string, unknown>),
}) as OmniDocument;

function asAi(changeSet: ChangeSet): ChangeSet {
  return {
    operations: changeSet.operations.map((op) =>
      op.op === "addBlock" && op.block.origin ? { ...op, block: { ...op.block, origin: { ...op.block.origin, method: "ai" as const } } } : op,
    ),
  };
}

describe("stage parameters", () => {
  it("T5.12 keeps the preflight baseline and T11.3 uses the cumulative baseline", () => {
    expect(stageConfig(undefined).prior).toEqual(T511_PRIOR);
    const s = stageConfig("T11.3");
    expect(s.prior).toEqual(T113_PRIOR);
    expect(s.baselineRunId).toBe(T512_RUN_ID);
    expect(() => stageConfig("T9.9")).toThrow(/Unknown stage/);
  });

  it("T11.3 caps: stage 36 calls, 420,000 tokens, 0.33 USD; cumulative caps leave 58 calls, 727,008 tokens, 1.32319 USD", () => {
    const l = t512Limits(stageConfig("T11.3").prior);
    expect([l.stageCalls, l.stageTokens, l.stageCostUsd]).toEqual([36, 420_000, 0.33]);
    expect(l.runCalls).toBe(58);
    expect(l.runTokens).toBe(727_008);
    expect(l.runCostUsd).toBeCloseTo(1.32319, 10);
    const c = new LiveCounters(l);
    for (let i = 0; i < 36; i++) {
      expect(c.beforeCall()).toBeNull();
      c.noteCall();
    }
    expect(c.beforeCall()).toBe("limit-calls");
  });

  it("a new T11.3 plan runs all 18 cases with at most 36 calls", () => {
    const plan = planResume(buildCases(), null, t512Limits(T113_PRIOR));
    expect(plan.run).toHaveLength(18);
    expect(plan.skipped).toHaveLength(0);
    expect(plan.maxCalls).toBe(36);
    expect(plan.fitsStageCap).toBe(true);
    const calls: CallRecord[] = buildCases().flatMap((c, i) => [
      { index: i, caseId: c.id, type: c.kind === "extract" ? `extract-${c.targetView}` : `chat-${c.kind}`, attempt: 1 as const, promptChars: 1, inputTokens: 7000, outputTokens: 900, thinkingTokens: 0, reportedTotal: 7900, raw: undefined, ms: 1, malformed: false, truncated: false },
    ]);
    expect(estimatePlan(plan, buildCases(), calls).minCalls).toBe(18);
  });
});

describe("H6 for chat-update", () => {
  const flat: ChangeSet = (() => {
    const set = asAi(extractMindMap(doc).changeSet);
    return { operations: set.operations.filter((op) => op.op !== "addRelationship") };
  })();
  const base = { before: doc, jsonBefore: "x", jsonAfter: "x", changeSet: flat, reply: "ok", docKey: "cybersecurity" as const, targetView: "mindmap" as const };

  it("is not applicable for an update", () => {
    const h6 = evaluateAssertions({ ...base, kind: "update", updateBlockIds: [] }).results.find((r) => r.id === "H6");
    expect(h6?.status).toBe("na");
  });

  it("still fails for a flat mind map extraction", () => {
    const h6 = evaluateAssertions({ ...base, kind: "extract" }).results.find((r) => r.id === "H6");
    expect(h6?.status).toBe("fail");
  });
});

describe("comparison with T5.12", () => {
  const specs = buildCases();
  const mk = (runId: string, f: (id: string) => Partial<PriorCase>): PriorState => {
    const cases: PriorCase[] = specs.map((c) => ({ id: c.id, status: "accepted", calls: 1, firstAttempt: true, ...f(c.id) }));
    const calls: CallRecord[] = cases.map((c, i) => ({ index: i, caseId: c.id, type: "x", attempt: 1, promptChars: 1, inputTokens: 1000, outputTokens: 100, thinkingTokens: 0, reportedTotal: 1100, raw: undefined, ms: 1, malformed: false, truncated: false }));
    return { runId, stopped: null, calls, totals: { calls: calls.length, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, totalTokens: 1100 * calls.length, costUsd: 0.1 }, failedCalls: 0, cases, providerErrors: [], reruns: {} };
  };

  it("classifies case results", () => {
    expect(caseResultOf({ id: "a", status: "accepted", calls: 1, firstAttempt: true })).toBe("accepted first attempt");
    expect(caseResultOf({ id: "a", status: "accepted", calls: 2, firstAttempt: false })).toBe("accepted after retry");
    expect(caseResultOf({ id: "a", status: "failed", calls: 1, firstAttempt: false, upstream: "status 503, error name ApiError, code none" })).toBe("provider error");
    expect(caseResultOf({ id: "a", status: "failed", calls: 2, firstAttempt: false })).toBe("failed validation");
    expect(caseResultOf(undefined)).toBe("not run");
  });

  it("is within the rule when the repeat is worse by one call and breaks it at two", () => {
    const base = mk("base", (id) => (id === "extract-grid-notes" ? { calls: 2, firstAttempt: false } : {}));
    const one = mk("cur", (id) => (id === "extract-grid-notes" || id === "extract-grid-procedure" ? { calls: 2, firstAttempt: false } : {}));
    const text = renderComparison(one, base, "T11.3", "T5.12").join("\n");
    expect(text).toContain("| extract-grid-procedure | accepted first attempt | accepted after retry |");
    expect(text).toContain("within the rule (first attempt, worse by 1)");
    const two = mk("cur2", (id) => (["extract-grid-notes", "extract-grid-procedure", "extract-flowchart-notes"].includes(id) ? { calls: 2, firstAttempt: false } : {}));
    expect(renderComparison(two, base, "T11.3", "T5.12").join("\n")).toContain("RULE BROKEN (first attempt, worse by 2)");
  });

  it("counts provider errors as non-quality failures and shows failed H assertions", () => {
    const base = mk("base", () => ({}));
    const cur = mk("cur", (id) =>
      id === "extract-mindmap-notes"
        ? { status: "failed", calls: 1, firstAttempt: false, upstream: "status 503, error name ApiError, code none", failedAssertions: [{ id: "H6", name: "n", status: "fail", detail: "d" }] }
        : {},
    );
    const text = renderComparison(cur, base, "T11.3", "T5.12").join("\n");
    expect(text).toContain("| extract-mindmap-notes | accepted first attempt | provider error | none | H6 |");
    expect(text).toContain("within the rule (non-quality failures, worse by 1)");
  });
});
