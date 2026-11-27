/**
 * Log redaction (design 16.2, NR15.31).
 *
 * Everything the server writes to its log for requests and errors goes through here, so that
 * Authorization and Cookie values, tokens, passwords, API keys, email addresses and the model id
 * never reach a log. Errors are reduced to a name, a redacted short message and a status/code:
 * no stack, no cause, no request or response body, no headers.
 */

const REDACTED = "[redacted]";
const MAX_MESSAGE_CHARS = 300;
const MAX_DEPTH = 4;
const MAX_ITEMS = 20;

/** Environment variables whose VALUES must never appear in a log, whatever the surrounding text. */
const SECRET_ENV_NAMES = [
  "GEMINI_API_KEY",
  "GEMINI_MODEL",
  "OMNI_AUTH_SECRET",
  "OMNI_EMAIL_API_KEY",
  "OMNI_SMTP_PASSWORD",
] as const;

const HEADER_RE =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-goog-api-key)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\r\n]*)/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KEY_RE =
  /\b([\w-]*(?:token|password|passwd|pwd|secret|api[_-]?key|apikey|session[_-]?id|csrf|credential))(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}"']+)/gi;
const KEY_SHAPE_RES = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const MODEL_RE = /\b(?:models\/)?(?:gemini|gemma)-[A-Za-z0-9._-]+/gi;

const SENSITIVE_FIELD_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|headers|body|email|model|prompt)$|(token|password|passwd|secret|api[_-]?key|apikey|session[_-]?id|credential)$/i;

function replaceLiteral(text: string, literal: string): string {
  return literal.length >= 4 && text.includes(literal) ? text.split(literal).join(REDACTED) : text;
}

/** Redacts secrets, emails and the model id in a string. Extra literals are removed too. */
export function redactText(input: string, extraLiterals: readonly string[] = []): string {
  let out = input;
  const env = process.env;
  for (const name of SECRET_ENV_NAMES) {
    const value = (env[name] ?? "").trim();
    if (value !== "") out = replaceLiteral(out, value);
  }
  for (const literal of extraLiterals) out = replaceLiteral(out, literal);
  out = out.replace(HEADER_RE, (_m, name: string, sep: string) => `${name}${sep}${REDACTED}`);
  out = out.replace(BEARER_RE, `Bearer ${REDACTED}`);
  out = out.replace(SECRET_KEY_RE, (_m, name: string, sep: string) => `${name}${sep}${REDACTED}`);
  for (const re of KEY_SHAPE_RES) out = out.replace(re, REDACTED);
  out = out.replace(EMAIL_RE, "[email]");
  out = out.replace(MODEL_RE, "[model]");
  return out;
}

/** Redacts a value for logging. Sensitive field names are replaced whole. Depth and size are capped. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value === "number" || typeof value === "boolean" || value === undefined) return value;
  if (value instanceof Error) return redactError(value);
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => redactValue(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      out[key] = SENSITIVE_FIELD_RE.test(key) ? REDACTED : redactValue(item, depth + 1);
    }
    return out;
  }
  return "[unprintable]";
}

/** Name, redacted short message, and a numeric status or short code. Never a stack, cause or body. */
export function redactError(error: unknown): string {
  if (error === undefined || error === null) return "";
  if (typeof error === "string") return redactText(error).slice(0, MAX_MESSAGE_CHARS);
  if (typeof error !== "object") return String(error).slice(0, 40);
  const e = error as { name?: unknown; message?: unknown; status?: unknown; code?: unknown };
  const name = typeof e.name === "string" ? e.name.slice(0, 60) : "Error";
  const message = typeof e.message === "string" ? redactText(e.message).slice(0, MAX_MESSAGE_CHARS) : "";
  const extras: string[] = [];
  if (typeof e.status === "number") extras.push(`status=${e.status}`);
  if (typeof e.code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(e.code)) extras.push(`code=${e.code}`);
  return `${name}: ${message}${extras.length > 0 ? ` (${extras.join(", ")})` : ""}`;
}

/** One safe line for an error. Replaces `console.error(message, error)`. */
export function logError(message: string, error?: unknown): void {
  const detail = redactError(error);
  console.error(detail === "" ? redactText(message) : `${redactText(message)} ${detail}`);
}

/** One JSON line with redacted fields. */
export function logEvent(type: string, fields: Record<string, unknown> = {}, level: "log" | "error" = "log"): void {
  const line = JSON.stringify(redactValue({ type, ts: new Date().toISOString(), ...fields }));
  if (level === "error") console.error(line);
  else console.log(line);
}
