import "dotenv/config";
import type { RequestHandler } from "express";
import { resolveHostedLimits, type HostedLimits } from "./abuse/limits";
import { createApp } from "./app";
import { getDataConfig, resolveGatewayConfig } from "./config";
import { redactedHostedSummary, resolveHostedConfig, type OmniRuntimeConfig } from "./hostedConfig";
import { createOwnerResolver, type HostedResolverDeps, type OwnerResolver } from "./identity";
import { getGateway } from "./gateway";
import { assertModelConfig, describeForOperatorLog } from "./gateway/modelConfig";
import { MODEL } from "./services/ai";
import { getStorageManager, initHostedStorage } from "./storage";
import { resolveWorkspaceLimits, type WorkspaceLimits } from "./storage/workspaceLimits";
// Hosted mode (OMNI_MODE=hosted) validates its settings first and refuses to start when
// they are unsafe. The error names settings only, never values. Local mode is unaffected.
let runtime: OmniRuntimeConfig = { mode: "local" };
try {
  runtime = resolveHostedConfig();
  if (runtime.mode === "hosted") console.log("Hosted config:", JSON.stringify(redactedHostedSummary(runtime)));
} catch (error) {
  console.error(`Refusing to start: ${error instanceof Error ? error.message : "invalid hosted configuration."}`);
  process.exit(1);
}
// Hosted abuse limits (T13.11): one object from the environment, safe defaults, validated bounds.
// An invalid value refuses the start and names the variable only. Local mode reads none of it.
let limits: HostedLimits | undefined;
if (runtime.mode === "hosted") {
  try {
    limits = resolveHostedLimits();
  } catch (error) {
    console.error(`Refusing to start: ${error instanceof Error ? error.message : "invalid limits."}`);
    process.exit(1);
  }
}
// Data location, port and sandbox mode come from ./config (defaults unchanged:
// <cwd>/data/documents on port 3001). In sandbox mode an unsafe data root
// throws here, before the server listens or any file is touched.
const CONFIG = getDataConfig();
const PORT = CONFIG.port;
// AI start-up checks. Hosted mode without a budget, an invalid setting, or an unqualified
// GEMINI_MODEL refuse to start. Hosted mode without OMNI_PUBLIC_RELEASE=1 starts CLOSED
// (AI kill switch on, registration closed). The default local start (nothing set) passes. Only a coarse "AI: configured" line is printed; the model id is never logged.
try {
  resolveGatewayConfig();
  console.log(describeForOperatorLog(assertModelConfig({ env: process.env, defaultModel: MODEL })));
  getGateway();
} catch (error) {
  console.error(`Refusing to start: ${error instanceof Error ? error.message : "invalid AI configuration."}`);
  process.exit(1);
}
// All document files are read and written through the storage module, one owner at a time
// (storageFor(ownerId)). It makes a verified snapshot of a document before replacing or deleting
// it. Hosted: <hostedRoot>/workspaces/<accountId>/. Local and sandbox: the existing data root.
// The account id check is filled in once the auth modules are loaded; until then it refuses all.
let accountIdCheck: (value: unknown) => boolean = () => false;
// Hosted only: fairness caps per workspace (OMNI_MAX_DOCS, OMNI_MAX_DOC_BYTES, OMNI_MAX_WORKSPACE_BYTES,
// OMNI_UNVERIFIED_MAX_DOCS). An invalid value refuses to start and names the setting, never the value.
let workspaceLimits: WorkspaceLimits | undefined;
if (runtime.mode === "hosted") {
  try {
    workspaceLimits = resolveWorkspaceLimits();
  } catch (error) {
    console.error(`Refusing to start: ${error instanceof Error ? error.message : "invalid storage limits."}`);
    process.exit(1);
  }
}
const storage =
  runtime.mode === "hosted"
    ? initHostedStorage(runtime.dataRoot, (value) => accountIdCheck(value), workspaceLimits)
    : getStorageManager();
// Hosted only (T13.19): accounts. The auth modules (and the SQLite driver) are loaded with import()
// only in hosted mode, so a local or sandbox start does not even load them. The slots below keep
// the auth router and the owner resolver at their place in the middleware order (see ./app); the
// server listens only after they are filled and the checks passed. Without OMNI_PUBLIC_RELEASE=1
// registration answers 403 "Registration is closed." and existing accounts can still sign in.
let startupChecks: Promise<void> = Promise.resolve();
let authMount: RequestHandler | undefined;
let ownerResolver: OwnerResolver = createOwnerResolver("local");
if (runtime.mode === "hosted") {
  const hosted = runtime;
  let authRouter: RequestHandler | undefined;
  authMount = (req, res, next) => (authRouter ? authRouter(req, res, next) : next());
  // Until the auth modules are loaded nobody is signed in (the server is not listening yet anyway).
  let session: HostedResolverDeps["getSessionForRequest"] = async () => null;
  ownerResolver = createOwnerResolver("hosted", {
    getSessionForRequest: (req, res) => session(req, res),
    isAccountId: (value): value is string => accountIdCheck(value),
  });
  startupChecks = (async () => {
    const { assertAccountStoreReady, isAccountId, openAccountStore } = await import("./auth/accountStore");
    const { createAuth } = await import("./auth/auth");
    const { createAuthRouter } = await import("./auth/routes");
    const { createEmailSender } = await import("./email/factory");
    const store = openAccountStore({ dataRoot: hosted.dataRoot });
    assertAccountStoreReady(store.db);
    const omniAuth = createAuth({
      store,
      config: hosted,
      emailSender: createEmailSender(hosted),
      ...(limits
        ? { rateLimits: limits.auth, ipBackstop: limits.ipBackstop, signupPerIpPerDay: limits.signupPerIpPerDay }
        : {}),
    });
    await omniAuth.assertSchemaCompatible();
    authRouter = createAuthRouter(omniAuth, limits ? { bodyLimit: limits.bodyBytes.auth } : {});
    session = (req, res) => omniAuth.getSessionForRequest(req, res);
    accountIdCheck = isAccountId;
  })();
}
// Middleware, auth router, owner identity and routes are assembled by createApp (./app).
const app = createApp({
  runtime,
  dataConfig: CONFIG,
  storage,
  ownerResolver,
  ...(authMount ? { authMount } : {}),
  ...(limits ? { limits } : {}),
});

// Start server (hosted: only after the account database matches the auth library's schema)
startupChecks
  .then(() => {
    app.listen(PORT, () => {
      console.log(`OMNI server running at http://localhost:${PORT}`);
      console.log(
        `Data root: ${CONFIG.sandbox ? `${CONFIG.root} (SANDBOX)` : "default location"}`
      );
    });
  })
  .catch((error: unknown) => {
    console.error(`Refusing to start: ${error instanceof Error ? error.message : "account database check failed."}`);
    process.exit(1);
  });
