/**
 * T13.10: hosted HTTP hardening. A real Express app on an ephemeral 127.0.0.1 port, no network
 * beyond loopback, no provider, no real data. NR15.2, NR15.18, NR15.25, NR15.31.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CONTENT_SECURITY_POLICY,
  HOSTED_JSON_LIMIT,
  LOCAL_JSON_LIMIT,
  acceptableRequestId,
  applyHardening,
  generalJsonLimit,
  genericErrorHandler,
  getRequestId,
  originCheckFor,
  requestLogger,
} from "../../server/src/http/hardening";
import {
  HostedConfigError,
  parseTrustProxy,
  resolveHostedConfig,
  type HostedConfig,
  type OmniRuntimeConfig,
} from "../../server/src/hostedConfig";
import { createAiGateway } from "../../server/src/gateway/aiGateway";
import { resolveGatewayConfig } from "../../server/src/config";
import type { AIProvider } from "../../server/src/services/aiProvider";

// express is a dependency of the server package, not of the frontend package.
const serverRequire = createRequire(path.resolve(__dirname, "..", "..", "server", "package.json"));
const express = serverRequire("express") as typeof import("express");

const ALLOWED = "https://app.example.org";
const OTHER = "https://evil.example.net";

const hosted = (over: Partial<HostedConfig> = {}): HostedConfig => ({
  mode: "hosted",
  dataRoot: "unused",
  authSecret: "x".repeat(32),
  publicBaseUrl: ALLOWED,
  allowedOrigins: [ALLOWED, "https://www.example.org"],
  emailProvider: "api",
  emailFrom: "no-reply@example.org",
  unverifiedTtlDays: 7,
  aiDailyBudgetUsd: 5,
  publicAccess: false,
  deleteInactiveDays: undefined,
  allowInsecureLocalhost: false,
  trustProxy: false,
  ...over,
});
const local: OmniRuntimeConfig = { mode: "local" };

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string };
const servers: http.Server[] = [];

async function serve(runtime: OmniRuntimeConfig, extra?: (app: Express) => void) {
  const app = express();
  applyHardening(app, runtime);
  app.use("/api", originCheckFor(runtime));
  app.use(express.json({ limit: generalJsonLimit(runtime) }));
  app.all("/api/echo", (_req, res) => {
    res.json({ ok: true, id: res.locals.requestId });
  });
  app.get("/ip", (req, res) => {
    res.json({ ip: req.ip });
  });
  extra?.(app);
  if (runtime.mode === "hosted") app.use(genericErrorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

function call(port: number, method: string, url: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const json = (len = 0) => JSON.stringify({ pad: "a".repeat(len) });
const JSON_HEADERS = { "content-type": "application/json" };

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop() as http.Server;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("hosted CORS allow-list", () => {
  it("echoes only an exact listed origin, with credentials, never '*'", async () => {
    const port = await serve(hosted());
    const r = await call(port, "GET", "/api/echo", { origin: ALLOWED });
    expect(r.headers["access-control-allow-origin"]).toBe(ALLOWED);
    expect(r.headers["access-control-allow-credentials"]).toBe("true");
    expect(r.headers.vary).toMatch(/Origin/i);
  });

  it.each([OTHER, "https://app.example.org.evil.net", "http://app.example.org", "https://APP.example.org", "null"])(
    "gives unknown origin %s no CORS headers at all",
    async (origin) => {
      const port = await serve(hosted());
      const r = await call(port, "GET", "/api/echo", { origin });
      expect(Object.keys(r.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
    },
  );

  it("answers a preflight for a listed origin and refuses (without headers) for others", async () => {
    const port = await serve(hosted());
    const pre = { "access-control-request-method": "PUT" };
    const ok = await call(port, "OPTIONS", "/api/echo", { origin: ALLOWED, ...pre });
    expect(ok.status).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe(ALLOWED);
    expect(ok.headers["access-control-allow-methods"]).toMatch(/PUT/);
    expect(ok.headers["access-control-allow-credentials"]).toBe("true");
    const bad = await call(port, "OPTIONS", "/api/echo", { origin: OTHER, ...pre });
    expect(bad.status).toBe(204);
    expect(Object.keys(bad.headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
  });

  it("local and sandbox keep the open cors() so sandbox web ports still work", async () => {
    const port = await serve(local);
    const r = await call(port, "GET", "/api/echo", { origin: "http://localhost:5174" });
    expect(r.headers["access-control-allow-origin"]).toBe("*");
    const pre = await call(port, "OPTIONS", "/api/echo", {
      origin: "http://localhost:5174",
      "access-control-request-method": "PUT",
    });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("*");
  });
});

describe("origin check for state-changing methods", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])("%s: allowed Origin passes", async (method) => {
    const port = await serve(hosted());
    const r = await call(port, method, "/api/echo", { origin: ALLOWED, ...JSON_HEADERS }, json());
    expect(r.status).toBe(200);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("%s: unknown Origin, null Origin and no Origin get a generic 403", async (method) => {
    const port = await serve(hosted());
    for (const headers of [{ origin: OTHER }, { origin: "null" }, {}]) {
      // No body: the 403 is sent before any body is read, and unread bodies can reset the socket.
      const r = await call(port, method, "/api/echo", { ...headers, connection: "close" });
      expect(r.status).toBe(403);
      expect(JSON.parse(r.body)).toEqual({ success: false, message: "This request was not allowed." });
      expect(r.body).not.toContain(OTHER);
    }
  });

  it("falls back to the Referer's origin only when Origin is absent", async () => {
    const port = await serve(hosted());
    const good = await call(port, "POST", "/api/echo", { referer: `${ALLOWED}/some/page?x=1`, ...JSON_HEADERS }, json());
    expect(good.status).toBe(200);
    const bad = await call(port, "POST", "/api/echo", { referer: `${OTHER}/page`, ...JSON_HEADERS }, json());
    expect(bad.status).toBe(403);
    const junk = await call(port, "POST", "/api/echo", { referer: "not a url", ...JSON_HEADERS }, json());
    expect(junk.status).toBe(403);
    // A bad Origin is not rescued by a good Referer.
    const mixed = await call(port, "POST", "/api/echo", { origin: OTHER, referer: `${ALLOWED}/`, ...JSON_HEADERS }, json());
    expect(mixed.status).toBe(403);
  });

  it("exempts GET, HEAD and OPTIONS", async () => {
    const port = await serve(hosted());
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const r = await call(port, method, "/api/echo", { origin: OTHER });
      expect(r.status).not.toBe(403);
    }
  });

  it("is a pass-through in local and sandbox mode", async () => {
    const port = await serve(local);
    const r = await call(port, "POST", "/api/echo", { origin: OTHER, ...JSON_HEADERS }, json());
    expect(r.status).toBe(200);
  });
});

describe("security headers", () => {
  it("hosted sets the full set, without X-Powered-By", async () => {
    const port = await serve(hosted());
    const h = (await call(port, "GET", "/api/echo")).headers;
    expect(h["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
    expect(h["strict-transport-security"]).toMatch(/max-age=\d+/);
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBeTruthy();
    expect(h["permissions-policy"]).toMatch(/camera=\(\)/);
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-powered-by"]).toBeUndefined();
    expect(h["cache-control"]).toBe("no-store");
  });

  it("the CSP has the required directives and no inline or wildcard sources", () => {
    for (const d of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ]) {
      expect(CONTENT_SECURITY_POLICY.split("; ")).toContain(d);
    }
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-|\*/);
  });

  it("no-store covers /api only, not other paths", async () => {
    const port = await serve(hosted());
    expect((await call(port, "GET", "/ip")).headers["cache-control"]).toBeUndefined();
  });

  it("local and sandbox only get the harmless headers, so Vite dev and tests keep working", async () => {
    const port = await serve(local);
    const h = (await call(port, "GET", "/api/echo")).headers;
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBeTruthy();
    expect(h["x-powered-by"]).toBeUndefined();
    for (const name of [
      "content-security-policy",
      "strict-transport-security",
      "permissions-policy",
      "cross-origin-opener-policy",
      "x-frame-options",
      "cache-control",
    ]) {
      expect(h[name]).toBeUndefined();
    }
  });
});

