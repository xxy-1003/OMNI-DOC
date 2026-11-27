/**
 * The Express app factory. index.ts calls it and then listens; tests call it with their own
 * dependencies. Middleware order is the one index.ts always had, plus the hosted identity gate (T13.2).
 *
 * Hosted gate: after the auth router, every /api request except the public routes
 * (health, ai/status, auth/*) needs a signed-in owner, and every /api/ai route except status
 * needs a verified one. The rule is closed by default, so a route added later is protected
 * until it is put on the public list. Local and sandbox mode only get req.owner (the implicit
 * owner) and no gate.
 */
import express, { type Express, type RequestHandler, type Router } from "express";
import aiRouter from "./routes/ai";
import chatRouter from "./routes/chat";
import { createDocumentsRouter } from "./routes/documents";
import { chatErrorHandler } from "./services/chatErrors";
import { healthPayload, type DataConfig } from "./config";
import type { OmniRuntimeConfig } from "./hostedConfig";
import { applyHardening, generalJsonLimit, genericErrorHandler, originCheckFor } from "./http/hardening";
import { attachOwner, exceptPublic, requireAuth, requireVerified, type OwnerResolver } from "./identity";
import { createGlobalApiLimiter } from "./abuse/globalLimiter";
import { defaultHostedLimits, type HostedLimits } from "./abuse/limits";
import { isStorageSource, localSourceOf, type DocumentStorage, type StorageSource } from "./storage/documentStorage";

export interface AppDeps {
  runtime: OmniRuntimeConfig;
  dataConfig: DataConfig;
  /**
   * Where documents live, per owner. Hosted: a hosted StorageManager (one folder per account).
   * Local and sandbox: a StorageManager, or one ready-made store that serves the implicit owner only.
   */
  storage: StorageSource | DocumentStorage;
  /** Local and sandbox: createOwnerResolver("local"). Hosted: the session-backed resolver. */
  ownerResolver: OwnerResolver;
  /** Hosted only: the /api/auth router (or a slot that forwards to it). Mounted before any body parser. */
  authMount?: RequestHandler;
  /** Hosted only: abuse limits (src/abuse/limits.ts). Defaults when omitted. */
  limits?: HostedLimits;
  /** Hosted only: clock of the global request limiter in milliseconds (tests). */
  clock?: () => number;
}

/** The routers mounted under /api (for the route-protection test). */
export interface ApiMount {
  prefix: string;
  router: Router;
}

export function createApp(deps: AppDeps): Express {
  const { runtime, dataConfig } = deps;
  const hosted = runtime.mode === "hosted";
  // Hosted mode never shares one store between accounts: it needs a per-owner source.
  if (hosted && !isStorageSource(deps.storage)) {
    throw new Error("Hosted mode needs an owner-scoped storage manager.");
  }
  const storage: StorageSource = isStorageSource(deps.storage) ? deps.storage : localSourceOf(deps.storage);
  const app = express();
  app.locals.storageSource = storage; // read by the AI routes
  const documentsRouter = createDocumentsRouter(storage);
  app.locals.apiMounts = [
    { prefix: "/api/ai/chat", router: chatRouter },
    { prefix: "/api/ai", router: aiRouter },
    { prefix: "/api/documents", router: documentsRouter },
  ] satisfies ApiMount[];

  const limits = deps.limits ?? defaultHostedLimits();

  applyHardening(app, runtime);
  // Hosted: one cheap per-address limit over every /api route (status and health included),
  // before the origin check, the owner lookup and the auth router (T13.11).
  if (hosted) app.use("/api", createGlobalApiLimiter({ ...limits.globalApi, ...(deps.clock ? { now: deps.clock } : {}) }));
  // Hosted: state-changing /api requests must come from an allowed origin. A pass-through otherwise.
  app.use("/api", originCheckFor(runtime));

  if (hosted && deps.authMount) app.use("/api/auth", deps.authMount);

  // Owner: the implicit local owner, or the signed-in account (null when signed out).
  app.use("/api", attachOwner(deps.ownerResolver));
  if (hosted) {
    app.use("/api", exceptPublic(requireAuth));
    // Unverified accounts may use documents but not the AI (every /api/ai route except status).
    app.use("/api/ai", exceptPublic(requireVerified));
  }

  // Chat route has its own larger body limit and must be mounted before the global parser.
  const chatLimit = hosted ? limits.bodyBytes.chat : (process.env.ASSISTANT_MAX_BODY_BYTES ?? "1mb");
  app.use("/api/ai/chat", express.json({ limit: chatLimit }), chatRouter, chatErrorHandler);
  if (hosted) {
    // Hosted: one body cap per route family (limits.bodyBytes). No catch-all parser.
    app.use("/api/ai", express.json({ limit: limits.bodyBytes.ai }), aiRouter);
  } else {
    app.use(express.json({ limit: generalJsonLimit(runtime) }));
    app.use("/api/ai", aiRouter);
  }

  app.get("/", (_req, res) => {
    res.json({
      message: "Welcome to OMNI API!",
      status: "Server is running",
    });
  });
  app.get("/api/health", (_req, res) => {
    res.json(healthPayload(dataConfig));
  });
  // Documents: create, list, read, save, delete, plus history and restore
  if (hosted) app.use("/api/documents", express.json({ limit: limits.bodyBytes.documents }), documentsRouter);
  else app.use("/api/documents", documentsRouter);

  // Hosted: oversized bodies and unexpected errors get a fixed generic answer.
  if (hosted) app.use(genericErrorHandler);
  return app;
}
