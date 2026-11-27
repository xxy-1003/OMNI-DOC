/**
 * T5.12 preparation: resume bookkeeping, cap enforcement across a resume, the corrected ledger comparison for
 * errored calls, and the retry feedback of the production pipeline. Mock data and a mock provider only:
 * no network, no key, no files outside a temporary folder.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OmniDocumentSchema } from "../../shared/document/schema";
import { ChatRequestSchema, type ChatRequest } from "../../shared/assistant/changeSet";
import type { OmniDocument } from "../core/document/types";
import { LiveCounters } from "../../server/src/live/liveHarness";
import {
  buildCases,
  isConcluded,
  parsePriorUsage,
  planResume,
  previousErrorOf,
  renderPlan,
  replaceLedgerSection,
  t512Limits,
  verifyLedger,
  type CallRecord,
} from "../../server/src/live/extractEval";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { buildChatPrompt } from "../../server/src/services/assistantPrompt";

const REPO = path.resolve(__dirname, "..", "..");

function loadDoc(file: string): OmniDocument {
  const raw = JSON.parse(fs.readFileSync(path.join(REPO, file), "utf8")) as Record<string, unknown>;
  return OmniDocumentSchema.parse({ views: {}, relationships: [], ...raw }) as OmniDocument;
}

/** usage.json as the runner wrote it after the first segment of the stage: two Grid calls, one errored Mind Map call. */
function priorJson(overrides: Record<string, unknown> = {}): unknown {
  const ids = buildCases().map((c) => c.id);
  return {
    runId: "20261126-151027-5148f",
    stopped: "upstream: unexpected response (case extract-mindmap-cybersecurity)",
    calls: [
      { index: 1, case: ids[0], type: "extract-grid", attempt: 1, promptChars: 27196, inputTokens: 7717, outputTokens: 725, thinkingTokens: 0, totalTokens: 8442, reportedTotalTokens: 8442, ms: 5826 },
      { index: 2, case: ids[0], type: "extract-grid", attempt: 2, promptChars: 27590, inputTokens: 7812, outputTokens: 546, thinkingTokens: 0, totalTokens: 8358, reportedTotalTokens: 8358, ms: 5426 },
    ],
    totals: { calls: 3, inputTokens: 15529, outputTokens: 1271, thinkingTokens: 0, totalTokens: 16800, costUsd: 0.0078362 },
    cases: ids.map((id, i) => ({ case: id, status: i < 2 ? "failed" : "not run", calls: i === 0 ? 2 : i === 1 ? 1 : 0, firstAttempt: false })),
    ...overrides,
  };
}

describe("resume plan", () => {
  const prior = parsePriorUsage(priorJson());

  it("reads the earlier segment, counting the errored call as a call without a record", () => {
    expect(prior).not.toBeNull();
    expect(prior?.totals.calls).toBe(3);
    expect(prior?.calls).toHaveLength(2);
    expect(prior?.failedCalls).toBe(1);
  });

  it("resumes at the Mind Map case, keeps the concluded Grid failure and never repeats it", () => {
    const plan = planResume(buildCases(), prior, t512Limits());
    expect(plan.run[0]).toBe("extract-mindmap-cybersecurity");
    expect(plan.run).not.toContain("extract-grid-cybersecurity");
    expect(plan.skipped).toEqual([{ id: "extract-grid-cybersecurity", reason: expect.stringContaining("not repeated") }]);
    expect(plan.run).toHaveLength(17);
    expect(plan.maxCalls).toBe(34);
    expect(plan.left.stageCalls).toBe(33);
    expect(plan.left.runCalls).toBe(86);
    expect(plan.fitsStageCap).toBe(false);
    expect(renderPlan(plan, "20261126-151027-5148f", t512Limits()).join("\n")).toContain("maximum calls if every case needs its retry: 34");
  });

  it("skips accepted cases and cases failed after both attempts, and decides legacy failures by their call count", () => {
    expect(isConcluded({ id: "a", status: "accepted", calls: 1, firstAttempt: true })).toBe(true);
    expect(isConcluded({ id: "a", status: "failed", calls: 2, firstAttempt: false })).toBe(true);
    expect(isConcluded({ id: "a", status: "failed", calls: 1, firstAttempt: false })).toBe(false);
    expect(isConcluded({ id: "a", status: "failed", calls: 2, firstAttempt: false, upstream: "status 503, error name ApiError, code none" })).toBe(false);
    expect(isConcluded({ id: "a", status: "not run", calls: 0, firstAttempt: false })).toBe(false);
    const ids = buildCases().map((c) => c.id);
    const done = parsePriorUsage(
      priorJson({ cases: ids.map((id, i) => ({ case: id, status: i === 2 ? "accepted" : i < 2 ? "failed" : "not run", calls: i === 0 ? 2 : i === 1 ? 1 : i === 2 ? 1 : 0, firstAttempt: i === 2 })) }),
    );
    const plan = planResume(buildCases(), done, t512Limits());
    expect(plan.skipped.map((s) => s.id)).toEqual(["extract-grid-cybersecurity", "extract-flowchart-cybersecurity"]);
    expect(plan.run).toContain("extract-mindmap-cybersecurity");
  });

  it("--from forces that case, skips every earlier case, and refuses an unknown case", () => {
    const plan = planResume(buildCases(), prior, t512Limits(), { from: "extract-flowchart-cybersecurity" });
    expect(plan.run[0]).toBe("extract-flowchart-cybersecurity");
    expect(plan.skipped.map((s) => s.reason)).toEqual(["before --from", "before --from"]);
    expect(() => planResume(buildCases(), prior, t512Limits(), { from: "nope" })).toThrow();
  });

  it("a fresh run plan is all 18 cases and 36 calls at most", () => {
    const plan = planResume(buildCases(), null, t512Limits());
    expect(plan.run).toHaveLength(18);
    expect(plan.maxCalls).toBe(36);
    expect(plan.fitsStageCap).toBe(true);
  });

  it("rejects a usage file with the wrong shape", () => {
    expect(parsePriorUsage({ runId: 1 })).toBeNull();
    expect(parsePriorUsage(null)).toBeNull();
  });
});

