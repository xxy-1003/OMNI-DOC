/**
 * Opt-in live extraction evaluation runner (T5.12). Not part of the test run.
 *
 *   tsx scripts/liveExtract.ts dry-run                 no network, no key: prompt sizes gate (S11)
 *   OMNI_LIVE=1 tsx scripts/liveExtract.ts run         up to 36 Gemini calls (18 cases, one retry each at most)
 *   tsx scripts/liveExtract.ts scan <run-id>           leak scan of an existing run directory
 *
 * Every call goes through the real pipeline (runAssistant: prompt, validators, one retry) and the
 * real gateway, with the plan 5.1 values. The SDK never retries. Artifacts are written only under
 * .sandbox/live/<run-id>/. The key is read from the process environment (dotenv loads server/.env
 * inside this process) and is never printed or written. Nothing here edits production code.
 */
import dotenv from "dotenv";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OmniDocumentSchema } from "../../shared/document/schema";
import { ChatRequestSchema, type ChatRequest } from "../../shared/assistant/changeSet";
import { applyChangeSet } from "../../src/core/document/changeSet";
import type { OmniDocument } from "../../src/core/document/types";
import { extractFlowchart } from "../../src/core/views/extract/flowchart";
import { extractGrid } from "../../src/core/views/extract/grid";
import { extractMindMap } from "../../src/core/views/extract/mindmap";
import type { ExtractionResult } from "../../src/core/views/extract/types";
import { createAiGateway, type AiGateway } from "../src/gateway/aiGateway";
import {
  acceptance,
  buildCases,
  changeSetToText,
  classifyValidationError,
  DOCS,
  collectProviderErrors,
  documentToText,
  editSourceForUpdate,
  estimatePlan,
  evaluateAssertions,
  failedAssertions,
  hasStopViolation,
  manualReviewFor,
  MAX_OUTPUT_TOKENS,
  paceWaitMs,
  parsePriorUsage,
  planResume,
  previousErrorOf,
  providerErrorOf,
  quotaWords,
  renderAcceptance,
  renderAssertions,
  renderPlan,
  renderReliability,
  renderUsageTable,
  ruleContextOf,
  stopReason,
  renderComparison,
  stageConfig,
  t512Limits,
  typeOfCase,
  upstreamText,
  usageByType,
  verifyLedger,
  writeNestedArtifact,
  type AssertionResult,
  type ProviderErrorRecord,
  type CallRecord,
  type CaseSpec,
  type DocKey,
  type DocSpec,
  type LedgerTotals,
  type PriorCase,
  type PriorState,
  type StageConfig,
  type TokenEntry,
} from "../src/live/extractEval";
import {
  assertLiveOptIn,
  classifyUpstream,
  formatPromptSizes,
  LiveCounters,
  LiveRefusal,
  newRunId,
  observeUpstream,
  OFFICIAL_PRICE,
  openRunDirs,
  prepareRunDirs,
  rawFromMetadata,
  redact,
  scanForLeaks,
  scanRunDir,
  sizeOf,
  writeArtifact,
  type CoarseOutcome,
  type PromptSize,
  type RedactionContext,
  type UpstreamObservation,
} from "../src/live/liveHarness";
import { createGeminiProvider, createGeminiSdkClient, getChatModel, type GeminiLike } from "../src/services/aiProvider";
import { runAssistant, type PipelineResult } from "../src/services/assistantPipeline";
import { buildChatPrompt } from "../src/services/assistantPrompt";
import { prepareUpdate } from "../src/services/extractionValidators";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(SERVER_DIR, "..");
const WALL_CLOCK_MS = 20 * 60_000;
const PACE_NEED_TOKENS = 30_000;
const NUMBER_FORMS = ["1.50", "1.5", "1,000,000", "1000000", "8,192", "8192", "2,000", "2000", "420,000", "420000"];
const PLANNED_OTHER: Record<string, number> = { edit: 6_900, convert: 7_760, update: 7_060 };
const OWNER = { ownerId: "live-harness", ip: "127.0.0.1" } as const;

/** The stage of this process: its name, the cumulative baseline the caps count from, and the run to compare with. Set once in main. */
let stage: StageConfig = stageConfig(undefined);

const logLines: string[] = [];
let redactionCtx: RedactionContext = { numbers: NUMBER_FORMS };
function out(line: string): void {
  const text = redact(line, redactionCtx);
  logLines.push(text);
  console.log(text);
}

// ---------------------------------------------------------------------------
// Documents and requests
// ---------------------------------------------------------------------------

function loadDoc(spec: DocSpec): OmniDocument {
  const raw = JSON.parse(readFileSync(path.join(REPO_ROOT, spec.file), "utf8")) as Record<string, unknown>;
  return OmniDocumentSchema.parse({ views: {}, relationships: [], ...raw }) as OmniDocument;
}

function docSpec(key: DocKey): DocSpec {
  const d = DOCS.find((x) => x.key === key);
  if (!d) throw new Error("unknown document");
  return d;
}

function buildRequest(c: CaseSpec, document: OmniDocument, updateBlockIds?: string[]): ChatRequest {
  return ChatRequestSchema.parse({
    message: c.message,
    view: c.view,
    document,
    history: [],
    ...(c.selectBlockIds ? { selectedContext: { blockIds: c.selectBlockIds } } : {}),
    ...(updateBlockIds ? { intent: "update", updateBlockIds } : {}),
  });
}

function ruleExtract(view: "grid" | "mindmap" | "flowchart", doc: OmniDocument): ExtractionResult {
  return view === "grid" ? extractGrid(doc) : view === "mindmap" ? extractMindMap(doc) : extractFlowchart(doc);
}

// ---------------------------------------------------------------------------
// Update sample preparation
// ---------------------------------------------------------------------------

interface UpdateTarget {
  docKey: DocKey;
  document: OmniDocument;
  blockId: string;
}

