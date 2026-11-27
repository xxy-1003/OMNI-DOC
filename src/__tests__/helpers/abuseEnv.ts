/**
 * Hosted test environment for the T13.11 abuse tests: real Express on an ephemeral 127.0.0.1 port
 * (keep-alive loopbackAgent, see that file), the real account store and auth router in a temp root
 * under os.tmpdir(), the file outbox as the only "email", a mock model provider and nothing else.
 * No Gemini, no network, no server/data.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect } from "vitest";
import { defaultHostedLimits, type HostedLimits } from "../../../server/src/abuse/limits";
import { createApp } from "../../../server/src/app";
import { isAccountId, openAccountStore, type AccountStore } from "../../../server/src/auth/accountStore";
import { createAuth, type OmniAuth } from "../../../server/src/auth/auth";
import type { AuthRateLimits } from "../../../server/src/auth/authConfig";
import { createAuthRouter } from "../../../server/src/auth/routes";
import type { DataConfig, GatewayConfig } from "../../../server/src/config";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../../server/src/email/fileOutbox";
import { setGatewayForTests } from "../../../server/src/gateway";
import { createAiGateway, type AiGateway } from "../../../server/src/gateway/aiGateway";
import type { GatewayLimits } from "../../../server/src/gateway/gatewayLimits";
import type { HostedConfig } from "../../../server/src/hostedConfig";
import { createOwnerResolver } from "../../../server/src/identity";
import type { AIProvider } from "../../../server/src/services/aiProvider";
import { createStorageManager } from "../../../server/src/storage/documentStorage";
import { loopbackAgent } from "./loopbackAgent";

export const BASE = "https://omni.example.test";
export const PASSWORD = "correct horse battery";

/** Library limits that never trigger, so a test only meets the limit it is about. */
export const GENEROUS_AUTH: AuthRateLimits = {
  fallback: { window: 60, max: 100_000 },
  signIn: { window: 60, max: 100_000 },
  signUp: { window: 60, max: 100_000 },
  resendVerification: { window: 60, max: 100_000 },
  requestPasswordReset: { window: 60, max: 100_000 },
  resetPassword: { window: 60, max: 100_000 },
  changePassword: { window: 60, max: 100_000 },
};

export type Reply = {
  status: number;
  headers: http.IncomingHttpHeaders;
  setCookie: string[];
  text: string;
  json: unknown;
};

export type CallOptions = { body?: unknown; rawBody?: string; cookie?: string; origin?: string | null; headers?: Record<string, string> };

export type AbuseEnvOptions = {
  /** Reuse an existing root (restart simulation). A fresh directory under `tmp` otherwise. */
  root?: string;
  limits?: Partial<HostedLimits>;
  /** Merged over limits.gateway for the gateway only. Test values below the env bounds are fine. */
  gatewayLimits?: Partial<GatewayLimits>;
  trustProxy?: HostedConfig["trustProxy"];
  /** false = registration closed and the gateway in its closed state (kill switch on). */
  publicRelease?: boolean;
  usage?: { inputTokens: number; outputTokens: number };
  /** Clock (ms) for the global limiter, the store and the auth module. */
  clock?: () => number;
  /** Cap and policy tuning: auth library limits. Default GENEROUS_AUTH. */
  auth?: AuthRateLimits;
};

export type AbuseEnv = {
  root: string;
  outbox: string;
  store: AccountStore;
  omni: OmniAuth;
  gateway: AiGateway;
  limits: HostedLimits;
  app: ReturnType<typeof createApp>;
  providerCalls(): number;
  call(method: string, urlPath: string, options?: CallOptions): Promise<Reply>;
  close(): Promise<void>;
};

let counter = 0;