describe("caps across a resume", () => {
  const prior = parsePriorUsage(priorJson());
  const seeded = (): LiveCounters => {
    const c = new LiveCounters(t512Limits());
    c.seed((prior as NonNullable<typeof prior>).totals);
    return c;
  };

  it("keeps the cumulative counters and allows exactly 33 more calls under the stage cap of 36", () => {
    const c = seeded();
    expect(c.calls).toBe(3);
    expect(c.totalTokens).toBe(16_800);
    for (let i = 0; i < 33; i += 1) {
      expect(c.beforeCall()).toBeNull();
      c.noteCall();
    }
    expect(c.calls).toBe(36);
    expect(c.beforeCall()).toBe("limit-calls");
  });

  it("stops on the stage token cap and on the stage cost cap counting what was used before the resume", () => {
    const tokens = seeded();
    tokens.seed({ ...tokens, calls: 3, totalTokens: 419_000 });
    expect(tokens.record({ promptTokens: 1_500, candidatesTokens: 500, totalTokens: 2_000 })).toBe("limit-tokens");
    const cost = seeded();
    cost.seed({ ...cost, costUsd: 0.329 });
    expect(cost.record({ promptTokens: 1_000, candidatesTokens: 1_000, totalTokens: 2_000 })).toBe("limit-cost");
  });

  it("the cumulative caps are reduced by the preflight and by the earlier segment", () => {
    const limits = t512Limits();
    expect(limits.runCalls).toBe(89);
    expect(limits.runTokens).toBe(1_000_000 - 18);
    expect(limits.runCostUsd).toBeCloseTo(1.5 - 0.0000164, 10);
    const plan = planResume(buildCases(), prior, limits);
    expect(plan.left.runCalls).toBe(86);
    expect(plan.left.runTokens).toBe(1_000_000 - 18 - 16_800);
    expect(plan.left.stageCostUsd).toBeCloseTo(0.33 - 0.0078362, 10);
  });
});

describe("ledger comparison with errored calls", () => {
  const call = (index: number, p: number, c: number, total: number): CallRecord => ({
    index, caseId: "x", type: "extract-grid", attempt: index === 1 ? 1 : 2, promptChars: 1, inputTokens: p, outputTokens: c, thinkingTokens: 0,
    reportedTotal: total, raw: { promptTokens: p, candidatesTokens: c, thoughtsTokens: 0, totalTokens: total }, ms: 1, malformed: false, truncated: false,
  });
  const calls = [call(1, 7717, 725, 8442), call(2, 7812, 546, 8358)];
  const cost = (15_529 * 0.3 + 1_271 * 2.5) / 1_000_000;
  const counters = { calls: 3, inputTokens: 15_529, outputTokens: 1_271, thinkingTokens: 0, totalTokens: 16_800, costUsd: cost };
  const ledger = { requests: 2, inputTokens: 15_529, outputTokens: 1_271, costUsd: cost };

  it("recomputes the spend of the real run at 0.30 and 2.50 USD per million", () => {
    expect(cost).toBeCloseTo(0.0078362, 9);
  });

  it("matches when the counter is compared with records plus the errored call", () => {
    const r = verifyLedger(calls, ledger, counters, undefined, 1);
    expect(r.ok).toBe(true);
    expect(r.lines.join("\n")).toContain("records plus 1 errored call(s) without usage: 3 vs 3");
  });

  it("still reports a real mismatch: a counter that is off by one call, or a ledger that is missing a request", () => {
    expect(verifyLedger(calls, ledger, { ...counters, calls: 4 }, undefined, 1).ok).toBe(false);
    expect(verifyLedger(calls, { ...ledger, requests: 1 }, counters, undefined, 1).ok).toBe(false);
    // Without the errored-call count the old false mismatch appears, which is why the runner passes it.
    expect(verifyLedger(calls, ledger, counters).ok).toBe(false);
  });

  it("replaces only the ledger section of a report and appends the correction note", () => {
    const report = ["# R", "", "## Calls", "", "text", "", "## Ledger verification", "", "Result: MISMATCH", "", "- MISMATCH: x", "", "## Acceptance", "", "kept", ""].join("\n");
    const out = replaceLedgerSection(report, verifyLedger(calls, ledger, counters, undefined, 1), "## Correction (offline, report only)\n\nnote");
    expect(out).toContain("Result: MATCH");
    expect(out).not.toContain("Result: MISMATCH");
    expect(out).toContain("## Calls\n\ntext");
    expect(out).toContain("## Acceptance\n\nkept");
    expect(out.trimEnd().endsWith("note")).toBe(true);
    expect(() => replaceLedgerSection("# no section", verifyLedger(calls, ledger, counters, undefined, 1), "n")).toThrow();
  });
});

