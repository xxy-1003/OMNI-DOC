import fs from "node:fs";

/**
 * One operator-chosen model (design 16.6, NR15.13).
 *
 * - The model comes from GEMINI_MODEL; when it is empty the shared default is used.
 * - There is no fallback list and no automatic switching. If the requested model
 *   is not acceptable the server refuses; it never substitutes another model.
 * - A model other than the default is accepted only when the qualification record
 *   (a JSON file named by OMNI_MODEL_QUALIFICATION_FILE) lists it with result "pass".
 *   The default is the model verified by the live qualification run before public
 *   use, so it needs no record.
 * - Decision for both modes: an unqualified GEMINI_MODEL is refused with a clear
 *   server-side message. Hosted mode refuses at start-up. Local mode refuses the
 *   same way, so a request is never served by a model the operator did not
 *   qualify and never by a silently different one.
 * - The model name may appear only in the operator's start-up log
 *   (`describeForOperatorLog`). It never goes into responses, UI text or
 *   client-visible logs. Error messages below do not contain it.
 *
 * Record format:
 *   { "models": [ { "id": "<model id>", "date": "YYYY-MM-DD", "result": "pass" | "fail" } ] }
 */

export interface QualificationEntry {
  id: string;
  date: string;
  result: "pass" | "fail";
}

export class ModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelConfigError";
  }
}

export interface ModelConfigInput {
  env: Record<string, string | undefined>;
  defaultModel: string;
}

export interface ModelConfig {
  model: string;
  /** True when the model is the shared default. */
  isDefault: boolean;
}

export const QUALIFICATION_FILE_ENV = "OMNI_MODEL_QUALIFICATION_FILE";

/** Reads the record. Missing, unreadable or malformed files yield no qualified models. */
export function readQualificationRecord(file: string | undefined): QualificationEntry[] {
  if (!file) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const list = (raw as { models?: unknown } | null)?.models;
  if (!Array.isArray(list)) return [];
  const out: QualificationEntry[] = [];
  for (const e of list) {
    const r = (e ?? {}) as Record<string, unknown>;
    if (
      typeof r.id === "string" &&
      r.id.trim() !== "" &&
      typeof r.date === "string" &&
      r.date !== "" &&
      (r.result === "pass" || r.result === "fail")
    ) {
      out.push({ id: r.id.trim(), date: r.date, result: r.result });
    }
  }
  return out;
}

/** Resolves the single model, or throws ModelConfigError (the message never names the model). */
export function resolveModelConfig(input: ModelConfigInput): ModelConfig {
  const requested = input.env.GEMINI_MODEL?.trim();
  if (!requested || requested === input.defaultModel) {
    return { model: input.defaultModel, isDefault: true };
  }
  const record = readQualificationRecord(input.env[QUALIFICATION_FILE_ENV]?.trim());
  if (record.some((e) => e.id === requested && e.result === "pass")) {
    return { model: requested, isDefault: false };
  }
  throw new ModelConfigError(
    "GEMINI_MODEL is not qualified. Add a passing entry for it to the qualification record " +
      `(${QUALIFICATION_FILE_ENV}) after a live qualification run, or unset GEMINI_MODEL to use the default. ` +
      "No other model was substituted.",
  );
}

/** Start-up check for both modes. Throws on an unqualified override. */
export function assertModelConfig(input: ModelConfigInput): ModelConfig {
  return resolveModelConfig(input);
}

/**
 * Start-up log line. Coarse on purpose: it never names the model, so no server
 * output (stdout or stderr) contains a model id. `_config` is kept so callers
 * still validate the configuration before logging.
 */
export function describeForOperatorLog(_config: ModelConfig, env: NodeJS.ProcessEnv = process.env): string {
  return env.GEMINI_API_KEY?.trim() ? "AI: configured" : "AI: not configured";
}
