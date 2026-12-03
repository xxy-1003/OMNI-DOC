/**
 * The one shared AI gateway for the server process (design §16.5).
 *
 * Every route gets its provider from here, so limits, budget, queue and the
 * breaker apply to chat, extraction and the legacy generate/edit routes alike.
 * The instance is created lazily from the environment.
 *
 * Ledger location (never inside server/data in sandbox or test mode):
 *   - OMNI_LEDGER_DIR, if set (checked against the protected directories);
 *   - sandbox mode: <data root>/ledger (the data root is already checked);
 *   - hosted mode: <data root>/ledger;
 *   - tests, and plain local mode: in memory. Local mode has no spend ceiling,
 *     so a restart losing the counters costs nothing, and the default start
 *     never writes a new directory into server/data.
 */
import path from "node:path";
import type { Request } from "express";
import { getDataConfig, resolveGatewayConfig, type DataConfig, type GatewayConfig } from "../config";
import { createGeminiProvider, getChatModel, isSdkRetryOff, parseMaxOutputTokens, parseThinkingLevel, sdkClientFactoryFor, type AIProvider } from "../services/aiProvider";
import { resolveHostedLimits } from "../abuse/limits";
import { bucketOf } from "../auth/ipBackstop";
import type { OwnerIdentity } from "../identity/ownerIdentity";
import { AiGateway, createAiGateway, type GatewayOwner } from "./aiGateway";
import type { GatewayLimits } from "./gatewayLimits";

/** Local mode has one implicit owner (gateway key). Hosted requests use the account id instead (ownerFor). */
export const LOCAL_OWNER_ID = "local-owner";

export function isTestEnv(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "test" || (env.VITEST ?? "") !== "";
}

/** Returns the ledger directory, or undefined for an in-memory ledger. */
export function resolveLedgerDir(
  env: NodeJS.ProcessEnv,
  config: GatewayConfig,
  data: Pick<DataConfig, "root" | "sandbox"> | undefined,
): string | undefined {
  const explicit = (env.OMNI_LEDGER_DIR ?? "").trim();
  if (explicit !== "") return path.resolve(explicit);
  if (isTestEnv(env)) return undefined;
  if ((data?.sandbox || config.mode === "hosted") && data) return path.join(data.root, "ledger");
  return undefined;
}

export interface CreateGatewayOptions {
  env?: NodeJS.ProcessEnv;
  provider?: AIProvider;
  config?: GatewayConfig;
  data?: Pick<DataConfig, "root" | "sandbox">;
  ledgerDir?: string;
  limits?: Partial<GatewayLimits>;
  clock?: () => number;
}

export function defaultProvider(env: NodeJS.ProcessEnv = process.env): AIProvider {
  const createClient = sdkClientFactoryFor(env);
  return createGeminiProvider({
    ...(createClient ? { createClient } : {}),
    // GEMINI_SDK_RETRY=off: every call is sent once (no SDK retry, no transport retry, no Retry-After wait).
    retries: !isSdkRetryOff(env.GEMINI_SDK_RETRY),
    getApiKey: () => env.GEMINI_API_KEY,
    getModel: getChatModel,
    getMaxOutputTokens: () => parseMaxOutputTokens(env.GEMINI_MAX_OUTPUT_TOKENS),
    getThinkingLevel: () => parseThinkingLevel(env.GEMINI_THINKING_LEVEL),
  });
}

export function createGateway(options: CreateGatewayOptions = {}): AiGateway {
  const env = options.env ?? process.env;
  const config = options.config ?? resolveGatewayConfig(env);
  const ledgerDir =
    options.ledgerDir ?? resolveLedgerDir(env, config, options.data ?? (isTestEnv(env) ? undefined : getDataConfig()));
  const limits = options.limits ?? (config.mode === "hosted" ? resolveHostedLimits(env).gateway : undefined);
  return createAiGateway({
    provider: options.provider ?? defaultProvider(env),
    config,
    ledgerDir,
    // Hosted: the values come from the one HostedLimits object (abuse/limits.ts, env-tunable).
    ...(limits ? { limits } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    log: (event) => console.error(JSON.stringify({ type: event, ts: new Date().toISOString() })),
  });
}

let shared: AiGateway | null = null;

export function getGateway(): AiGateway {
  if (!shared) shared = createGateway();
  return shared;
}

/** Test helper: install a gateway (or clear it). */
export function setGatewayForTests(gateway: AiGateway | null): void {
  shared = gateway;
}

/**
 * Owner key and client IP for a request. A signed-in hosted account is keyed by its account id
 * (never the email). Local and sandbox mode, where the owner is implicit, keep LOCAL_OWNER_ID.
 */
export function ownerFor(req: Pick<Request, "ip" | "socket"> & { owner?: OwnerIdentity | null }): GatewayOwner {
  const owner = req.owner;
  const ownerId = owner && !owner.implicit && owner.accountId !== null ? owner.accountId : LOCAL_OWNER_ID;
  // req.ip honours OMNI_TRUST_PROXY and nothing else, so X-Forwarded-For cannot pick the bucket.
  // IPv6 is grouped by /64 (as in the auth backstop) so one subscriber cannot rotate addresses.
  return { ownerId, ip: bucketOf(req.ip ?? req.socket?.remoteAddress) };
}
