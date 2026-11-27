/**
 * T13.10: log redaction (NR15.31). Sample strings only; no real secret or address.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { logError, logEvent, redactError, redactText, redactValue } from "../../server/src/http/logging";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("redactText", () => {
  it.each([
    ["Authorization: Bearer abc.def-123", "abc.def-123"],
    ['{"authorization":"Bearer zzz999"}', "zzz999"],
    ["Cookie: omni_session=SESS123; theme=dark", "SESS123"],
    ["Set-Cookie: omni_session=SESS456; HttpOnly; Secure", "SESS456"],
    ["GET /verify?token=TOK789&x=1", "TOK789"],
    ['{"password":"hunter2hunter2"}', "hunter2hunter2"],
    ["password=hunter3", "hunter3"],
    ['{"apiKey":"KEYVALUE1"}', "KEYVALUE1"],
    ["x-goog-api-key: GOOGKEY99", "GOOGKEY99"],
    ["failed with AIzaSyA1234567890abcdefghijklmnopqrstu", "AIzaSyA1234567890abcdefghijklmnopqrstu"],
    ["jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY.abcdEFGH12345", "eyJhbGciOiJIUzI1"],
    ["user jane.doe+tag@example.org signed in", "jane.doe+tag@example.org"],
    ["calling models/gemini-9.9-test-001 failed", "gemini-9.9-test-001"],
    ["model gemini-2.5-flash-lite quota", "gemini-2.5-flash-lite"],
  ])("removes the secret from %j", (input, secret) => {
    const out = redactText(input);
    expect(out).not.toContain(secret);
    expect(out.length).toBeGreaterThan(0);
  });

  it("replaces emails with a fixed marker and the model with [model]", () => {
    expect(redactText("a@b.test and c@d.test")).toBe("[email] and [email]");
    expect(redactText("using gemini-x-1")).toBe("using [model]");
  });

  it("removes the configured key and model values wherever they appear", () => {
    vi.stubEnv("GEMINI_API_KEY", "not-a-real-key-123456");
    vi.stubEnv("GEMINI_MODEL", "custom-model-name");
    const out = redactText("oops not-a-real-key-123456 / custom-model-name / again custom-model-name");
    expect(out).not.toContain("not-a-real-key-123456");
    expect(out).not.toContain("custom-model-name");
  });

  it("leaves ordinary text and counters alone", () => {
    const text = "request finished status=200 inputTokens=120 outputTokens=40 path=/api/documents/abc";
    expect(redactText(text)).toBe(text);
  });
});

describe("redactValue and redactError", () => {
  it("replaces sensitive fields whole and walks nested values", () => {
    const out = redactValue({
      method: "POST",
      headers: { cookie: "a=b" },
      body: { text: "document content" },
      email: "a@b.test",
      note: "mail a@b.test",
      nested: { sessionToken: "T", model: "m", count: 3 },
    });
    const text = JSON.stringify(out);
    for (const leak of ["a=b", "document content", "a@b.test", '"T"', '"m"']) expect(text).not.toContain(leak);
    expect(out).toMatchObject({ method: "POST", nested: { count: 3 } });
  });

  it("reduces an error to name, short redacted message and status, with no stack or cause", () => {
    const error = Object.assign(new Error("failed for jane@example.org with token=SECRET1 on gemini-2.5-pro"), {
      status: 502,
      cause: new Error("inner SECRETCAUSE"),
      response: { body: "RESPONSEBODY" },
    });
    const out = redactError(error);
    expect(out).toContain("Error:");
    expect(out).toContain("status=502");
    for (const leak of ["jane@example.org", "SECRET1", "gemini-2.5-pro", "SECRETCAUSE", "RESPONSEBODY", "at "]) {
      expect(out).not.toContain(leak);
    }
    expect(redactError("x".repeat(1000)).length).toBeLessThanOrEqual(300);
  });
});

describe("logError and logEvent", () => {
  it("print one redacted line", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    logError("[storage] save failed for a@b.test", new Error("password=hunter2"));
    logEvent("request", { path: "/api/x", headers: { cookie: "c=d" }, who: "a@b.test" });
    const printed = [...err.mock.calls, ...log.mock.calls].flat().join("\n");
    for (const leak of ["a@b.test", "hunter2", "c=d"]) expect(printed).not.toContain(leak);
    expect(printed).toContain("/api/x");
  });
});

describe("server source never logs bodies, headers or whole error objects", () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? files(full) : full.endsWith(".ts") ? [full] : [];
    });
  }
  it("no console call in server/src passes req, res, headers, body or an error object", () => {
    const root = path.resolve(__dirname, "../../server/src");
    const offenders: string[] = [];
    for (const file of files(root)) {
      if (file.endsWith(`${path.sep}logging.ts`)) continue;
      readFileSync(file, "utf8")
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (!/console\.(log|error|warn|info|debug)\(/.test(line)) return;
          if (/\b(req|res|request|response|headers|body|cookie)\b|, (error|err|e)\)/i.test(line)) {
            offenders.push(`${path.relative(root, file)}:${i + 1}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