export async function startAbuseEnv(tmp: string, options: AbuseEnvOptions = {}): Promise<AbuseEnv> {
  const root = options.root ?? path.join(tmp, `root-${++counter}`);
  const outbox = path.join(root, "outbox");
  const publicRelease = options.publicRelease ?? true;
  const clock = options.clock;
  const defaults = defaultHostedLimits();
  const limits: HostedLimits = { ...defaults, auth: options.auth ?? GENEROUS_AUTH, ...options.limits };
  const config: HostedConfig = {
    mode: "hosted",
    dataRoot: root,
    authSecret: "t13-11-test-secret-t13-11-test-secret-0123456789",
    publicBaseUrl: BASE,
    allowedOrigins: [BASE],
    emailProvider: "api",
    emailFrom: "no-reply@omni.example.test",
    unverifiedTtlDays: 7,
    aiDailyBudgetUsd: 5,
    publicAccess: publicRelease,
    deleteInactiveDays: undefined,
    allowInsecureLocalhost: false,
    trustProxy: options.trustProxy ?? false,
  };
  const dataConfig: DataConfig = {
    root,
    documentsDir: path.join(root, "documents"),
    historyDir: path.join(root, "history"),
    sandbox: false,
    port: 0,
    label: "default",
  };
  const storage = createStorageManager({ mode: "hosted", hostedRoot: root, isAccountId });

  const calls = { n: 0 };
  const usage = options.usage ?? { inputTokens: 10, outputTokens: 5 };
  const provider: AIProvider = {
    generateJson: async () => "{}",
    generateWithUsage: async () => {
      calls.n += 1;
      return { text: "not json", usage: { ...usage, reported: true } };
    },
  };
  const gatewayConfig: GatewayConfig = {
    mode: "hosted",
    aiEnabled: publicRelease,
    dailyBudgetUsd: 5,
    publicReleaseApproved: publicRelease,
  };
  const gateway = createAiGateway({
    provider,
    config: gatewayConfig,
    limits: { ...limits.gateway, ...options.gatewayLimits },
    ...(clock ? { clock } : {}),
    log: () => undefined,
  });
  setGatewayForTests(gateway);

  const store = openAccountStore({ dataRoot: root }, clock ? { now: () => new Date(clock()) } : {});
  const omni = createAuth({
    store,
    config,
    emailSender: new FileOutboxSender({ config: { mode: "local" }, dir: outbox }),
    rateLimits: limits.auth,
    ipBackstop: limits.ipBackstop,
    signupPerIpPerDay: limits.signupPerIpPerDay,
    ...(clock ? { now: () => new Date(clock()) } : {}),
  });
  const app = createApp({
    runtime: config,
    dataConfig,
    storage,
    ownerResolver: createOwnerResolver("hosted", {
      getSessionForRequest: (req, res) => omni.getSessionForRequest(req, res),
      isAccountId,
    }),
    authMount: createAuthRouter(omni, { bodyLimit: limits.bodyBytes.auth }),
    limits,
    ...(clock ? { clock } : {}),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const call: AbuseEnv["call"] = (method, urlPath, o = {}) =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = { ...(o.headers ?? {}) };
      const origin = o.origin === undefined ? BASE : o.origin;
      if (origin !== null) headers.origin = origin;
      if (o.cookie) headers.cookie = o.cookie;
      let payload: string | undefined;
      if (o.rawBody !== undefined) payload = o.rawBody;
      else if (o.body !== undefined) payload = JSON.stringify(o.body);
      if (payload !== undefined) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }
      const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: loopbackAgent }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => {
          let json: unknown = null;
          try {
            json = text === "" ? null : JSON.parse(text);
          } catch {
            /* not json */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, setCookie: res.headers["set-cookie"] ?? [], text, json });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  let closed = false;
  return {
    root,
    outbox,
    store,
    omni,
    gateway,
    limits,
    app,
    providerCalls: () => calls.n,
    call,
    async close() {
      if (closed) return;
      closed = true;
      loopbackAgent.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      setGatewayForTests(null);
    },
  };
}

async function waitForMail(outbox: string, count: number): Promise<OutboxRecord[]> {
  const start = Date.now();
  for (;;) {
    const mails = await readOutbox(outbox);
    if (mails.length >= count || Date.now() - start > 4000) return mails;
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Registers, optionally verifies, signs in and returns the session cookie. Extra headers go to every call. */
export async function signedIn(env: AbuseEnv, email: string, verify: boolean, headers?: Record<string, string>): Promise<string> {
  const before = (await readOutbox(env.outbox)).length;
  const up = await env.call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD }, ...(headers ? { headers } : {}) });
  expect(up.status).toBe(200);
  if (verify) {
    const mails = await waitForMail(env.outbox, before + 1);
    const mail = mails[mails.length - 1] as OutboxRecord;
    const link = /https?:\/\/[^\s]+/.exec(mail.text)?.[0] ?? "";
    const token = new URL(link).searchParams.get("token") ?? "";
    const v = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null, ...(headers ? { headers } : {}) });
    expect(v.status).toBe(200);
  }
  const inn = await env.call("POST", "/api/auth/sign-in/email", { body: { email, password: PASSWORD }, ...(headers ? { headers } : {}) });
  expect(inn.status).toBe(200);
  const first = inn.setCookie.find((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c));
  if (!first) throw new Error("no session cookie");
  return first.split(";")[0] as string;
}