describe("trusted proxy", () => {
  it("parses the setting", () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("0")).toBe(false);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("1")).toBe(1);
    expect(parseTrustProxy(" 3 ")).toBe(3);
    expect(parseTrustProxy("LoopBack")).toBe("loopback");
    for (const bad of ["true", "-1", "11", "1.5", "yes", "10.0.0.1", "loopback,1"]) expect(parseTrustProxy(bad)).toBeNull();
  });

  it("hosted config defaults to no trusted proxy and refuses an invalid value by name", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omni-hh-"));
    try {
      const env: NodeJS.ProcessEnv = {
        OMNI_MODE: "hosted",
        OMNI_DATA_DIR: path.join(root, "hosted"),
        OMNI_AUTH_SECRET: "s".repeat(40),
        PUBLIC_BASE_URL: ALLOWED,
        OMNI_ALLOWED_ORIGINS: ALLOWED,
        OMNI_EMAIL_PROVIDER: "api",
        OMNI_EMAIL_API_KEY: "k",
        OMNI_EMAIL_FROM: "no-reply@example.org",
        AI_DAILY_BUDGET_USD: "5",
      };
      const opts = { cwd: root, protectedDirs: [path.join(root, "protected")] };
      expect((resolveHostedConfig(env, opts) as HostedConfig).trustProxy).toBe(false);
      expect((resolveHostedConfig({ ...env, OMNI_TRUST_PROXY: "2" }, opts) as HostedConfig).trustProxy).toBe(2);
      // No release flag: the config still resolves, with public access closed.
      expect((resolveHostedConfig(env, opts) as HostedConfig).publicAccess).toBe(false);
      try {
        resolveHostedConfig({ ...env, OMNI_TRUST_PROXY: "everyone" }, opts);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(HostedConfigError);
        expect((error as HostedConfigError).settings).toEqual(["OMNI_TRUST_PROXY"]);
        expect((error as Error).message).not.toContain("everyone");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("req.ip ignores X-Forwarded-For unless a proxy is configured", async () => {
    const spoof = { "x-forwarded-for": "203.0.113.9" };
    const none = await serve(hosted({ trustProxy: false }));
    expect(JSON.parse((await call(none, "GET", "/ip", spoof)).body).ip).toMatch(/127\.0\.0\.1$/);
    const one = await serve(hosted({ trustProxy: 1 }));
    expect(JSON.parse((await call(one, "GET", "/ip", spoof)).body).ip).toBe("203.0.113.9");
    // The proxy overwrites the header, so a client-sent first entry stays behind it.
    const chain = await call(one, "GET", "/ip", { "x-forwarded-for": "6.6.6.6, 203.0.113.9" });
    expect(JSON.parse(chain.body).ip).toBe("203.0.113.9");
    const loop = await serve(hosted({ trustProxy: "loopback" }));
    expect(JSON.parse((await call(loop, "GET", "/ip", spoof)).body).ip).toBe("203.0.113.9");
  });

  it("local mode leaves Express's default (no trusted proxy)", async () => {
    const port = await serve(local);
    const r = await call(port, "GET", "/ip", { "x-forwarded-for": "203.0.113.9" });
    expect(JSON.parse(r.body).ip).toMatch(/127\.0\.0\.1$/);
  });
});

describe("request ids", () => {
  it("generates an id, sets the header, and exposes it to handlers", async () => {
    const port = await serve(hosted());
    const a = await call(port, "GET", "/api/echo");
    const b = await call(port, "GET", "/api/echo");
    const id = a.headers["x-request-id"] as string;
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(JSON.parse(a.body).id).toBe(id);
    expect(b.headers["x-request-id"]).not.toBe(id);
  });

  it("accepts a sane inbound id and ignores the others", async () => {
    const port = await serve(hosted());
    expect((await call(port, "GET", "/api/echo", { "x-request-id": "abc-DEF_123" })).headers["x-request-id"]).toBe("abc-DEF_123");
    const max = "a".repeat(64);
    expect((await call(port, "GET", "/api/echo", { "x-request-id": max })).headers["x-request-id"]).toBe(max);
    for (const bad of ["a".repeat(65), "has space", "semi;colon", "<script>", "ünï"]) {
      const sent = (await call(port, "GET", "/api/echo", { "x-request-id": bad })).headers["x-request-id"];
      expect(sent).not.toBe(bad);
      expect(sent).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    }
    expect(acceptableRequestId("")).toBe(false);
    expect(getRequestId({ locals: {} })).toBe("unknown");
  });

  it("is also set in local mode", async () => {
    const port = await serve(local);
    expect((await call(port, "GET", "/api/echo")).headers["x-request-id"]).toBeTruthy();
  });
});

describe("request log", () => {
  it("writes one line per request without query, headers, cookies or body", async () => {
    const lines: Array<{ type: string; fields: Record<string, unknown> }> = [];
    const app = express();
    app.use((_req, res, next) => {
      res.locals.requestId = "rid-1";
      next();
    });
    app.use(requestLogger((type, fields) => lines.push({ type, fields })));
    app.post("/api/x", (_req, res) => {
      res.status(201).end();
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    await call(port, "POST", "/api/x?token=SECRETTOKEN&email=a@b.test", { cookie: "omni_session=SESSIONVALUE", authorization: "Bearer ABCDEF" }, "pw=hunter2");
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    const text = JSON.stringify(lines[0]);
    expect(lines[0].fields).toMatchObject({ id: "rid-1", method: "POST", path: "/api/x", status: 201 });
    for (const secret of ["SECRETTOKEN", "a@b.test", "SESSIONVALUE", "ABCDEF", "hunter2"]) expect(text).not.toContain(secret);
  });
});

describe("body size caps and generic errors", () => {
  it("uses the named limits per mode", () => {
    expect(generalJsonLimit(hosted())).toBe(HOSTED_JSON_LIMIT);
    expect(generalJsonLimit(local)).toBe(LOCAL_JSON_LIMIT);
    expect(HOSTED_JSON_LIMIT).toBe("1mb");
  });

  it("hosted: 900 KB passes, 1.2 MB gets a generic 413", async () => {
    const port = await serve(hosted());
    const h = { origin: ALLOWED, ...JSON_HEADERS };
    expect((await call(port, "POST", "/api/echo", h, json(900_000))).status).toBe(200);
    const big = await call(port, "POST", "/api/echo", h, json(1_200_000));
    expect(big.status).toBe(413);
    expect(JSON.parse(big.body)).toEqual({ success: false, message: "The request is too large." });
  });

  it("hosted: malformed JSON and thrown errors get fixed bodies without internals", async () => {
    const port = await serve(hosted(), (app) => {
      app.get("/boom", () => {
        throw new Error("secret detail at C:\\data\\x.json for user@example.org");
      });
    });
    const h = { origin: ALLOWED, ...JSON_HEADERS };
    const bad = await call(port, "POST", "/api/echo", h, "{not json");
    expect(bad.status).toBe(400);
    const boom = await call(port, "GET", "/boom");
    expect(boom.status).toBe(500);
    expect(boom.body).not.toMatch(/secret detail|data|example/);
  });

  it("local keeps Express's default limit (100kb)", async () => {
    const port = await serve(local);
    expect((await call(port, "POST", "/api/echo", JSON_HEADERS, json(50_000))).status).toBe(200);
    expect((await call(port, "POST", "/api/echo", JSON_HEADERS, json(150_000))).status).toBe(413);
  });
});

describe("hosted start without the release flag is closed, not refused", () => {
  const env = { OMNI_MODE: "hosted", AI_DAILY_BUDGET_USD: "5", AI_ENABLED: "1" };
  const provider = (): AIProvider & { calls: number } => {
    const p = {
      calls: 0,
      generateJson: async () => "{}",
      generateWithUsage: async () => {
        p.calls += 1;
        return { text: "{}", usage: { inputTokens: 1, outputTokens: 1, reported: true } };
      },
    };
    return p;
  };

  it("builds a gateway with the kill switch on: unavailable, no provider call", async () => {
    const p = provider();
    const gw = createAiGateway({ provider: p, config: resolveGatewayConfig(env) });
    expect(gw.available()).toMatchObject({ available: false });
    const out = await gw.call({ ownerId: "o", ip: "1.1.1.1" }, { prompt: "hi" });
    expect(out.ok).toBe(false);
    expect(p.calls).toBe(0);
  });

  it("with OMNI_PUBLIC_RELEASE=1 it behaves as before", async () => {
    const p = provider();
    const gw = createAiGateway({ provider: p, config: resolveGatewayConfig({ ...env, OMNI_PUBLIC_RELEASE: "1" }) });
    expect(gw.available()).toEqual({ available: true });
    expect((await gw.call({ ownerId: "o", ip: "1.1.1.1" }, { prompt: "hi" })).ok).toBe(true);
    expect(p.calls).toBe(1);
  });
});

describe("API base for the hosted build", () => {
  it("is relative when VITE_API_URL is unset in a production build", async () => {
    const { resolveApiBase } = await import("../services/apiBase");
    expect(resolveApiBase(undefined, true)).toBe("");
    expect(resolveApiBase("  ", true)).toBe("");
    expect(`${resolveApiBase(undefined, true)}/api/documents`).toBe("/api/documents");
  });

  it("keeps the dev default and any explicit VITE_API_URL", async () => {
    const { resolveApiBase } = await import("../services/apiBase");
    expect(resolveApiBase(undefined, false)).toBe("http://localhost:3001");
    expect(resolveApiBase("http://localhost:3101", false)).toBe("http://localhost:3101");
    expect(resolveApiBase(" http://localhost:3101 ", true)).toBe("http://localhost:3101");
  });

  it("api.ts uses it: relative in production, sandbox URL when configured", async () => {
    vi.stubEnv("VITE_API_URL", "");
    vi.stubEnv("PROD", true);
    vi.resetModules();
    expect((await import("../services/api")).API_URL).toBe("");
    vi.stubEnv("VITE_API_URL", "http://localhost:3101");
    vi.resetModules();
    expect((await import("../services/api")).API_URL).toBe("http://localhost:3101");
  });
});