describe("retry feedback of the production pipeline", () => {
  const doc = loadDoc("fixtures/sandbox/cybersecurity.json");
  const request: ChatRequest = ChatRequestSchema.parse({
    message: "Extract the terms and their descriptions into a grid.",
    view: "grid",
    document: doc,
    history: [],
  });
  const items = (id: string): string[] => doc.blocks.find((b) => b.id === id)?.content as string[];
  const risk = (i: number): [string, string, string] => {
    const text = items("block-4")[i];
    const [term, ...rest] = text.split(": ");
    return [term, rest.join(": "), text];
  };
  const practice = (i: number, term: string): [string, string, string] => [term, items("block-6")[i], items("block-6")[i]];
  const response = (rows: [string, string, string][], blockOf: (i: number) => string, extra: unknown[] = []): string =>
    JSON.stringify({
      intent: "extract",
      targetView: "grid",
      tabular: true,
      reply: "Added a table.",
      operations: [
        ...extra,
        {
          op: "addBlock",
          block: {
            id: "new-2",
            type: "table",
            content: { columns: ["Term", "Description"], rows: rows.map((r) => [r[0], r[1]]) },
            sources: rows.map((r, i) => ({ blockId: blockOf(i), itemText: r[2] })),
          },
        },
      ],
    });
  const risks = [0, 1, 2, 3].map(risk);
  const blockOf = (i: number): string => (i < 4 ? "block-4" : "block-6");
  const firstRows = [...risks, practice(0, "Multi-Factor Authentication (MFA)"), practice(1, "Password Manager"), practice(2, "Email Verification"), practice(3, "Data Backup")];

  it("states the rules of the retry only on the retry, and the error stays readable for the harness", () => {
    const first = buildChatPrompt({ request, attempt: 1 });
    const second = buildChatPrompt({ request, attempt: 2, previousError: "The output was not valid JSON." });
    expect(first).not.toContain("Retry rules");
    expect(second).toContain("Retry rules");
    expect(second).toContain("Keep every row, item and block of your previous answer that the error does not name");
    expect(second).toContain("Grid: table");
    expect(second).not.toContain("Grid: heading");
    expect(previousErrorOf(second)).toBe("The output was not valid JSON.");
  });

  it("lists the block types of every view the request may target", () => {
    const convert: ChatRequest = ChatRequestSchema.parse({ ...request, view: "text", message: "Convert this list into a mind map." });
    const text = buildChatPrompt({ request: convert, attempt: 2, previousError: "x" });
    expect(text).toContain("Text: heading, paragraph, list");
    expect(text).toContain("Mind Map: concept");
  });

  it("with a mock provider: the invented label is still rejected, and a retry that fixes only that row is accepted", async () => {
    const prompts: string[] = [];
    const fixed = [...firstRows.slice(0, 7), practice(3, "Back up files")];
    const answers = [response(firstRows, blockOf), response(fixed, blockOf)];
    const provider = {
      generateJson: async ({ prompt }: { prompt: string }): Promise<string> => {
        prompts.push(prompt);
        return answers[prompts.length - 1];
      },
    };
    const result = await runAssistant({ request, provider });
    expect(prompts).toHaveLength(2);
    expect(previousErrorOf(prompts[1])).toContain("Data Backup");
    expect(prompts[1]).toContain("Retry rules");
    expect(result.ok).toBe(true);
    if (result.ok) {
      const table = result.changeSet.operations.find((o) => o.op === "addBlock" && o.block.type === "table");
      const rows = table && table.op === "addBlock" ? (table.block.content as { rows: string[][] }).rows : [];
      expect(rows).toHaveLength(8);
    }
  });

  it("with a mock provider: a retry that adds a Text-owned heading is still rejected (no validator was relaxed)", async () => {
    const heading = { op: "addBlock", block: { id: "new-1", type: "heading", content: "Cybersecurity Risks", level: 1, sources: [{ blockId: "block-3" }] } };
    const answers = [response(firstRows, blockOf), response(risks, () => "block-4", [heading])];
    let n = 0;
    const provider = { generateJson: async (): Promise<string> => answers[n++] };
    const result = await runAssistant({ request, provider });
    expect(result.ok).toBe(false);
    expect(n).toBe(2);
  });
});
