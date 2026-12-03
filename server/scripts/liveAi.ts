/**
 * Opt-in live Gemini harness runner (T5.11). Not part of the test run.
 *
 *   npm run live:preflight                 (from the repo root or from server/)
 *   tsx scripts/liveAi.ts dry-run          no network, no key
 *   OMNI_LIVE=1 tsx scripts/liveAi.ts preflight    exactly one Gemini call
 *
 * Rules: refuses without OMNI_LIVE=1, never uses a mock, writes only under .sandbox/live/<run-id>/,
 * makes no retry, stops at the first problem, and reports only coarse outcome words.
 * The key is read from the process environment (server/.env is loaded by dotenv inside this
 * process, as the product does). It is never printed or written.
 */
import dotenv from "dotenv";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OmniDocumentSchema } from "../../shared/document";
import type { ChatRequest, ViewId } from "../../shared/assistant/changeSet";
import { createAiGateway } from "../src/gateway/aiGateway";
import {
  assertLiveOptIn,
  classifyUpstream,
  coarseFromStop,
  formatPromptSizes,
  LiveCounters,
  LiveRefusal,
  newRunId,
  observeUpstream,
  OFFICIAL_PRICE,
  PLANNED_INPUT_TOKENS,
  prepareRunDirs,
  rawFromMetadata,
  redact,
  scanForLeaks,
  scanRunDir,
  sizeOf,
  T511_LIMITS,
  writeArtifact,
  type CoarseOutcome,
  type PromptSize,
  type RawUsage,
  type RedactionContext,
  type UpstreamObservation,
} from "../src/live/liveHarness";
import { createGeminiProvider, createGeminiSdkClient, getChatModel, type GeminiLike } from "../src/services/aiProvider";
import { buildChatPrompt } from "../src/services/assistantPrompt";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(SERVER_DIR, "..");
const FIXTURES = path.join(REPO_ROOT, "fixtures", "sandbox");
const PREFLIGHT_PROMPT = 'Reply with only this JSON object: {"ok": true}';
const PREFLIGHT_MAX_OUTPUT_TOKENS = 64;
const PREFLIGHT_THINKING = "minimal";
const WALL_CLOCK_MS = 20 * 60_000;
const NUMBER_FORMS = ["1.50", "1.5", "1,000,000", "1000000", "8,192", "8192", "2,000", "2000"];

/** Console and report text all pass through here. */
const logLines: string[] = [];
let redactionCtx: RedactionContext = { numbers: NUMBER_FORMS };
function out(line: string): void {
  const text = redact(line, redactionCtx);
  logLines.push(text);
  console.log(text);
}

// ---------------------------------------------------------------------------
// Dry run: prompt sizes, no network
// ---------------------------------------------------------------------------

function loadFixtureRequest(name: string, view: ViewId, message: string): ChatRequest {
  const raw = JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8")) as Record<string, unknown>;
  const document = OmniDocumentSchema.parse({ views: {}, relationships: [], ...raw });
  return { message, view, document, history: [] } as unknown as ChatRequest;
}

const VIEW_MESSAGES: Record<Exclude<ViewId, "text">, string> = {
  mindmap: "Extract the key points into a mind map.",
  flowchart: "Extract the process steps into a flowchart.",
  grid: "Extract the terms and their descriptions into a grid.",
};