/** An AI-built derived block that cites a list, with its source edited by one sentence. */
function prepareUpdateTarget(base: OmniDocument, docKey: DocKey, changeSet: ExtractionResult["changeSet"]): UpdateTarget | null {
  const applied = applyChangeSet(base, changeSet);
  if (!applied.ok) return null;
  const withDerived = applied.document;
  for (const b of withDerived.blocks) {
    if (!b.origin || b.origin.method === "rule" || b.origin.method === "ai-new") continue;
    const edited = editSourceForUpdate(withDerived, b);
    if (!edited) continue;
    if (prepareUpdate(edited.document, [b.id]).ok) return { docKey, document: edited.document, blockId: b.id };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------

function dryRunSizes(): { sizes: PromptSize[]; allWithin: boolean; staticChars: number } {
  const sizes: PromptSize[] = [];
  const cases = buildCases();
  let staticChars = 0;
  for (const c of cases) {
    const spec = docSpec(c.docKey);
    const doc = loadDoc(spec);
    if (c.kind === "update") {
      const ruleSet = extractMindMap(loadDoc(docSpec("ai-education")));
      // The real update case uses an AI-built block. For sizing, relabel the rule block's method.
      const withAi: ExtractionResult["changeSet"] = {
        operations: ruleSet.changeSet.operations.map((op) =>
          op.op === "addBlock" && op.block.origin ? { ...op, block: { ...op.block, origin: { ...op.block.origin, method: "ai" as const } } } : op,
        ),
      };
      const target = prepareUpdateTarget(loadDoc(docSpec("ai-education")), "ai-education", withAi);
      if (!target) throw new Error("the dry run could not prepare the update sample");
      const prepared = prepareUpdate(target.document, [target.blockId]);
      if (!prepared.ok) throw new Error("the dry run update was refused");
      const req = buildRequest(c, target.document, [target.blockId]);
      sizes.push(sizeOf(`chat update, ${target.docKey} fixture`, buildChatPrompt({ request: req, attempt: 1, updatePlans: prepared.plans }), PLANNED_OTHER.update));
      continue;
    }
    const prompt = buildChatPrompt({ request: buildRequest(c, doc), attempt: 1 });
    if (staticChars === 0) {
      staticChars = buildChatPrompt({ request: buildRequest(c, { ...doc, blocks: [], relationships: [] }), attempt: 1 }).length;
    }
    const planned = c.kind === "extract" ? spec.planTokens : PLANNED_OTHER[c.kind];
    sizes.push(sizeOf(`${c.kind === "extract" ? `extract ${c.targetView}` : `chat ${c.kind}`}, ${c.docKey}`, prompt, planned));
  }
  return { sizes, allWithin: sizes.every((s) => s.withinGate), staticChars };
}

function sizesSection(): { text: string; allWithin: boolean } {
  const { sizes, allWithin, staticChars } = dryRunSizes();
  const max = sizes.reduce((m, s) => Math.max(m, s.estTokens), 0);
  const text = [
    "## Prompt sizes (dry run, no network)",
    "",
    formatPromptSizes(sizes),
    "",
    `Static part of every prompt (empty document): ${staticChars} characters, about ${Math.ceil(staticChars / 4)} tokens. Largest prompt: about ${max} tokens.`,
    `Gate result: ${allWithin ? "all 18 prompts within the gate (at most 1.3 times the planned size and at most 40,000 characters)" : "AT LEAST ONE PROMPT OUTSIDE THE GATE"}.`,
  ].join("\n");
  return { text, allWithin };
}

// ---------------------------------------------------------------------------
// Live run state
// ---------------------------------------------------------------------------

interface CaseState {
  caseId: string;
  type: string;
  calls: CallRecord[];
  responses: { attempt: 1 | 2; text: string }[];
  retryError: string | undefined;
  upstream: UpstreamObservation | undefined;
  /** ISO time of the upstream error (kept in usage.json, not the message). */
  upstreamAt: string | undefined;
  providerError: boolean;
  usageMissing: boolean;
  limit: ReturnType<LiveCounters["beforeCall"]>;
  malformed: boolean;
  truncated: boolean;
  blocked: boolean;
}

interface CaseOutcome {
  spec: CaseSpec;
  docKey: DocKey;
  status: "accepted" | "failed" | "not run" | "refused before call";
  calls: number;
  /** Status, error name and code (never the message) of an upstream error, when one happened. */
  upstream?: string;
  firstAttempt: boolean;
  assertions: AssertionResult[];
  warnings: string[];
  manualReview: string[];
  retryError: string | undefined;
  finalError: string | undefined;
  note: string | undefined;
  sheet: string | undefined;
  derivedCount: number;
  replyChars: number;
  gatewayEvents: string[];
}

const newState = (c: CaseSpec): CaseState => ({
  caseId: c.id,
  type: typeOfCase(c),
  calls: [],
  responses: [],
  retryError: undefined,
  upstream: undefined,
  upstreamAt: undefined,
  providerError: false,
  usageMissing: false,
  limit: null,
  malformed: false,
  truncated: false,
  blocked: false,
});

function isMalformed(text: string | undefined): boolean {
  if (typeof text !== "string" || text.trim() === "") return true;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v !== "object" || v === null || Array.isArray(v);
  } catch {
    return true;
  }
}

/** Replays one recorded response through the real pipeline, offline, to read the final validation error. */
async function finalErrorOf(request: ChatRequest, text: string): Promise<string | undefined> {
  let captured: string | undefined;
  let n = 0;
  const provider = {
    generateJson: async ({ prompt }: { prompt: string }): Promise<string> => {
      n += 1;
      if (n === 2) captured = previousErrorOf(prompt);
      return text;
    },
  };
  await runAssistant({ request, provider });
  return captured;
}

// ---------------------------------------------------------------------------
// Review sheet
// ---------------------------------------------------------------------------

function ruleSection(c: CaseSpec, doc: OmniDocument): string {
  if (c.kind === "edit" || c.kind === "update") return "Not applicable: the rule extractors cover Grid, Mind Map and Flowchart only.";
  const view = c.targetView === "grid" || c.targetView === "mindmap" || c.targetView === "flowchart" ? c.targetView : null;
  if (!view) return "Not applicable.";
  const r = ruleExtract(view, doc);
  return [
    `Blocks added: ${r.stats.blocksAdded}, links added: ${r.stats.relationshipsAdded}, items dropped: ${r.stats.dropped}.`,
    r.empty ? `Empty result: ${r.empty.reason}` : "",
    r.warnings.length > 0 ? `Warnings: ${r.warnings.join(" / ")}` : "",
    c.kind === "convert" ? "(Whole document, for reference; the AI output covers the selected part only.)" : "",
    "",
    "```",
    changeSetToText(r.changeSet, doc),
    "```",
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");
}

function sheetFor(o: CaseOutcome, doc: OmniDocument, result: PipelineResult | undefined, state: CaseState): string {
  const callLine = state.calls
    .map((k) => `attempt ${k.attempt}: input ${k.inputTokens}, output ${k.outputTokens}, thinking ${k.thinkingTokens}, ${k.ms} ms`)
    .join("; ");
  const proposal =
    result && result.ok
      ? ["Reply: " + result.reply, "", "```", changeSetToText(result.changeSet, doc), "```"].join("\n")
      : o.upstream
        ? `No Proposal: the provider returned an error (${o.upstream}). This is not a validation failure: nothing was validated.`
        : "No Proposal: the pipeline did not accept an output.";
  return [
    `# Review sheet: ${o.spec.id}`,
    "",
    `- Kind: ${o.spec.kind}, view: ${o.spec.view}, target view: ${o.spec.targetView}, document: ${o.docKey}`,
    `- Request: "${o.spec.message}"${o.spec.selectBlockIds ? ` (selected: ${o.spec.selectBlockIds.join(", ")})` : ""}`,
    `- Outcome: ${o.upstream && o.status !== "accepted" ? "upstream error (provider failed, not a validation failure)" : o.status}${o.status === "accepted" ? (o.firstAttempt ? " on the first attempt" : " after one retry") : ""}; provider calls: ${o.calls}`,
    `- Usage: ${callLine || "none"}`,
    "",
    "## Source text",
    "",
    "```",
    documentToText(doc),
    "```",
    "",
    "## Proposal (additions as plain text)",
    "",
    proposal,
    "",
    "## Hard assertions",
    "",
    o.assertions.length > 0 ? renderAssertions(o.assertions) : "Not evaluated (no Proposal).",
    "",
    "## Warnings",
    "",
    result && result.ok && result.warnings.length > 0 ? result.warnings.map((w) => `- Pipeline: ${w}`).join("\n") : "- Pipeline: none",
    o.warnings.length > 0 ? o.warnings.map((w) => `- Harness: ${w}`).join("\n") : "- Harness: none",
    "",
    "## Validation history",
    "",
    `- First attempt error: ${o.retryError ?? "none (the first attempt was accepted, or no retry happened)"}`,
    `- Final error after the retry: ${o.finalError ?? "none"}`,
    o.note ? `- Note: ${o.note}` : "",
    "",
    "## Rule extractor output (same document and view)",
    "",
    ruleSection(o.spec, doc),
    "",
    "## Needs manual review",
    "",
    o.manualReview.length > 0 ? o.manualReview.map((m) => `- ${m}`).join("\n") : "- Nothing flagged by the harness. Still read it.",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The live run
// ---------------------------------------------------------------------------

function readLedger(ledgerDir: string): LedgerTotals | null {
  try {
    const total: LedgerTotals = { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    const files = readdirSync(ledgerDir).filter((f) => /^ledger-.*\.json$/.test(f));
    if (files.length === 0) return null;
    for (const f of files) {
      const d = JSON.parse(readFileSync(path.join(ledgerDir, f), "utf8")) as LedgerTotals;
      total.requests += d.requests;
      total.inputTokens += d.inputTokens;
      total.outputTokens += d.outputTokens;
      total.costUsd += d.costUsd;
    }
    return total;
  } catch {
    return null;
  }
}

interface RunSummary {
  stopped: string | undefined;
  outcomes: CaseOutcome[];
  calls: CallRecord[];
  counters: LiveCounters;
  burst: TokenEntry[];
  startedAt: number;
  /** Calls that reached Google and came back with an error (no usage reported). */
  failedCalls: number;
  /** File names of the reports of earlier segments (a resumed run). */
  earlierReports?: string[];
  /** Provider errors of the stage, kept apart from validation failures. */
  providerErrors: ProviderErrorRecord[];
  /** Approved reruns of upstream-error cases (case id to count). */
  reruns: Record<string, number>;
  /** Set when the report is rebuilt offline: the wall clock of the original segment. */
  wallClockSeconds?: number;
}

/** The recorded state of a case from an earlier segment, as a case outcome (assertion detail is kept only for failures). */
function outcomeFromPrior(spec: CaseSpec, p: PriorCase | undefined): CaseOutcome {
  const status = p?.status === "accepted" || p?.status === "failed" || p?.status === "refused before call" ? p.status : "not run";
  return {
    spec,
    docKey: spec.docKey,
    status,
    calls: p?.calls ?? 0,
    firstAttempt: p?.firstAttempt ?? false,
    assertions: p?.failedAssertions ?? [],
    warnings: p?.warnings ?? [],
    manualReview: p?.manualReview ?? [],
    retryError: p?.retryError,
    finalError: p?.finalError,
    note: undefined,
    sheet: p?.sheet,
    derivedCount: 0,
    replyChars: 0,
    gatewayEvents: p?.gatewayEvents ?? [],
    ...(p?.upstream ? { upstream: p.upstream } : {}),
  };
}

/** Accepted extraction Proposals of an earlier segment, read back from proposals/ (the update case needs them). */
function loadAccepted(runDir: string, prior: PriorState): Map<string, { docKey: DocKey; changeSet: ExtractionResult["changeSet"] }> {
  const map = new Map<string, { docKey: DocKey; changeSet: ExtractionResult["changeSet"] }>();
  for (const c of buildCases()) {
    if (c.kind !== "extract" || prior.cases.find((p) => p.id === c.id)?.status !== "accepted") continue;
    try {
      const json = JSON.parse(readFileSync(path.join(runDir, "proposals", `${c.id}.json`), "utf8")) as { changeSet?: ExtractionResult["changeSet"] };
      if (json.changeSet) map.set(c.id, { docKey: c.docKey, changeSet: json.changeSet });
    } catch {
      // The update case then falls back to another accepted case, or is refused before a call.
    }
  }
  return map;
}

interface ResumeInput {
  prior: PriorState;
  /** Ids of the cases that make calls in this segment. Every other case keeps its recorded state. */
  runIds: ReadonlySet<string>;
  /** Cases in `runIds` that are explicitly approved reruns of an upstream error (once each). */
  rerunIds?: ReadonlySet<string>;
}

async function liveRun(key: string, model: string, dirs: { runId: string; runDir: string; ledgerDir: string }, resume?: ResumeInput, only?: ReadonlySet<string>): Promise<RunSummary> {
  const limits = t512Limits(stage.prior, stage.caps);
  const counters = new LiveCounters(limits);
  const events: string[] = [];
  const burst: TokenEntry[] = [];
  const allCalls: CallRecord[] = [];
  const outcomes: CaseOutcome[] = [];
  const options = { repoRoot: REPO_ROOT };
  let state = newState(buildCases()[0]);
  let stopNow: string | null = null;
  let failed = 0;
  const providerErrors: ProviderErrorRecord[] = [];
  const reruns: Record<string, number> = {};
  const startedAt = Date.now();
  if (resume) {
    providerErrors.push(...collectProviderErrors(resume.prior));
    Object.assign(reruns, resume.prior.reruns);
    // Every cap counts the whole stage: calls (errored ones included), tokens and spend of the earlier segment come first.
    counters.seed(resume.prior.totals);
    allCalls.push(...resume.prior.calls);
    failed = resume.prior.failedCalls;
    for (const c of buildCases()) {
      if (!resume.runIds.has(c.id)) outcomes.push(outcomeFromPrior(c, resume.prior.cases.find((p) => p.id === c.id)));
    }
  }

  const provider = createGeminiProvider({
    getApiKey: () => key,
    getModel: () => model,
    getMaxOutputTokens: () => MAX_OUTPUT_TOKENS,
    getThinkingLevel: () => "minimal",
    // Every call counted below is exactly one request: no provider-level retries either.
    retries: false,
    createClient: async (apiKey): Promise<GeminiLike> => {
      const inner = await createGeminiSdkClient(apiKey, { noRetry: true });
      return {
        models: {
          generateContent: async (args) => {
            const prompt = String(args.contents);
            const attempt: 1 | 2 = previousErrorOf(prompt) !== undefined ? 2 : 1;
            if (stopNow !== null || counters.beforeCall()) {
              state.blocked = true;
              throw new Error("blocked before the call");
            }
            counters.noteCall();
            const t0 = Date.now();
            let response: Awaited<ReturnType<GeminiLike["models"]["generateContent"]>>;
            try {
              response = await inner.models.generateContent(args);
            } catch (error) {
              state.upstream = observeUpstream(error);
              state.upstreamAt = new Date().toISOString();
              state.providerError = true;
              failed += 1;
              throw error;
            }
            const raw = rawFromMetadata(response.usageMetadata);
            const limit = counters.record(raw);
            const text = response.text ?? "";
            const candidates = raw?.candidatesTokens ?? 0;
            const thinking = raw?.thoughtsTokens ?? 0;
            const input = (raw?.promptTokens ?? 0) + (raw?.toolUseTokens ?? 0);
            const record: CallRecord = {
              index: counters.calls,
              caseId: state.caseId,
              type: state.type,
              attempt,
              promptChars: prompt.length,
              inputTokens: input,
              outputTokens: candidates,
              thinkingTokens: thinking,
              reportedTotal: raw?.totalTokens,
              raw,
              ms: Date.now() - t0,
              malformed: isMalformed(text),
              truncated: candidates + thinking >= MAX_OUTPUT_TOKENS,
            };
            state.calls.push(record);
            allCalls.push(record);
            burst.push({ t: t0, tokens: input + candidates + thinking });
            state.responses.push({ attempt, text });
            if (attempt === 2) state.retryError = previousErrorOf(prompt);
            if (limit === "usage-not-reported") {
              state.usageMissing = true;
              stopNow = "usage not reported";
            } else if (limit) {
              state.limit = limit;
              stopNow = "limit";
            }
            if (record.malformed) {
              state.malformed = true;
              stopNow = stopNow ?? "malformed response";
            }
            if (record.truncated) {
              state.truncated = true;
              stopNow = stopNow ?? "truncated";
            }
            return response;
          },
        },
      };
    },
  });

  const gateway: AiGateway = createAiGateway({
    provider,
    config: { mode: "local", aiEnabled: true, dailyBudgetUsd: 1.5, publicReleaseApproved: false },
    limits: {
      ...OFFICIAL_PRICE,
      ownerDailyTokens: 1_000_000,
      ownerBurstTokens: 60_000,
      ipBurstTokens: 60_000,
      globalRequestsPerMinute: 10,
      maxConcurrent: 1,
      maxQueue: 2,
      promptCapChars: 40_000,
      estimatedOutputTokens: MAX_OUTPUT_TOKENS,
      callTimeoutMs: 60_000,
    },
    ledgerDir: dirs.ledgerDir,
    log: (event) => events.push(event),
  });
  const primary = gateway.asProvider(OWNER);
  const retry = gateway.asProvider(OWNER, "retry");

  const accepted = resume ? loadAccepted(dirs.runDir, resume.prior) : new Map<string, { docKey: DocKey; changeSet: ExtractionResult["changeSet"] }>();
  let consecutiveFailed = 0;
  let stopped: string | undefined;

  const write = (rel: string, text: string): void => {
    writeNestedArtifact(dirs.runDir, rel, text, redactionCtx, options);
  };
  for (const d of DOCS.filter((x) => x.file.startsWith("fixtures/live/"))) {
    write(`inputs/${path.basename(d.file)}`, readFileSync(path.join(REPO_ROOT, d.file), "utf8"));
  }

  try {
  for (const c of buildCases()) {
    // `--only`: every other case is left as "not run" (no call, no state).
    if (only && !only.has(c.id)) continue;
    if (resume && !resume.runIds.has(c.id)) {
      // Kept as recorded. It still counts for the "3 consecutive failed cases" stop rule, in case order.
      const kept = outcomes.find((o) => o.spec.id === c.id);
      if (kept?.status === "accepted") consecutiveFailed = 0;
      else if (kept?.status === "failed") consecutiveFailed += 1;
      continue;
    }
    let docKey = c.docKey;
    let baseDoc = loadDoc(docSpec(docKey));
    let updateIds: string[] | undefined;
    let note: string | undefined;

    if (c.kind === "update") {
      const order = ["mindmap", "grid", "flowchart"].flatMap((v) => [`extract-${v}-ai-education`]);
      const candidates = [...order, ...[...accepted.keys()].filter((k) => !order.includes(k))];
      let target: UpdateTarget | null = null;
      for (const id of candidates) {
        const a = accepted.get(id);
        if (!a) continue;
        target = prepareUpdateTarget(loadDoc(docSpec(a.docKey)), a.docKey, a.changeSet);
        if (target) break;
      }
      if (!target) {
        outcomes.push({
          spec: c, docKey, status: "refused before call", calls: 0, firstAttempt: false, assertions: [], warnings: [], manualReview: ["no accepted AI-built derived block could be prepared for the update sample"],
          retryError: undefined, finalError: undefined, note: "no call was made", sheet: undefined, derivedCount: 0, replyChars: 0, gatewayEvents: [],
        });
        out(`${c.id}: not run (no accepted AI-built block to update)`);
        continue;
      }
      docKey = target.docKey;
      baseDoc = target.document;
      updateIds = [target.blockId];
      note = `The update targets block ${target.blockId} of the ${docKey} document after its source list was edited by one sentence.`;
    }

    // Pace against the gateway burst window, then check the wall clock.
    const wait = paceWaitMs(burst, Date.now(), PACE_NEED_TOKENS);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (Date.now() - startedAt > WALL_CLOCK_MS) {
      stopped = "wall-clock limit (S10)";
      break;
    }

    state = newState(c);
    stopNow = null;
    // One approval buys one rerun. The count is written to usage.json even if the rerun stops on a second upstream error.
    if (resume?.rerunIds?.has(c.id)) reruns[c.id] = (reruns[c.id] ?? 0) + 1;
    const eventMark = events.length;
    const request = buildRequest(c, baseDoc, updateIds);
    const jsonBefore = JSON.stringify(request.document);
    const callsBefore = counters.calls;
    let result: PipelineResult | undefined;
    try {
      result = await runAssistant({ request, provider: primary, retryProvider: retry });
    } catch {
      state.providerError = true;
    }
    await gateway.flush();
    const jsonAfter = JSON.stringify(request.document);
    const used = counters.calls - callsBefore;
    const caseEvents = events.slice(eventMark);

    let assertions: AssertionResult[] = [];
    let warnings: string[] = [];
    let manual: string[] = [];
    let derivedCount = 0;
    let replyChars = 0;
    let finalError: string | undefined;
    const isOk = result?.ok === true;
    let evalManual: string[] = [];
    let targetMismatch: string | undefined;
    if (result && result.ok) {
      replyChars = result.reply.length;
      // What the rule extractor builds for the same document and view (H6 note, H7 and the flowchart flag when both are empty).
      const ruleCtx =
        c.kind === "extract" && (c.targetView === "grid" || c.targetView === "mindmap" || c.targetView === "flowchart")
          ? ruleContextOf(c.targetView, ruleExtract(c.targetView, request.document as OmniDocument).changeSet)
          : {};
      const ev = evaluateAssertions({
        ...ruleCtx,
        kind: c.kind,
        docKey,
        targetView: c.targetView,
        before: request.document as OmniDocument,
        jsonBefore,
        jsonAfter,
        changeSet: result.changeSet,
        reply: result.reply,
        ...(updateIds ? { updateBlockIds: updateIds } : {}),
      });
      assertions = ev.results;
      warnings = ev.warnings;
      evalManual = ev.manualReview;
      derivedCount = ev.derivedCount;
      if (result.targetView !== c.targetView) targetMismatch = `the output targets ${result.targetView}, the request asked for ${c.targetView}`;
      if (c.kind === "extract") accepted.set(c.id, { docKey, changeSet: result.changeSet });
    } else if (!state.providerError && !state.blocked && state.responses.length > 0) {
      const last = state.responses[state.responses.length - 1];
      finalError = await finalErrorOf(request, last.text);
    }
    // A provider error is recorded as such (status, name, code, calls, time; never the message), apart from validation failures.
    const erroredCalls = Math.max(0, used - state.calls.length);
    const upstreamOf = state.upstream ?? (state.providerError && erroredCalls > 0 ? {} : undefined);
    if (upstreamOf) providerErrors.push(providerErrorOf(c.id, upstreamOf, Math.max(1, erroredCalls), state.upstreamAt ?? new Date().toISOString()));
    manual = manualReviewFor({
      evalManual,
      retryError: state.retryError,
      accepted: isOk,
      upstream: upstreamOf ? upstreamText(upstreamOf) : undefined,
      replyHasLeakWords: !!(result && result.ok && quotaWords(result.reply).length > 0),
      ...(targetMismatch ? { targetMismatch } : {}),
    });

    const outcome: CaseOutcome = {
      spec: c,
      docKey,
      status: isOk ? "accepted" : "failed",
      calls: used,
      firstAttempt: isOk && used === 1,
      assertions,
      warnings,
      manualReview: manual,
      retryError: state.retryError,
      finalError,
      note,
      sheet: undefined,
      derivedCount,
      replyChars,
      gatewayEvents: caseEvents,
      ...(upstreamOf ? { upstream: upstreamText(upstreamOf) } : {}),
    };

    // Leak check on everything this case writes, before writing it.
    const sheet = sheetFor(outcome, request.document as OmniDocument, result, state);
    const rawText = JSON.stringify(state.responses);
    const proposalJson = result && result.ok ? JSON.stringify({ reply: result.reply, targetView: result.targetView, warnings: result.warnings, changeSet: result.changeSet }, null, 2) : "{}";
    const leaks = scanForLeaks(`${sheet}\n${rawText}\n${proposalJson}`, { key, model });
    if (leaks.length === 0) {
      write(`review/${c.id}.md`, sheet);
      outcome.sheet = `review/${c.id}.md`;
      write(`raw/${c.id}.json`, JSON.stringify(state.responses.map((r) => ({ attempt: r.attempt, text: r.text })), null, 2));
      if (result && result.ok) write(`proposals/${c.id}.json`, proposalJson);
    }

    outcomes.push(outcome);
    const failed = failedAssertions(assertions);
    out(
      `${c.id}: ${outcome.status}${isOk ? (outcome.firstAttempt ? " (first attempt)" : " (after retry)") : ""}, calls ${used}, assertions failed ${failed.length}${failed.length > 0 ? ` [${failed.map((f) => f.id).join(",")}]` : ""}, warnings ${warnings.length}`,
    );
    out(`  cumulative: calls ${stage.prior.calls + counters.calls}, tokens ${stage.prior.tokens + counters.totalTokens}, stage cost ${counters.costUsd.toFixed(6)} USD`);

    consecutiveFailed = isOk ? 0 : consecutiveFailed + 1;
    const upstream: CoarseOutcome | undefined = state.upstream ? classifyUpstream(state.upstream) : undefined;
    const reason = stopReason({
      upstream,
      providerError: state.providerError,
      usageMissing: state.usageMissing,
      limit: state.limit,
      malformed: state.malformed,
      truncated: state.truncated,
      consecutiveFailedCases: consecutiveFailed,
      violation: isOk && hasStopViolation(assertions),
      leak: leaks.length > 0,
      wallClockExceeded: Date.now() - startedAt > WALL_CLOCK_MS,
    });
    if (reason) {
      stopped = `${reason} (case ${c.id})`;
      out(`STOP: ${stopped}`);
      break;
    }
  }
  } catch {
    stopped = "unexpected harness error";
    out(`STOP: ${stopped}`);
  }

  // Cases never reached.
  for (const c of buildCases()) {
    if (!outcomes.some((o) => o.spec.id === c.id)) {
      outcomes.push({
        spec: c, docKey: c.docKey, status: "not run", calls: 0, firstAttempt: false, assertions: [], warnings: [], manualReview: [], retryError: undefined, finalError: undefined,
        note: undefined, sheet: undefined, derivedCount: 0, replyChars: 0, gatewayEvents: [],
      });
    }
  }
  await gateway.flush();
  const order = buildCases().map((x) => x.id);
  outcomes.sort((a, b) => order.indexOf(a.spec.id) - order.indexOf(b.spec.id));
  return { stopped, outcomes, calls: allCalls, counters, burst, startedAt, failedCalls: failed, providerErrors, reruns };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const usd = (n: number): string => n.toFixed(6);

function buildReport(runId: string, sizes: string, s: RunSummary | undefined, ledgerDir: string, leakNote: string): string {
  const lines = [`# Live extraction evaluation (${stage.name})`, "", `Run: ${runId}`, ""];
  if (!s) {
    lines.push("Outcome: dry run only. No call was made.", "", sizes, "", "## Leak scan", "", leakNote, "");
    return lines.join("\n");
  }
  const ledger = readLedger(ledgerDir);
  // A call that came back with an error has no usage, so it is in the call counter but not in the records or the ledger.
  // The counter is compared with records plus these errored calls (like with like).
  const check = verifyLedger(s.calls, ledger, s.counters, OFFICIAL_PRICE, s.failedCalls);
  const acc = acceptance(
    s.outcomes.map((o) => ({
      caseId: o.spec.id,
      kind: o.spec.kind,
      accepted: o.status === "accepted",
      calls: o.calls,
      upstreamError: o.status !== "accepted" && !!o.upstream,
      notRun: o.status === "not run" || o.status === "refused before call",
    })),
  );
  const priorCases: PriorCase[] = s.outcomes.map((o) => ({
    id: o.spec.id,
    status: o.status,
    calls: o.calls,
    firstAttempt: o.firstAttempt,
    ...(o.upstream ? { upstream: o.upstream } : {}),
    ...(failedAssertions(o.assertions).length > 0 ? { failedAssertions: failedAssertions(o.assertions) } : {}),
  }));
  const baseline = baselinePrior();
  const comparison: string[] = baseline
    ? renderComparison(
        {
          runId,
          stopped: s.stopped ?? null,
          calls: s.calls,
          totals: {
            calls: s.counters.calls,
            inputTokens: s.counters.inputTokens,
            outputTokens: s.counters.outputTokens,
            thinkingTokens: s.counters.thinkingTokens,
            totalTokens: s.counters.totalTokens,
            costUsd: s.counters.costUsd,
          },
          failedCalls: s.failedCalls,
          cases: priorCases,
          providerErrors: s.providerErrors,
          reruns: s.reruns,
        },
        baseline,
        stage.name,
        "T5.12",
      )
    : [];
  const primary = s.calls.filter((c) => c.attempt === 1).length;
  const retries = s.calls.filter((c) => c.attempt === 2).length;
  const c = s.counters;
  const ran = s.outcomes.filter((o) => o.status !== "not run");
  lines.push(
    `Outcome: ${s.stopped ? `STOPPED: ${s.stopped}` : "completed all planned cases"}`,
    ...(s.earlierReports && s.earlierReports.length > 0
      ? [
          "",
          `This run was resumed. Cases decided before the resume keep their recorded state; their details (validation text, review notes) are in: ${s.earlierReports.join(", ")}. Counters below are cumulative for the stage.`,
        ]
      : []),
    "",
    "## Calls and usage",
    "",
    `- Gemini calls made in this stage: ${c.calls} (${primary} first attempts, ${retries} validation retries, ${s.failedCalls} errored without usage). Cumulative with all earlier stages: ${stage.prior.calls + c.calls}.`,
    `- Tokens (reported by Google): input ${c.inputTokens}, output visible ${c.outputTokens}, thinking ${c.thinkingTokens}, total ${c.totalTokens}. Cumulative with all earlier stages: ${stage.prior.tokens + c.totalTokens}.`,
    `- Cost at official standard-tier prices (input 0.30 and output 2.50 per million, thinking billed as output): ${usd(c.costUsd)} USD. Cumulative: ${usd(stage.prior.costUsd + c.costUsd)} USD.`,
    `- Calls that came back with an upstream error and reported no usage: ${s.failedCalls}.`,
    ...ran_upstream(s),
    `- Wall clock: ${s.wallClockSeconds ?? Math.round((Date.now() - s.startedAt) / 1000)} s.`,
    "",
    renderUsageTable(usageByType(s.calls)),
    "",
    "## Ledger verification",
    "",
    `Result: ${check.ok ? "MATCH" : "MISMATCH"}`,
    "",
    ...check.lines.map((l) => `- ${l}`),
    "",
    "## Reliability (provider errors, apart from validation failures)",
    "",
    ...renderReliability(s.providerErrors, priorCases, s.reruns, c.calls),
    "",
    "## Acceptance (decision D6)",
    "",
    ...renderAcceptance(acc),
    "",
    ...(comparison.length > 0 ? [`## Comparison with T5.12`, "", ...comparison, ""] : []),
    "## Cases",
    "",
    "| Case | Outcome | Calls | Failed hard assertions | Warnings | Review sheet |",
    "|---|---|---|---|---|---|",
    ...s.outcomes.map(
      (o) =>
        `| ${o.spec.id} | ${o.upstream && o.status !== "accepted" ? "upstream error (not validated)" : o.status}${o.status === "accepted" ? (o.firstAttempt ? " (first attempt)" : " (retry)") : ""} | ${o.calls} | ${failedAssertions(o.assertions).map((f) => f.id).join(", ") || "none"} | ${o.warnings.length} | ${o.sheet ?? "none"} |`,
    ),
    "",
    "## Validation failures",
    "",
    ...(ran.some((o) => o.retryError || o.finalError)
      ? ran.filter((o) => o.retryError || o.finalError).flatMap((o) => [`- ${o.spec.id}: first attempt: ${o.retryError ? `${classifyValidationError(o.retryError)} (${o.retryError.replace(/\s+/g, " ").slice(0, 300)})` : "accepted"}; final: ${o.finalError ? `${classifyValidationError(o.finalError)} (${o.finalError.replace(/\s+/g, " ").slice(0, 300)})` : o.status === "accepted" ? "accepted after the retry" : "unknown"}`])
      : ["- None."]),
    "",
    "## Hard assertion failures",
    "",
    ...(ran.some((o) => failedAssertions(o.assertions).length > 0)
      ? ran.flatMap((o) => failedAssertions(o.assertions).map((f) => `- ${o.spec.id} ${f.id} ${f.name}: ${f.detail}`))
      : ["- None."]),
    "",
    "## Needs manual review",
    "",
    ...(ran.some((o) => o.manualReview.length > 0) ? ran.filter((o) => o.manualReview.length > 0).map((o) => `- ${o.spec.id}: ${o.manualReview.join("; ")}`) : ["- None flagged."]),
    "",
    "## Gateway events",
    "",
    ...ran.map((o) => `- ${o.spec.id}: ${o.gatewayEvents.join(", ") || "none"}`),
    "",
    sizes,
    "",
    "## Leak scan",
    "",
    leakNote,
    "",
  );
  return lines.join("\n");
}

function ran_upstream(s: RunSummary): string[] {
  return s.outcomes.filter((o) => o.upstream).map((o) => `- Upstream error in ${o.spec.id}: ${o.upstream}.`);
}

function usageJson(runId: string, s: RunSummary): string {
  return JSON.stringify(
    {
      runId,
      stopped: s.stopped ?? null,
      calls: s.calls.map((k) => ({
        index: k.index,
        case: k.caseId,
        type: k.type,
        attempt: k.attempt,
        promptChars: k.promptChars,
        inputTokens: k.inputTokens,
        outputTokens: k.outputTokens,
        thinkingTokens: k.thinkingTokens,
        totalTokens: k.inputTokens + k.outputTokens + k.thinkingTokens,
        reportedTotalTokens: k.reportedTotal ?? null,
        ms: k.ms,
      })),
      totals: {
        calls: s.counters.calls,
        inputTokens: s.counters.inputTokens,
        outputTokens: s.counters.outputTokens,
        thinkingTokens: s.counters.thinkingTokens,
        totalTokens: s.counters.totalTokens,
        costUsd: s.counters.costUsd,
      },
      byType: usageByType(s.calls),
      failedCalls: s.failedCalls,
      providerErrors: s.providerErrors.map((e) => ({ case: e.caseId, errorClass: e.errorClass, status: e.status, name: e.name, code: e.code, calls: e.calls, at: e.at })),
      reruns: s.reruns,
      cases: s.outcomes.map((o) => ({
        case: o.spec.id,
        status: o.status,
        calls: o.calls,
        firstAttempt: o.firstAttempt,
        ...(o.upstream ? { upstream: o.upstream } : {}),
        ...(o.retryError ? { retryError: o.retryError } : {}),
        ...(o.finalError ? { finalError: o.finalError } : {}),
        ...(failedAssertions(o.assertions).length > 0 ? { failedAssertions: failedAssertions(o.assertions) } : {}),
        ...(o.warnings.length > 0 ? { warnings: o.warnings } : {}),
        ...(o.manualReview.length > 0 ? { manualReview: o.manualReview } : {}),
        ...(o.sheet ? { sheet: o.sheet } : {}),
        ...(o.gatewayEvents.length > 0 ? { gatewayEvents: o.gatewayEvents } : {}),
      })),
    },
    null,
    2,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function guardRunDir(runDir: string): Promise<void> {
  const sandbox = (await import(pathToFileURL(path.join(REPO_ROOT, "scripts", "sandbox.mjs")).href)) as { assertSafeRoot: (root: string) => string };
  sandbox.assertSafeRoot(runDir);
}

function finish(dirs: { runId: string; runDir: string; ledgerDir: string }, sizes: string, s: RunSummary | undefined, key?: string, model?: string): boolean {
  const options = { repoRoot: REPO_ROOT };
  const write = (name: string, text: string): void => {
    writeArtifact(dirs.runDir, name, text, redactionCtx, options);
  };
  write("run.log", logLines.join("\n"));
  write("report.md", buildReport(dirs.runId, sizes, s, dirs.ledgerDir, "pending"));
  if (s) write("usage.json", usageJson(dirs.runId, s));

  const scan = scanRunDir(dirs.runDir, { key, model });
  const harnessText = [path.join(dirs.runDir, "report.md"), path.join(dirs.runDir, "usage.json"), path.join(dirs.runDir, "run.log")]
    .filter((f) => existsSync(f))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  // The coarse outcome word for an upstream 429 is allowed in the report (plan S2).
  const quota = quotaWords(harnessText.replace(/quota \(429\)/g, ""));
  const consoleLeaks = scanForLeaks(logLines.join("\n"), { key, model });
  const clean = scan.leaks.length === 0 && consoleLeaks.length === 0 && quota.length === 0;
  const note = clean
    ? `Clean: ${scan.files} file(s) and the console text were scanned for the key, key patterns, authorization headers, model ids and the plan's leak words. Nothing found.`
    : `LEAK FOUND (kinds: ${[...new Set([...scan.leaks.flatMap((l) => l.kinds), ...consoleLeaks, ...quota])].join(", ")}). Affected files were quarantined (renamed, not deleted).`;
  if (existsSync(path.join(dirs.runDir, "report.md"))) write("report.md", buildReport(dirs.runId, sizes, s, dirs.ledgerDir, note));
  out(`leak scan: ${clean ? "clean" : "LEAK FOUND"}`);
  out(`report: ${path.relative(REPO_ROOT, path.join(dirs.runDir, "report.md")).replace(/\\/g, "/")}`);
  return clean;
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
}

function readPriorFile(file: string): PriorState | null {
  try {
    return parsePriorUsage(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** The usage of the stage's comparison run (T5.12 for T11.3), or null when the stage has none or the file is missing. */
function baselinePrior(): PriorState | null {
  if (!stage.baselineRunId) return null;
  return readPriorFile(path.join(REPO_ROOT, ".sandbox", "live", stage.baselineRunId, "usage.json"));
}

function readPrior(runDir: string): PriorState | null {
  return readPriorFile(path.join(runDir, "usage.json"));
}

/**
 * Offline correction of one existing report (no call, no key): the ledger section is recomputed from usage.json
 * and the ledger files, comparing the harness call counter with records plus errored calls. The original is kept.
 */
function fixReport(runId: string, force = false): number {
  const runDir = path.join(REPO_ROOT, ".sandbox", "live", runId);
  const prior = readPrior(runDir);
  const reportFile = path.join(runDir, "report.md");
  if (!prior || !existsSync(reportFile)) {
    console.error("fix-report: the run has no usable usage.json or report.md");
    return 1;
  }
  const original = readFileSync(reportFile, "utf8");
  if (original.includes("## Reliability") && !force) {
    console.log("fix-report: already regenerated, nothing to do (use --force to regenerate again)");
    return 0;
  }
  const options = { repoRoot: REPO_ROOT };
  const earlier = readdirSync(runDir)
    .filter((f) => /^usage-before-resume-\d+\.json$/.test(f))
    .map((f) => readPriorFile(path.join(runDir, f)))
    .filter((p): p is PriorState => p !== null);
  const earlierReports = readdirSync(runDir).filter((f) => /^report-before-resume-\d+\.md$/.test(f)).sort();
  const n = readdirSync(runDir).filter((f) => /^report-before-fix-\d+\.md$/.test(f)).length + 1;

  // Re-evaluate the stored Proposals offline against the current harness rules, and rebuild their review sheets.
  const outcomes: CaseOutcome[] = [];
  const sheets: { id: string; text: string }[] = [];
  const changes: string[] = [];
  for (const c of buildCases()) {
    const p = prior.cases.find((x) => x.id === c.id);
    const o = outcomeFromPrior(c, p);
    outcomes.push(o);
    if (c.kind !== "extract" || !p || (p.status !== "accepted" && !(p.status === "failed" && p.upstream))) continue;
    const doc = loadDoc(docSpec(c.docKey));
    const request = buildRequest(c, doc);
    const state: CaseState = { ...newState(c), calls: prior.calls.filter((k) => k.caseId === c.id) };
    let result: PipelineResult | undefined;
    if (p.status === "accepted") {
      let stored: { reply?: string; targetView?: string; warnings?: string[]; changeSet?: ExtractionResult["changeSet"] };
      try {
        stored = JSON.parse(readFileSync(path.join(runDir, "proposals", `${c.id}.json`), "utf8")) as typeof stored;
      } catch {
        continue;
      }
      if (!stored.changeSet || typeof stored.reply !== "string") continue;
      const json = JSON.stringify(request.document);
      const ruleCtx = c.targetView === "grid" || c.targetView === "mindmap" || c.targetView === "flowchart" ? ruleContextOf(c.targetView, ruleExtract(c.targetView, request.document as OmniDocument).changeSet) : {};
      const ev = evaluateAssertions({
        ...ruleCtx,
        kind: c.kind,
        docKey: c.docKey,
        targetView: c.targetView,
        before: request.document as OmniDocument,
        jsonBefore: json,
        jsonAfter: json,
        changeSet: stored.changeSet,
        reply: stored.reply,
      });
      const targetMismatch = stored.targetView !== c.targetView ? `the output targets ${stored.targetView}, the request asked for ${c.targetView}` : undefined;
      const before = { failed: failedAssertions(o.assertions).map((f) => f.id).join(",") || "none", manual: o.manualReview.join(" / ") };
      o.assertions = ev.results;
      o.warnings = ev.warnings;
      o.derivedCount = ev.derivedCount;
      o.replyChars = stored.reply.length;
      o.manualReview = manualReviewFor({
        evalManual: ev.manualReview,
        retryError: p.retryError,
        accepted: true,
        upstream: undefined,
        replyHasLeakWords: quotaWords(stored.reply).length > 0,
        ...(targetMismatch ? { targetMismatch } : {}),
      });
      const after = { failed: failedAssertions(o.assertions).map((f) => f.id).join(",") || "none", manual: o.manualReview.join(" / ") };
      if (before.failed !== after.failed || before.manual !== after.manual) {
        changes.push(`${c.id}: failed assertions ${before.failed} -> ${after.failed}; review flags "${before.manual || "none"}" -> "${after.manual || "none"}"`);
      }
      result = { ok: true, documentId: "", reply: stored.reply, changeSet: stored.changeSet, targetView: c.targetView, warnings: stored.warnings ?? [] };
    } else {
      // The provider failed: nothing was validated. Say so on the sheet and in the flags.
      o.manualReview = manualReviewFor({ evalManual: [], retryError: p.retryError, accepted: false, upstream: p.upstream, replyHasLeakWords: false });
      changes.push(`${c.id}: review flag "no Proposal was accepted" -> provider error, not a validation failure`);
    }
    sheets.push({ id: c.id, text: sheetFor(o, request.document as OmniDocument, result, state) });
    o.sheet = `review/${c.id}.md`;
  }

  const counters = new LiveCounters(t512Limits(stage.prior, stage.caps));
  counters.seed(prior.totals);
  const wall = /- Wall clock: (\d+) s\./.exec(original);
  const summary: RunSummary = {
    stopped: prior.stopped ?? undefined,
    outcomes,
    calls: prior.calls,
    counters,
    burst: [],
    startedAt: Date.now(),
    failedCalls: prior.failedCalls,
    earlierReports,
    providerErrors: collectProviderErrors(prior, earlier),
    reruns: prior.reruns,
    ...(wall ? { wallClockSeconds: Number(wall[1]) } : {}),
  };
  const sizes = sizesSection();
  const regen = [
    "## Regeneration (offline, no call, no key)",
    "",
    `This report, usage.json and the review sheets were rebuilt offline from the stored Proposals, usage.json and the ledger files of this run. Harness rules changed: H7 is not applicable (pass, both empty) when the rule extractor also builds no table and the model correctly returns nothing; the empty-flowchart flag is not raised when the rule extractor also finds no process; provider errors are reported separately from validation failures; acceptance is shown on two bases. H6 is unchanged. The previous versions are kept as report-before-fix-${n}.md, usage-before-fix-${n}.json and review/<case>-before-fix-${n}.md. Tokens, spend and ledger entries are unchanged.`,
    "",
    ...(changes.length > 0 ? ["Differences from the previous version:", "", ...changes.map((x) => `- ${x}`)] : ["No assertion result or review flag changed."]),
    "",
  ].join("\n");

  // Copies first, then the new files.
  writeArtifact(runDir, `report-before-fix-${n}.md`, original, redactionCtx, options);
  writeArtifact(runDir, `usage-before-fix-${n}.json`, readFileSync(path.join(runDir, "usage.json"), "utf8"), redactionCtx, options);
  const nextSheets = new Map<string, string>();
  for (const sh of sheets) {
    const file = path.join(runDir, "review", `${sh.id}.md`);
    if (existsSync(file)) writeNestedArtifact(runDir, `review/${sh.id}-before-fix-${n}.md`, readFileSync(file, "utf8"), redactionCtx, options);
    nextSheets.set(sh.id, sh.text);
  }
  for (const [id, text] of nextSheets) {
    if (scanForLeaks(text).length > 0) {
      console.error(`fix-report: the sheet of ${id} would contain a leak; stopped before writing it`);
      return 1;
    }
    writeNestedArtifact(runDir, `review/${id}.md`, text, redactionCtx, options);
  }
  writeArtifact(runDir, "usage.json", usageJson(runId, summary), redactionCtx, options);
  const check = verifyLedger(prior.calls, readLedger(path.join(runDir, "ledger")), prior.totals, OFFICIAL_PRICE, prior.failedCalls);
  writeArtifact(runDir, "report.md", `${buildReport(runId, sizes.text, summary, path.join(runDir, "ledger"), "pending")}\n${regen}`, redactionCtx, options);
  const scan = scanRunDir(runDir, {});
  const harnessText = ["report.md", "usage.json", "run.log"].map((f) => (existsSync(path.join(runDir, f)) ? readFileSync(path.join(runDir, f), "utf8") : "")).join("\n");
  const quota = quotaWords(harnessText.replace(/quota \(429\)/g, ""));
  const clean = scan.leaks.length === 0 && quota.length === 0;
  const note = clean
    ? `Clean: ${scan.files} file(s) were scanned for key patterns, authorization headers, model ids and the plan's leak words. Nothing found.`
    : `LEAK FOUND (kinds: ${[...new Set([...scan.leaks.flatMap((l) => l.kinds), ...quota])].join(", ")}). Affected files were quarantined (renamed, not deleted).`;
  if (existsSync(path.join(runDir, "report.md"))) {
    writeArtifact(runDir, "report.md", `${buildReport(runId, sizes.text, summary, path.join(runDir, "ledger"), note)}\n${regen}`, redactionCtx, options);
  }
  for (const l of check.lines) console.log(l);
  for (const l of changes) console.log(`changed: ${l}`);
  console.log(`fix-report: ${check.ok ? "ledger MATCH" : "ledger MISMATCH"}; ${clean ? "leak scan clean" : "LEAK FOUND"}; report, usage.json and ${sheets.length} review sheet(s) rebuilt, copies kept as *-before-fix-${n}`);
  return check.ok && clean ? 0 : 1;
}

/** Continues an existing run directory. Every cap counts the whole stage; decided cases are not repeated. */
async function resumeRun(runId: string, from: string | undefined, rerun: string | undefined): Promise<number> {
  try {
    assertLiveOptIn(process.env);
  } catch (error) {
    console.error(error instanceof LiveRefusal ? `refused: ${error.message}` : "refused");
    return 2;
  }
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(runId)) {
    console.error("Invalid run id.");
    return 2;
  }
  const options = { repoRoot: REPO_ROOT };
  let dirs: { runId: string; runDir: string; ledgerDir: string };
  try {
    dirs = openRunDirs(runId, options);
  } catch (error) {
    console.error(error instanceof LiveRefusal ? `refused: ${error.message}` : "refused");
    return 2;
  }
  await guardRunDir(dirs.runDir);
  const prior = readPrior(dirs.runDir);
  if (!prior) {
    console.error("resume: the run has no usable usage.json");
    return 1;
  }
  let plan: ReturnType<typeof planResume>;
  try {
    plan = planResume(buildCases(), prior, t512Limits(stage.prior, stage.caps), { ...(from ? { from } : {}), ...(rerun ? { approveRerun: [rerun] } : {}) });
  } catch (error) {
    console.error(`resume: ${error instanceof Error ? error.message : "refused"}`);
    return 2;
  }
  for (const line of renderPlan(plan, runId, t512Limits(stage.prior, stage.caps), stage.prior, estimatePlan(plan, buildCases(), prior.calls))) console.log(line);
  if (plan.run.length === 0) {
    console.log("resume: nothing to run");
    return 0;
  }
  const sizes = sizesSection();
  dotenv.config({ path: path.join(SERVER_DIR, ".env"), quiet: true });
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    console.error("outcome: missing key; nothing was written");
    return 1;
  }
  const model = await getChatModel();
  redactionCtx = { secrets: [key], models: [model], numbers: NUMBER_FORMS };
  if (!sizes.allWithin) {
    console.error("outcome: prompt sizes outside the gate; no call was made (S11)");
    return 1;
  }
  mkdirSync(path.join(dirs.runDir, "review"), { recursive: true });
  // Keep the earlier segment's files, then continue the log.
  const before = readdirSync(dirs.runDir).filter((f) => /^report-before-resume-\d+\.md$/.test(f));
  const n = before.length + 1;
  const earlierReport = `report-before-resume-${n}.md`;
  for (const [src, dst] of [["report.md", earlierReport], ["usage.json", `usage-before-resume-${n}.json`]] as const) {
    const file = path.join(dirs.runDir, src);
    if (existsSync(file)) writeArtifact(dirs.runDir, dst, readFileSync(file, "utf8"), redactionCtx, options);
  }
  const oldLog = path.join(dirs.runDir, "run.log");
  if (existsSync(oldLog)) logLines.push(...readFileSync(oldLog, "utf8").split(/\r?\n/));
  out(`run ${runId}: resuming ${from ? `from ${from}` : "at the first undecided case"}; stage use so far: ${prior.totals.calls} call(s), ${prior.totals.totalTokens} tokens, ${prior.totals.costUsd.toFixed(6)} USD; skipping ${plan.skipped.length} decided case(s); at most ${plan.maxCalls} more calls`);
  let summary: RunSummary | undefined;
  try {
    summary = await liveRun(key, model, dirs, { prior, runIds: new Set(plan.run), rerunIds: new Set(plan.reruns) });
    summary.earlierReports = [...before, earlierReport];
  } catch {
    out("the resumed run ended with an unexpected harness error; the report was not rewritten");
    writeArtifact(dirs.runDir, "run.log", logLines.join("\n"), redactionCtx, options);
    return 1;
  }
  const clean = finish(dirs, sizes.text, summary, key, model);
  out(`calls (stage, cumulative): ${summary.counters.calls}, tokens: ${summary.counters.totalTokens}, cost: ${usd(summary.counters.costUsd)} USD`);
  out(`stopped: ${summary.stopped ?? "no"}`);
  return !summary.stopped && clean ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
  const command = argv[0];
  const arg = argv[1];
  // `--stage <name>` picks the stage (default T5.12). A stage run is always a NEW run id: it cannot resume or fix another run.
  const stageName = flagValue(argv, "--stage");
  if (argv.includes("--stage") && !stageName) {
    console.error("Usage: tsx scripts/liveExtract.ts run --stage <T5.12|T11.3> [--plan]");
    return 2;
  }
  try {
    stage = stageConfig(stageName);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "refused");
    return 2;
  }
  if (stageName && (argv.includes("--resume") || argv.includes("--from") || argv.includes("--rerun-upstream") || command !== "run")) {
    console.error("refused: --stage applies to a new `run` only (no resume, rerun or other command)");
    return 2;
  }
  // `--only a,b` selects the cases of a new run. It needs a stage that allows it, and every id must be a known case.
  const onlyRaw = flagValue(argv, "--only");
  let only: Set<string> | undefined;
  if (argv.includes("--only") || stage.requiresOnly) {
    const known = buildCases().map((c) => c.id);
    const ids = (onlyRaw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!stage.requiresOnly || command !== "run" || ids.length === 0 || ids.some((id) => !known.includes(id)) || argv.includes("--resume") || argv.includes("--from") || argv.includes("--rerun-upstream")) {
      console.error("Usage: tsx scripts/liveExtract.ts run --stage <T11.3-fix|T11.3-reg> --only <case-id>[,<case-id>] [--plan]   (--only is for that stage only; ids must be known cases)");
      return 2;
    }
    only = new Set(ids);
  }
  if (only && argv.includes("--plan")) {
    // No network, no key, no .env, nothing written.
    const l = t512Limits(stage.prior, stage.caps);
    console.log(`stage ${stage.name}: cumulative baseline ${stage.prior.calls} calls, ${stage.prior.tokens} tokens, ${stage.prior.costUsd.toFixed(6)} USD; stage caps ${l.stageCalls} calls, ${l.stageTokens} tokens, ${l.stageCostUsd} USD; cumulative caps 90 calls, 1000000 tokens, 1.50 USD`);
    console.log(`would run: ${[...only].join(", ")}`);
    return 0;
  }
  if (command === "fix-report") {
    if (!arg || !/^[A-Za-z0-9_-]{6,64}$/.test(arg)) {
      console.error("Usage: tsx scripts/liveExtract.ts fix-report <run-id>");
      return 2;
    }
    await guardRunDir(path.join(REPO_ROOT, ".sandbox", "live", arg));
    return fixReport(arg, argv.includes("--force"));
  }
  if (command === "run" && (argv.includes("--plan") || argv.includes("--resume") || argv.includes("--from") || argv.includes("--rerun-upstream"))) {
    const resumeId = flagValue(argv, "--resume");
    const from = flagValue(argv, "--from");
    // Explicit approval to run once again a case that ended in an upstream error. Without it such a case is listed and not run.
    const rerun = flagValue(argv, "--rerun-upstream");
    if (
      (argv.includes("--resume") && !resumeId) ||
      (argv.includes("--from") && !from) ||
      (argv.includes("--rerun-upstream") && !rerun) ||
      (from && !resumeId) ||
      (rerun && !resumeId)
    ) {
      console.error("Usage: tsx scripts/liveExtract.ts run [--resume <run-id> [--from <case>] [--rerun-upstream <case>]] [--plan]");
      return 2;
    }
    if (argv.includes("--plan")) {
      // No network, no key, no .env, nothing written.
      let prior: PriorState | null = null;
      if (resumeId) {
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(resumeId)) {
          console.error("Invalid run id.");
          return 2;
        }
        const runDir = path.join(REPO_ROOT, ".sandbox", "live", resumeId);
        await guardRunDir(runDir);
        prior = readPrior(runDir);
        if (!prior) {
          console.error("plan: the run has no usable usage.json");
          return 1;
        }
      }
      try {
        const plan = planResume(buildCases(), prior, t512Limits(stage.prior, stage.caps), { ...(from ? { from } : {}), ...(rerun ? { approveRerun: [rerun] } : {}) });
        // A new run of a stage with a baseline run is estimated from the usage measured in that baseline.
        const measured = prior ?? baselinePrior();
        const estimate = measured ? estimatePlan(plan, buildCases(), measured.calls) : undefined;
        console.log(`stage ${stage.name}: cumulative baseline ${stage.prior.calls} calls, ${stage.prior.tokens} tokens, ${stage.prior.costUsd.toFixed(6)} USD; stage caps 36 calls, 420000 tokens, 0.33 USD; cumulative caps 90 calls, 1000000 tokens, 1.50 USD`);
        for (const line of renderPlan(plan, resumeId ?? null, t512Limits(stage.prior, stage.caps), stage.prior, estimate)) console.log(line);
      } catch (error) {
        console.error(`plan: ${error instanceof Error ? error.message : "refused"}`);
        return 2;
      }
      return 0;
    }
    return resumeRun(resumeId as string, from, rerun);
  }
  if (command === "scan") {
    if (!arg || !/^[A-Za-z0-9_-]{6,64}$/.test(arg)) {
      console.error("Usage: tsx scripts/liveExtract.ts scan <run-id>");
      return 2;
    }
    dotenv.config({ path: path.join(SERVER_DIR, ".env"), quiet: true });
    const key = process.env.GEMINI_API_KEY?.trim();
    const model = key ? await getChatModel() : undefined;
    const runDir = path.join(REPO_ROOT, ".sandbox", "live", arg);
    await guardRunDir(runDir);
    const scan = scanRunDir(runDir, { key, model });
    const quota = ["report.md", "usage.json", "run.log"].flatMap((f) =>
      existsSync(path.join(runDir, f)) ? quotaWords(readFileSync(path.join(runDir, f), "utf8").replace(/quota \(429\)/g, "")) : [],
    );
    console.log(`scan: ${scan.files} file(s), leaks: ${scan.leaks.length === 0 ? "none" : scan.leaks.map((l) => `${l.file} [${l.kinds.join(",")}]`).join("; ")}, quota words in harness text: ${quota.length === 0 ? "none" : quota.join(",")}`);
    return scan.leaks.length === 0 && quota.length === 0 ? 0 : 1;
  }
  if (command !== "dry-run" && command !== "run") {
    console.error("Usage: tsx scripts/liveExtract.ts <dry-run|run [--resume <run-id> [--from <case>]] [--plan]|scan <run-id>|fix-report <run-id>>");
    return 2;
  }
  if (command === "run") {
    try {
      assertLiveOptIn(process.env);
    } catch (error) {
      console.error(error instanceof LiveRefusal ? `refused: ${error.message}` : "refused");
      return 2;
    }
  }

  const dirs = prepareRunDirs(newRunId(), { repoRoot: REPO_ROOT });
  await guardRunDir(dirs.runDir);
  mkdirSync(path.join(dirs.runDir, "review"), { recursive: true });
  const sizes = sizesSection();

  if (command === "dry-run") {
    out(sizes.text);
    finish(dirs, sizes.text, undefined);
    return sizes.allWithin ? 0 : 1;
  }

  dotenv.config({ path: path.join(SERVER_DIR, ".env"), quiet: true });
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    out("outcome: missing key");
    finish(dirs, sizes.text, undefined);
    return 1;
  }
  const model = await getChatModel();
  redactionCtx = { secrets: [key], models: [model], numbers: NUMBER_FORMS };
  if (!sizes.allWithin) {
    out("outcome: prompt sizes outside the gate; no call was made (S11)");
    finish(dirs, sizes.text, undefined, key, model);
    return 1;
  }
  out(`run ${dirs.runId}: starting stage ${stage.name}; prior use: ${stage.prior.calls} call(s), ${stage.prior.tokens} tokens, ${stage.prior.costUsd.toFixed(6)} USD`);
  let summary: RunSummary | undefined;
  try {
    summary = await liveRun(key, model, dirs, undefined, only);
  } catch {
    out("the run ended with an unexpected harness error");
  }
  const clean = finish(dirs, sizes.text, summary, key, model);
  if (summary) {
    out(`calls: ${summary.counters.calls}, tokens: ${summary.counters.totalTokens}, cost: ${usd(summary.counters.costUsd)} USD`);
    out(`stopped: ${summary.stopped ?? "no"}`);
  }
  return summary && !summary.stopped && clean ? 0 : 1;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    // No key is loaded in a dry run, so the full error is safe to print there. A live run prints the name only.
    const detail = process.argv[2] === "dry-run" ? error : error instanceof Error ? error.name : "";
    console.error("live extraction harness failed unexpectedly", detail);
    process.exitCode = 1;
  });