function computePromptSizes(): { sizes: PromptSize[]; projected: PromptSize[]; staticChars: number } {
  const sizes: PromptSize[] = [];
  for (const name of Object.keys(PLANNED_INPUT_TOKENS)) {
    for (const view of ["grid", "mindmap", "flowchart"] as const) {
      const prompt = buildChatPrompt({ request: loadFixtureRequest(name, view, VIEW_MESSAGES[view]), attempt: 1 });
      sizes.push(sizeOf(`extract ${view}, ${name} fixture`, prompt, PLANNED_INPUT_TOKENS[name]));
    }
  }
  const edit = buildChatPrompt({
    request: loadFixtureRequest("cybersecurity", "text", "Add a short summary paragraph at the end."),
    attempt: 1,
  });
  sizes.push(sizeOf("chat edit, cybersecurity fixture", edit, 6_900));

  // The three authored documents do not exist yet. Project them: static part plus planned document size.
  const empty = loadFixtureRequest("cybersecurity", "mindmap", VIEW_MESSAGES.mindmap);
  const emptyDoc = { ...empty, document: { ...empty.document, blocks: [] } } as unknown as ChatRequest;
  const staticChars = buildChatPrompt({ request: emptyDoc, attempt: 1 }).length;
  const projected = [
    ["projected extract, authored procedure (about 5,000 document chars)", 5_000, 6_810],
    ["projected extract, authored specification (about 8,000 document chars)", 8_000, 7_560],
    ["projected extract, authored notes (about 6,500 document chars)", 6_500, 7_160],
  ].map(([label, docChars, planned]) => sizeOf(String(label), "x".repeat(staticChars + Number(docChars)), Number(planned)));
  return { sizes, projected, staticChars };
}

function promptSizeSection(): { text: string; allWithin: boolean } {
  const { sizes, projected, staticChars } = computePromptSizes();
  const all = [...sizes, ...projected];
  const text = [
    "## Prompt sizes (dry run, no network)",
    "",
    formatPromptSizes(all),
    "",
    `Static part of every extraction prompt (empty document): ${staticChars} characters, about ${Math.ceil(staticChars / 4)} tokens.`,
    "Rows starting with 'projected' use the static part plus the planned document size, because the three authored documents are written in T5.12.",
    `Gate result: ${all.every((s) => s.withinGate) ? "all prompts within the gate" : "AT LEAST ONE PROMPT OUTSIDE THE GATE"}.`,
  ].join("\n");
  return { text, allWithin: all.every((s) => s.withinGate) };
}

// ---------------------------------------------------------------------------
// Preflight: exactly one call
// ---------------------------------------------------------------------------

interface PreflightResult {
  outcome: CoarseOutcome;
  responseText: string | undefined;
  counters: LiveCounters;
  retries: number;
  gatewayEvents: string[];
  upstream: UpstreamObservation | undefined;
}

async function runPreflight(key: string, model: string, ledgerDir: string): Promise<PreflightResult> {
  const counters = new LiveCounters(T511_LIMITS);
  const events: string[] = [];
  const observed: { upstream?: UpstreamObservation; raw?: RawUsage; blocked?: boolean } = {};

  const provider = createGeminiProvider({
    getApiKey: () => key,
    getModel: () => model,
    getMaxOutputTokens: () => PREFLIGHT_MAX_OUTPUT_TOKENS,
    getThinkingLevel: () => PREFLIGHT_THINKING,
    // Every call counted below is exactly one request: no provider-level retries either.
    retries: false,
    createClient: async (apiKey): Promise<GeminiLike> => {
      // The SDK itself never retries.
      const inner = await createGeminiSdkClient(apiKey, { noRetry: true });
      return {
        models: {
          generateContent: async (args) => {
            if (counters.beforeCall()) {
              observed.blocked = true;
              throw new Error("blocked before the call");
            }
            counters.noteCall();
            try {
              const response = await inner.models.generateContent(args);
              observed.raw = rawFromMetadata(response.usageMetadata);
              return response;
            } catch (error) {
              observed.upstream = observeUpstream(error);
              throw error;
            }
          },
        },
      };
    },
  });

  // Plan section 5.1 values. The preflight reserves only its own small output.
  const gateway = createAiGateway({
    provider,
    config: { mode: "local", aiEnabled: true, dailyBudgetUsd: T511_LIMITS.runCostUsd, publicReleaseApproved: false },
    limits: {
      ...OFFICIAL_PRICE,
      ownerDailyTokens: T511_LIMITS.runTokens,
      ownerBurstTokens: 60_000,
      ipBurstTokens: 60_000,
      globalRequestsPerMinute: 10,
      maxConcurrent: 1,
      maxQueue: 2,
      promptCapChars: 40_000,
      estimatedOutputTokens: PREFLIGHT_MAX_OUTPUT_TOKENS,
      callTimeoutMs: 60_000,
    },
    ledgerDir,
    log: (event) => events.push(event),
  });

  const result = (outcome: CoarseOutcome, responseText?: string): PreflightResult => ({
    outcome,
    responseText,
    counters,
    retries: Math.max(0, counters.calls - 1),
    gatewayEvents: events,
    upstream: observed.upstream,
  });

  const wall = setTimeout(() => {
    out("wall-clock limit reached");
    process.exit(3);
  }, WALL_CLOCK_MS);
  wall.unref();

  const outcome = await gateway.call({ ownerId: "live-harness", ip: "127.0.0.1" }, { prompt: PREFLIGHT_PROMPT });
  await gateway.flush();
  if (!outcome.ok) {
    return result(observed.upstream ? classifyUpstream(observed.upstream) : "limit reached");
  }
  const stop = counters.record(observed.raw);
  if (stop) return result(coarseFromStop(stop), outcome.result.text);
  try {
    const parsed: unknown = JSON.parse(outcome.result.text);
    if (typeof parsed !== "object" || parsed === null) return result("unexpected response", outcome.result.text);
  } catch {
    return result("unexpected response", outcome.result.text);
  }
  return result("pass", outcome.result.text);
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

function usd(n: number): string {
  return n.toFixed(6);
}

function buildReport(args: {
  runId: string;
  command: string;
  outcome: CoarseOutcome | "dry run only";
  sizes: string;
  pre?: PreflightResult;
  leakNote: string;
}): string {
  const lines = [`# Live harness report (${args.command})`, "", `Run: ${args.runId}`, `Outcome: ${args.outcome}`, ""];
  if (args.pre) {
    const c = args.pre.counters;
    lines.push(
      "## Preflight",
      "",
      `- Gemini calls made: ${c.calls}`,
      `- Retries: ${args.pre.retries} (the harness and the SDK are set not to retry)`,
      `- Input tokens (reported): ${c.inputTokens}`,
      `- Output tokens, visible (reported): ${c.outputTokens}`,
      `- Thinking tokens (reported): ${c.thinkingTokens}`,
      `- Total tokens (input + output + thinking): ${c.totalTokens}`,
      `- Cost at official standard-tier prices: ${usd(c.costUsd)} USD (input 0.30 and output 2.50 per million tokens, thinking billed as output)`,
      `- Response text (redacted): ${args.pre.responseText === undefined ? "none" : JSON.stringify(args.pre.responseText)}`,
      `- Gateway events: ${args.pre.gatewayEvents.join(", ") || "none"}`,
      "",
    );
  }
  lines.push(args.sizes, "", "## Leak scan", "", args.leakNote, "");
  return lines.join("\n");
}

function finish(
  dirs: { runId: string; runDir: string },
  command: string,
  outcome: CoarseOutcome | "dry run only",
  sizes: string,
  key: string | undefined,
  model: string | undefined,
  pre?: PreflightResult,
): void {
  const options = { repoRoot: REPO_ROOT };
  const write = (name: string, text: string): void => {
    writeArtifact(dirs.runDir, name, text, redactionCtx, options);
  };
  write("run.log", logLines.join("\n"));
  write("report.md", buildReport({ ...argsBase(dirs.runId, command, outcome, sizes, pre), leakNote: "pending" }));
  write(
    "usage.json",
    JSON.stringify(
      pre
        ? {
            outcome,
            calls: pre.counters.calls,
            retries: pre.retries,
            inputTokens: pre.counters.inputTokens,
            outputTokens: pre.counters.outputTokens,
            thinkingTokens: pre.counters.thinkingTokens,
            totalTokens: pre.counters.totalTokens,
            costUsd: pre.counters.costUsd,
          }
        : { outcome },
      null,
      2,
    ),
  );

  // Leak scan of everything written, plus the console text, before the final note is added.
  const scan = scanRunDir(dirs.runDir, { key, model });
  const consoleLeaks = scanForLeaks(logLines.join("\n"), { key, model });
  const clean = scan.leaks.length === 0 && consoleLeaks.length === 0;
  const note = clean
    ? `Clean: ${scan.files} file(s) and the console text were scanned for the key, key patterns, authorization headers and model ids. Nothing found.`
    : `LEAK FOUND (kinds: ${[...new Set([...scan.leaks.flatMap((l) => l.kinds), ...consoleLeaks])].join(", ")}). Affected files were quarantined (renamed, not deleted).`;
  write("report.md", buildReport({ ...argsBase(dirs.runId, command, outcome, sizes, pre), leakNote: note }));
  const finalScan = scanRunDir(dirs.runDir, { key, model });
  out(`leak scan: ${clean && finalScan.leaks.length === 0 ? "clean" : "LEAK FOUND"}`);
  out(`report: ${path.relative(REPO_ROOT, path.join(dirs.runDir, "report.md")).replace(/\\/g, "/")}`);
}

function argsBase(
  runId: string,
  command: string,
  outcome: CoarseOutcome | "dry run only",
  sizes: string,
  pre?: PreflightResult,
) {
  return { runId, command, outcome, sizes, ...(pre ? { pre } : {}) };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function guardRunDir(runDir: string): Promise<void> {
  // The same safe-root check the sandbox launcher uses.
  const sandbox = (await import(pathToFileURL(path.join(REPO_ROOT, "scripts", "sandbox.mjs")).href)) as {
    assertSafeRoot: (root: string) => string;
  };
  sandbox.assertSafeRoot(runDir);
}

async function main(command: string | undefined): Promise<number> {
  if (command !== "dry-run" && command !== "preflight") {
    console.error("Usage: tsx scripts/liveAi.ts <dry-run|preflight>");
    return 2;
  }

  if (command === "preflight") {
    try {
      assertLiveOptIn(process.env);
    } catch (error) {
      console.error(error instanceof LiveRefusal ? `refused: ${error.message}` : "refused");
      return 2;
    }
  }

  const dirs = prepareRunDirs(newRunId(), { repoRoot: REPO_ROOT });
  await guardRunDir(dirs.runDir);
  const sizes = promptSizeSection();

  if (command === "dry-run") {
    redactionCtx = { numbers: NUMBER_FORMS };
    out(sizes.text);
    finish(dirs, "dry-run", "dry run only", sizes.text, undefined, undefined);
    return sizes.allWithin ? 0 : 1;
  }

  // Preflight. The product loads server/.env this way; the key stays inside this process.
  dotenv.config({ path: path.join(SERVER_DIR, ".env"), quiet: true });
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    out("outcome: missing key");
    finish(dirs, "preflight", "missing key", sizes.text, undefined, undefined);
    return 1;
  }
  const model = await getChatModel();
  redactionCtx = { secrets: [key], models: [model], numbers: NUMBER_FORMS };

  if (!sizes.allWithin) {
    out("outcome: limit reached (prompt sizes)");
    finish(dirs, "preflight", "limit reached", sizes.text, key, model);
    return 1;
  }

  const pre = await runPreflight(key, model, dirs.ledgerDir);
  out(`outcome: ${pre.outcome}`);
  out(`calls: ${pre.counters.calls}, retries: ${pre.retries}`);
  out(
    `tokens: input ${pre.counters.inputTokens}, output ${pre.counters.outputTokens}, thinking ${pre.counters.thinkingTokens}, total ${pre.counters.totalTokens}`,
  );
  out(`cost: ${usd(pre.counters.costUsd)} USD`);
  if (pre.responseText !== undefined) out(`response: ${JSON.stringify(pre.responseText)}`);
  finish(dirs, "preflight", pre.outcome, sizes.text, key, model, pre);
  return pre.outcome === "pass" ? 0 : 1;
}

main(process.argv[2])
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    console.error("live harness failed unexpectedly");
    process.exitCode = 1;
  });
