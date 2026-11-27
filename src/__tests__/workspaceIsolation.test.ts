/**
 * T13.3: owner-scoped storage (design 16.4, NR15.4, NR15.17).
 * Temp roots under os.tmpdir() only, a real Express server on an ephemeral 127.0.0.1 port, the
 * file outbox as the only "email", a mock model provider. No Gemini, no network, no server/data.
 */
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import { createApp } from "../../server/src/app";
import { isAccountId, openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { createAuth } from "../../server/src/auth/auth";
import { createAuthRouter } from "../../server/src/auth/routes";
import { resetDataConfigForTests, type DataConfig, type GatewayConfig } from "../../server/src/config";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import { createAiGateway } from "../../server/src/gateway/aiGateway";
import { setGatewayForTests } from "../../server/src/gateway";
import type { HostedConfig } from "../../server/src/hostedConfig";
import { createOwnerResolver } from "../../server/src/identity";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { resetStorageForTests } from "../../server/src/storage";
import {
  StorageError,
  createStorageManager,
  deleteWorkspace,
  type StorageManager,
} from "../../server/src/storage/documentStorage";
import { loopbackAgent } from "./helpers/loopbackAgent";

vi.setConfig({ testTimeout: 30000 });

const A = "0b6e2a8e-3c0f-4f43-9d0e-6a3d8d7a1c11";
const B = "7c1d9f20-5b44-4a8e-8f3a-2e9b6d4c0a22";
const D1 = "11111111-1111-4111-8111-111111111111";
const D2 = "22222222-2222-4222-8222-222222222222";
const MISSING = "99999999-9999-4999-8999-999999999999";

let tmp = "";
const cleanups: (() => Promise<void> | void)[] = [];

const makeDoc = (id: string, title: string, blocks = 0): OmniDocument => ({
  id,
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, type: "paragraph" as const, content: `text ${i}` })),
  relationships: [],
  views: {},
});

/** Hash of every file below `dir` (relative path + bytes). Empty string for a missing dir. */
function treeHash(dir: string): string {
  if (!existsSync(dir)) return "";
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const full = path.join(d, name);
      if (statSync(full).isDirectory()) {
        h.update(`D:${path.relative(dir, full)}\n`);
        walk(full);
      } else {
        h.update(`F:${path.relative(dir, full)}\n`);
        h.update(readFileSync(full));
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}

const hostedManager = (root: string, scope?: Parameters<typeof createStorageManager>[0]["scope"]): StorageManager =>
  createStorageManager({ mode: "hosted", hostedRoot: root, isAccountId, ...(scope ? { scope } : {}) });

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-workspace-iso-"));
  vi.stubEnv("OMNI_DATA_DIR", path.join(tmp, "legacy-data"));
  resetDataConfigForTests();
  resetStorageForTests();
  for (const method of ["log", "error", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});

afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()?.();
    } catch {
      /* already closed */
    }
  }
  setGatewayForTests(null);
  resetDataConfigForTests();
  resetStorageForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ layout and ids */

describe("storageFor: layout and owner ids", () => {
  it("hosted paths are <root>/workspaces/<accountId>/{documents,history}", async () => {
    const root = path.join(tmp, "hosted");
    const m = hostedManager(root);
    const s = m.storageFor(A);
    expect(s.documentsDir).toBe(path.join(root, "workspaces", A, "documents"));
    expect(s.historyDir).toBe(path.join(root, "workspaces", A, "history"));
    await s.create(D1, makeDoc(D1, "one"));
    await s.overwrite(D1, makeDoc(D1, "two"));
    expect(existsSync(path.join(root, "workspaces", A, "documents", `${D1}.json`))).toBe(true);
    expect(readdirSync(path.join(root, "workspaces", A, "history", D1))).toHaveLength(1);
    expect(m.storageFor(A)).toBe(s); // one store (and one set of locks) per account
  });

  it("rejects separators, '..', wrong shapes, non-strings, 'local' and 'auth' as owner ids", () => {
    const root = path.join(tmp, "hosted");
    mkdirSync(path.join(root, "auth"), { recursive: true });
    const m = hostedManager(root);
    const bad: unknown[] = [
      "",
      "..",
      "../auth",
      `${A}/..`,
      `${A}\\..`,
      `..\\${A}`,
      `${A}/documents`,
      "auth",
      "local",
      A.toUpperCase(),
      ` ${A}`,
      `${A}\0`,
      "0b6e2a8e-3c0f-3f43-9d0e-6a3d8d7a1c11", // not a v4 id: isAccountId refuses
      undefined,
      null,
      42,
      {},
    ];
    for (const id of bad) {
      expect(() => m.storageFor(id as string), String(id)).toThrow(StorageError);
    }
    expect(existsSync(path.join(root, "workspaces"))).toBe(false); // nothing created by refusals
  });

  it("refuses a hosted root that is a protected directory", () => {
    const root = path.join(tmp, "protected");
    expect(() =>
      createStorageManager({ mode: "hosted", hostedRoot: root, isAccountId, protectedDirs: [root] }),
    ).toThrow();
    expect(() =>
      createStorageManager({ mode: "hosted", hostedRoot: path.join(root, "inner"), isAccountId, protectedDirs: [root] }),
    ).toThrow();
  });
});

describe("local owner keeps the existing layout", () => {
  it("owner 'local' maps to the given documents/history folders, creates nothing, accepts no other owner", async () => {
    const documentsDir = path.join(tmp, "data", "documents");
    const historyDir = path.join(tmp, "data", "history");
    const m = createStorageManager({ mode: "local", documentsDir, historyDir });
    const s = m.storageFor("local");
    expect(s.documentsDir).toBe(documentsDir);
    expect(s.historyDir).toBe(historyDir);
    expect(existsSync(path.join(tmp, "data"))).toBe(false);
    expect(() => m.storageFor(A)).toThrow(StorageError);
    expect(() => m.storageFor("")).toThrow(StorageError);
    await s.create(D1, makeDoc(D1, "x"));
    await s.overwrite(D1, makeDoc(D1, "y"));
    expect(existsSync(path.join(documentsDir, `${D1}.json`))).toBe(true);
    expect(readdirSync(path.join(historyDir, D1))).toHaveLength(1);
    expect(existsSync(path.join(tmp, "data", "workspaces"))).toBe(false);
  });

  it("hosted refuses owner 'local'", () => {
    expect(() => hostedManager(path.join(tmp, "h")).storageFor("local")).toThrow(StorageError);
  });
});

/* ------------------------------------------------------------------ isolation (storage level) */

describe("two accounts at the storage level", () => {
  it("the same id is two separate documents; list, history and snapshots are per account", async () => {
    const m = hostedManager(path.join(tmp, "h"));
    const a = m.storageFor(A);
    const b = m.storageFor(B);
    await a.create(D1, makeDoc(D1, "A doc"));
    await a.overwrite(D1, makeDoc(D1, "A doc v2"));
    await a.overwrite(D1, makeDoc(D1, "A doc v3"));

    await expect(b.read(D1)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(b.overwrite(D1, makeDoc(D1, "B"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(b.remove(D1)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await b.listHistory(D1)).toEqual([]);
    expect(await b.list()).toEqual([]);
    const aVersions = await a.listHistory(D1);
    expect(aVersions).toHaveLength(2);
    await expect(b.restore(D1, aVersions[0]!.versionId)).rejects.toMatchObject({ code: "VERSION_NOT_FOUND" });

    await b.create(D1, makeDoc(D1, "B doc")); // same id, no clash
    expect((await a.read(D1)).title).toBe("A doc v3");
    expect((await b.read(D1)).title).toBe("B doc");
    expect((await a.list()).map((d) => d.title)).toEqual(["A doc v3"]);
    expect((await b.list()).map((d) => d.title)).toEqual(["B doc"]);
    expect(await b.listHistory(D1)).toEqual([]);
    expect(await a.listHistory(D1)).toHaveLength(2);
  });

  it("snapshot rules hold per account: retention, snapshot before overwrite, fail closed", async () => {
    const root = path.join(tmp, "h");
    const failFor = { id: "" };
    const m = hostedManager(root, {
      retention: 3,
      fs: {
        open: ((file: Parameters<typeof nodeFs.open>[0], flags?: Parameters<typeof nodeFs.open>[1]) => {
          if (failFor.id && String(file).includes(failFor.id) && String(file).includes("history")) {
            return Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
          }
          return nodeFs.open(file, flags);
        }) as typeof nodeFs.open,
      },
    });
    const a = m.storageFor(A);
    const b = m.storageFor(B);
    await a.create(D1, makeDoc(D1, "a0"));
    await b.create(D1, makeDoc(D1, "b0"));
    for (let i = 1; i <= 6; i++) await a.overwrite(D1, makeDoc(D1, `a${i}`));
    expect(await a.listHistory(D1)).toHaveLength(3); // retention per account
    expect(await b.listHistory(D1)).toHaveLength(0); // B's history is not A's

    failFor.id = A;
    const beforeA = treeHash(path.join(root, "workspaces", A));
    await expect(a.overwrite(D1, makeDoc(D1, "never"))).rejects.toMatchObject({ code: "SNAPSHOT_FAILED" });
    await expect(a.remove(D1)).rejects.toMatchObject({ code: "SNAPSHOT_FAILED" });
    expect(treeHash(path.join(root, "workspaces", A))).toBe(beforeA); // fail closed, unchanged
    await expect(b.overwrite(D1, makeDoc(D1, "b1"))).resolves.toMatchObject({ title: "b1" }); // B unaffected
    expect(await b.listHistory(D1)).toHaveLength(1);
  });

  it("locks: independent per owner, serialized per (owner, id)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const started: string[] = [];
    const m = hostedManager(path.join(tmp, "h"), {
      fs: {
        readFile: (async (file: Parameters<typeof nodeFs.readFile>[0], opts?: unknown) => {
          const f = String(file);
          if (f.includes(A) && f.includes("documents")) {
            started.push("A-read");
            if (started.filter((s) => s === "A-read").length === 1) await gate; // hold the first A update
          } else if (f.includes(B) && f.includes("documents")) {
            started.push("B-read");
          }
          return nodeFs.readFile(file, opts as never);
        }) as typeof nodeFs.readFile,
      },
    });
    const a = m.storageFor(A);
    const b = m.storageFor(B);
    await a.create(D1, makeDoc(D1, "a"));
    await b.create(D1, makeDoc(D1, "b"));
    started.length = 0;

    const a1 = a.overwrite(D1, makeDoc(D1, "a1")); // blocked in readFile
    const a2 = a.overwrite(D1, makeDoc(D1, "a2")); // must queue behind a1
    await new Promise((r) => setTimeout(r, 30));
    // B, same id, finishes while A's first update is still held.
    await expect(b.overwrite(D1, makeDoc(D1, "b1"))).resolves.toMatchObject({ title: "b1" });
    expect(started).toEqual(["A-read", "B-read"]); // a2 has not started reading
    release();
    await Promise.all([a1, a2]);
    expect((await a.read(D1)).title).toBe("a2");
    expect(await a.listHistory(D1)).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ deleteWorkspace */

describe("deleteWorkspace", () => {
  async function seed(m: StorageManager) {
    const a = m.storageFor(A);
    const b = m.storageFor(B);
    await a.create(D1, makeDoc(D1, "a1"));
    await a.create(D2, makeDoc(D2, "a2"));
    await a.overwrite(D1, makeDoc(D1, "a1b"));
    await a.overwrite(D1, makeDoc(D1, "a1c"));
    await b.create(D1, makeDoc(D1, "b1"));
  }

  it("dry run counts and removes nothing; a real run removes only that account's folder", async () => {
    const root = path.join(tmp, "h");
    mkdirSync(path.join(root, "auth"), { recursive: true });
    writeFileSync(path.join(root, "auth", "accounts.db"), "x");
    const m = hostedManager(root);
    await seed(m);
    const hashAll = treeHash(root);

    const dry = await m.deleteWorkspace(A, { dryRun: true });
    expect(dry).toEqual({ dryRun: true, existed: true, documents: 2, snapshots: 2, files: 4, directories: 4 });
    expect(treeHash(root)).toBe(hashAll);

    const hashB = treeHash(path.join(root, "workspaces", B));
    const real = await m.deleteWorkspace(A);
    expect(real).toMatchObject({ dryRun: false, existed: true, documents: 2, snapshots: 2 });
    expect(existsSync(path.join(root, "workspaces", A))).toBe(false);
    expect(treeHash(path.join(root, "workspaces", B))).toBe(hashB);
    expect(readFileSync(path.join(root, "auth", "accounts.db"), "utf8")).toBe("x");

    const again = await m.deleteWorkspace(A);
    expect(again).toMatchObject({ existed: false, documents: 0, files: 0 });
    // A fresh store for A works after deletion.
    await m.storageFor(A).create(D1, makeDoc(D1, "again"));
    expect((await m.storageFor(A).list()).map((d) => d.title)).toEqual(["again"]);
  });

  it("returns counts only (no paths or names) and refuses bad ids and local mode", async () => {
    const root = path.join(tmp, "h");
    const m = hostedManager(root);
    await seed(m);
    const result = await m.deleteWorkspace(A, { dryRun: true });
    expect(Object.keys(result).sort()).toEqual(["directories", "documents", "dryRun", "existed", "files", "snapshots"]);
    for (const bad of ["..", "auth", "../" + A, `${A}/..`, "", "local"]) {
      await expect(m.deleteWorkspace(bad), bad).rejects.toBeInstanceOf(StorageError);
      await expect(deleteWorkspace({ hostedRoot: root, accountId: bad, isAccountId }), bad).rejects.toBeInstanceOf(StorageError);
    }
    expect(existsSync(path.join(root, "workspaces", A))).toBe(true);
    const local = createStorageManager({ mode: "local", documentsDir: path.join(tmp, "d"), historyDir: path.join(tmp, "hi") });
    await expect(local.deleteWorkspace(A)).rejects.toMatchObject({ code: "WORKSPACE_REFUSED" });
  });

  it("refuses a workspace entry that is a plain file", async () => {
    const root = path.join(tmp, "h");
    mkdirSync(path.join(root, "workspaces"), { recursive: true });
    writeFileSync(path.join(root, "workspaces", A), "not a dir");
    await expect(deleteWorkspace({ hostedRoot: root, accountId: A, isAccountId })).rejects.toMatchObject({
      code: "WORKSPACE_REFUSED",
    });
    expect(existsSync(path.join(root, "workspaces", A))).toBe(true);
  });
});

/* ------------------------------------------------------------------ static checks */

describe("static: no unscoped storage access", () => {
  const serverSrc = path.resolve(__dirname, "../../server/src");
  const read = (rel: string) => readFileSync(path.join(serverSrc, rel), "utf8");

  it("documentStorage exports no function that returns an unscoped store of the data root", () => {
    const source = read("storage/documentStorage.ts");
    const names = [...source.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]).sort();
    expect(names).toEqual(
      [
        "createDocumentStorage", // building block: explicit folders, used by the manager and unit tests
        "createStorageManager",
        "deleteWorkspace",
        "isStorageError",
        "isStorageSource",
        "localSourceOf",
      ].sort(),
    );
    const index = read("storage/index.ts");
    const indexNames = [...index.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]).sort();
    expect(indexNames).toEqual(["getStorageManager", "initHostedStorage", "resetStorageForTests"]);
    expect(index).not.toMatch(/export (?:async )?function getStorage\b/);
  });

  const routeFiles = ["app.ts", "routes/ai.ts", "routes/aiHandlers.ts", "routes/chat.ts", "routes/documents.ts", "routes/aiStatus.ts"];

  it("routes never build a store or touch the file system; documents and AI go through storageFor/ownerOf", () => {
    for (const file of routeFiles) {
      const text = read(file);
      expect(text, file).not.toMatch(/createDocumentStorage|getDataConfig|documentsDir|historyDir|node:fs|getStorage\(/);
    }
    const documents = read("routes/documents.ts");
    // T13.4: the owner's verified flag is passed along (storageFor(owner.ownerId, { verified })).
    expect(documents).toMatch(/ownerOf\(req\)/);
    expect(documents).toMatch(/storageFor\(owner\.ownerId, \{ verified: owner\.verified \}\)/);
    // Every handler obtains its store from scopeFor before using storage.
    const handlerCount = [...documents.matchAll(/async (create|list|get|put|remove|history|restore)\(req/g)].length;
    expect(handlerCount).toBe(7);
    expect([...documents.matchAll(/= scopeFor\(source, req, res\)/g)]).toHaveLength(7);
    expect(read("routes/aiHandlers.ts")).toMatch(/scopeFor\(storage, req, res\)/);
    expect(read("routes/ai.ts")).toMatch(/storageSource|getStorageManager/);
  });

  it("no other server module reads documents outside the storage folder", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : [],
      );
    for (const file of walk(serverSrc)) {
      const rel = path.relative(serverSrc, file).replace(/\\/g, "/");
      if (rel.startsWith("storage/")) continue;
      expect(readFileSync(file, "utf8"), rel).not.toMatch(/createDocumentStorage/);
    }
  });
});

/* ------------------------------------------------------------------ property */

describe("property: random operations by two owners never change the other's files", () => {
  type Op = { owner: "A" | "B"; kind: "create" | "overwrite" | "remove" | "restore" | "history" | "list"; doc: number };
  const ids = [D1, D2, MISSING];
  const opArb: fc.Arbitrary<Op> = fc.record({
    owner: fc.constantFrom("A" as const, "B" as const),
    kind: fc.constantFrom("create" as const, "overwrite" as const, "remove" as const, "restore" as const, "history" as const, "list" as const),
    doc: fc.integer({ min: 0, max: 2 }),
  });

  it("each owner's tree hash is unchanged by the other owner's operations", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 4, maxLength: 14 }), async (ops) => {
        const root = mkdtempSync(path.join(tmp, "prop-"));
        const m = hostedManager(root);
        const scopeOf = { A: m.storageFor(A), B: m.storageFor(B) };
        const dirOf = { A: path.join(root, "workspaces", A), B: path.join(root, "workspaces", B) };
        let n = 0;
        for (const op of ops) {
          const other = op.owner === "A" ? "B" : "A";
          const before = treeHash(dirOf[other]);
          const s = scopeOf[op.owner];
          const id = ids[op.doc]!;
          try {
            if (op.kind === "create") await s.create(id, makeDoc(id, `t${n++}`));
            else if (op.kind === "overwrite") await s.overwrite(id, makeDoc(id, `t${n++}`, n % 3));
            else if (op.kind === "remove") await s.remove(id);
            else if (op.kind === "restore") {
              const v = await s.listHistory(id);
              if (v[0]) await s.restore(id, v[0].versionId);
              else await s.restore(id, "1700000000000-0001-deadbeef").catch(() => undefined);
            } else if (op.kind === "history") await s.listHistory(id);
            else await s.list();
          } catch (error) {
            const code = (error as { code?: string }).code;
            expect(["ENOENT", "DOCUMENT_EXISTS", "VERSION_NOT_FOUND"]).toContain(code);
          }
          expect(treeHash(dirOf[other])).toBe(before);
        }
        // Everything under the hosted root belongs to one of the two accounts.
        expect(readdirSync(root).every((x) => x === "workspaces")).toBe(true);
        const ws = path.join(root, "workspaces");
        expect((existsSync(ws) ? readdirSync(ws) : []).every((x) => x === A || x === B)).toBe(true);
        rmSync(root, { recursive: true, force: true });
      }),
      { numRuns: 25 },
    );
  });
});

/* ------------------------------------------------------------------ HTTP: two real accounts */

const BASE = "https://omni.example.test";
const PASSWORD = "correct horse battery";
const GENEROUS = {
  fallback: { window: 60, max: 10000 },
  signIn: { window: 60, max: 10000 },
  signUp: { window: 60, max: 10000 },
  resendVerification: { window: 60, max: 10000 },
  requestPasswordReset: { window: 60, max: 10000 },
};

type Body = { document: OmniDocument; documents: OmniDocument[]; versions: { versionId: string }[] };
type Reply = { status: number; text: string; json: Body };

async function startHosted() {
  const root = path.join(tmp, "http-root");
  const outbox = path.join(root, "outbox");
  const config: HostedConfig = {
    mode: "hosted",
    dataRoot: root,
    authSecret: "t13-3-test-secret-t13-3-test-secret-0123456789",
    publicBaseUrl: BASE,
    allowedOrigins: [BASE],
    emailProvider: "api",
    emailFrom: "no-reply@omni.example.test",
    unverifiedTtlDays: 7,
    aiDailyBudgetUsd: 5,
    publicAccess: true,
    deleteInactiveDays: undefined,
    allowInsecureLocalhost: false,
    trustProxy: 1,
  };
  const dataConfig: DataConfig = {
    root,
    documentsDir: path.join(root, "documents"),
    historyDir: path.join(root, "history"),
    sandbox: false,
    port: 0,
    label: "default",
  };
  const provider: AIProvider = {
    generateJson: async () => "{}",
    generateWithUsage: async () => ({ text: "not json", usage: { inputTokens: 1, outputTokens: 1, reported: true } }),
  };
  const gatewayConfig: GatewayConfig = { mode: "hosted", aiEnabled: true, dailyBudgetUsd: 5, publicReleaseApproved: true };
  setGatewayForTests(createAiGateway({ provider, config: gatewayConfig }));
  const store: AccountStore = openAccountStore({ dataRoot: root });
  cleanups.push(() => store.close());
  const omni = createAuth({
    store,
    config,
    emailSender: new FileOutboxSender({ config: { mode: "local" }, dir: outbox }),
    rateLimits: GENEROUS,
  });
  const app = createApp({
    runtime: config,
    dataConfig,
    storage: createStorageManager({ mode: "hosted", hostedRoot: root, isAccountId }),
    ownerResolver: createOwnerResolver("hosted", {
      getSessionForRequest: (req, res) => omni.getSessionForRequest(req, res),
      isAccountId,
    }),
    authMount: createAuthRouter(omni),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        loopbackAgent.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );

  const call = (method: string, urlPath: string, o: { body?: unknown; cookie?: string; origin?: string | null } = {}) =>
    new Promise<Reply & { setCookie: string[] }>((resolve, reject) => {
      const headers: Record<string, string> = {};
      const origin = o.origin === undefined ? BASE : o.origin;
      if (origin !== null) headers.origin = origin;
      if (o.cookie) headers.cookie = o.cookie;
      let payload: string | undefined;
      if (o.body !== undefined) {
        payload = JSON.stringify(o.body);
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }
      const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: loopbackAgent }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => {
          let json = null as unknown as Body;
          try {
            if (text !== "") json = JSON.parse(text) as Body;
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, text, json, setCookie: (res.headers["set-cookie"] as string[] | undefined) ?? [] });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  async function signUp(email: string): Promise<{ cookie: string; accountId: string }> {
    const up = await call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD } });
    expect(up.status).toBe(200);
    let mail: OutboxRecord | undefined;
    for (const start = Date.now(); Date.now() - start < 4000; await new Promise((r) => setTimeout(r, 25))) {
      mail = (await readOutbox(outbox)).pop(); // the newest mail is this sign-up's verification link
      if (mail) break;
    }
    const link = /https?:\/\/[^\s]+/.exec(mail?.text ?? "")?.[0] ?? "";
    const token = new URL(link).searchParams.get("token") ?? "";
    expect((await call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null })).status).toBe(200);
    const inn = await call("POST", "/api/auth/sign-in/email", { body: { email, password: PASSWORD } });
    expect(inn.status).toBe(200);
    const cookie = inn.setCookie.find((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c))?.split(";")[0] ?? "";
    expect(cookie).not.toBe("");
    const accountId = store.findByEmailNormalized(email)?.id as string;
    expect(isAccountId(accountId)).toBe(true);
    return { cookie, accountId };
  }
  return { root, call, signUp };
}

describe("hosted HTTP: account A and account B", () => {
  it("another account's document id answers exactly like a missing one on every document and AI route", async () => {
    const env = await startHosted();
    const a = await env.signUp("alice@example.test");
    const b = await env.signUp("bob@example.test");

    const created = await env.call("POST", "/api/documents", { cookie: a.cookie, body: { title: "Alice secret" } });
    expect(created.status).toBe(201);
    const docId = created.json.document.id as string;
    const saved = await env.call("PUT", `/api/documents/${docId}`, {
      cookie: a.cookie,
      body: { ...created.json.document, title: "Alice secret v2" },
    });
    expect(saved.status).toBe(200);
    const versions = (await env.call("GET", `/api/documents/${docId}/history`, { cookie: a.cookie })).json.versions as { versionId: string }[];
    expect(versions).toHaveLength(1);
    const versionId = versions[0]!.versionId;

    const aDir = path.join(env.root, "workspaces", a.accountId);
    expect(existsSync(path.join(aDir, "documents", `${docId}.json`))).toBe(true);
    expect(existsSync(path.join(aDir, "history", docId))).toBe(true);
    const aHash = treeHash(aDir);

    const bodyFor = (id: string) => ({ ...created.json.document, id, title: "Bob was here" });
    const cases: [string, (id: string) => string, (id: string) => unknown][] = [
      ["GET", (id) => `/api/documents/${id}`, () => undefined],
      ["PUT", (id) => `/api/documents/${id}`, bodyFor],
      ["DELETE", (id) => `/api/documents/${id}`, () => undefined],
      ["GET", (id) => `/api/documents/${id}/history`, () => undefined],
      ["POST", (id) => `/api/documents/${id}/history/${versionId}/restore`, () => undefined],
      ["POST", () => "/api/ai/edit", (id) => ({ documentId: id, instruction: "make it shorter" })],
    ];
    for (const [method, url, body] of cases) {
      const foreign = await env.call(method, url(docId), { cookie: b.cookie, ...(body(docId) !== undefined ? { body: body(docId) } : {}) });
      const missing = await env.call(method, url(MISSING), { cookie: b.cookie, ...(body(MISSING) !== undefined ? { body: body(MISSING) } : {}) });
      expect(foreign.status, `${method} ${url(docId)}`).toBe(missing.status);
      expect(foreign.text.split(docId).join("ID")).toBe(missing.text.split(MISSING).join("ID"));
      expect(foreign.text).not.toContain("Alice");
    }
    // Spot-check the concrete shapes of the two main answers.
    const get404 = await env.call("GET", `/api/documents/${docId}`, { cookie: b.cookie });
    expect(get404.status).toBe(404);
    expect(get404.json).toEqual({ success: false, message: "Document not found." });
    expect((await env.call("POST", `/api/documents/${docId}/history/${versionId}/restore`, { cookie: b.cookie })).status).toBe(404);

    // Lists: each account sees only its own.
    const bList = await env.call("GET", "/api/documents", { cookie: b.cookie });
    expect(bList.json.documents).toEqual([]);
    expect((await env.call("GET", "/api/documents", { cookie: a.cookie })).json.documents).toHaveLength(1);

    // None of B's attempts changed A's files.
    expect(treeHash(aDir)).toBe(aHash);
    const stillThere = await env.call("GET", `/api/documents/${docId}`, { cookie: a.cookie });
    expect(stillThere.json.document.title).toBe("Alice secret v2");

    // B can create a document with its own files under its own account folder only.
    const bDoc = await env.call("POST", "/api/documents", { cookie: b.cookie, body: { title: "Bob doc" } });
    expect(bDoc.status).toBe(201);
    const bDir = path.join(env.root, "workspaces", b.accountId);
    expect(existsSync(path.join(bDir, "documents", `${bDoc.json.document.id}.json`))).toBe(true);
    expect(existsSync(path.join(aDir, "documents", `${bDoc.json.document.id}.json`))).toBe(false);
    expect(treeHash(aDir)).toBe(aHash);
  });

  it("forged and traversal document ids are rejected and nothing is written outside the account folder", async () => {
    const env = await startHosted();
    const a = await env.signUp("carol@example.test");
    const before = treeHash(path.join(env.root, "workspaces"));
    const authNames = () => (existsSync(path.join(env.root, "auth")) ? readdirSync(path.join(env.root, "auth")).sort() : []);
    const authBefore = authNames();
    const forged = ["..", "%2e%2e", "..%2F..%2Fauth", "..%5C..%5Cauth", "auth", "local", "x".repeat(40)];
    for (const id of forged) {
      for (const [method, suffix] of [["GET", ""], ["PUT", ""], ["DELETE", ""], ["GET", "/history"]] as const) {
        const r = await env.call(method, `/api/documents/${id}${suffix}`, { cookie: a.cookie, body: method === "PUT" ? {} : undefined });
        expect([400, 404], `${method} ${id}${suffix}`).toContain(r.status);
      }
      const restore = await env.call("POST", `/api/documents/${id}/history/..%2F..%2Fx/restore`, { cookie: a.cookie });
      expect([400, 404]).toContain(restore.status);
    }
    const badVersion = await env.call("POST", `/api/documents/${D1}/history/..%2F..%2Fx/restore`, { cookie: a.cookie });
    expect(badVersion.status).toBe(400);
    expect(treeHash(path.join(env.root, "workspaces"))).toBe(before);
    expect(authNames()).toEqual(authBefore); // document paths never reach <root>/auth
  });

  it("an unauthenticated request never reaches storage (401, no workspace folder created)", async () => {
    const env = await startHosted();
    const r = await env.call("GET", "/api/documents");
    expect(r.status).toBe(401);
    expect(existsSync(path.join(env.root, "workspaces"))).toBe(false);
  });
});

/* ------------------------------------------------------------------ local HTTP layout */

describe("local mode over HTTP keeps the existing layout", () => {
  it("documents land in <root>/documents and history in <root>/history, with no workspaces folder", async () => {
    const root = path.join(tmp, "local-root");
    const documentsDir = path.join(root, "documents");
    const historyDir = path.join(root, "history");
    const dataConfig: DataConfig = { root, documentsDir, historyDir, sandbox: false, port: 0, label: "default" };
    const app = createApp({
      runtime: { mode: "local" },
      dataConfig,
      storage: createStorageManager({ mode: "local", documentsDir, historyDir }),
      ownerResolver: createOwnerResolver("local"),
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          loopbackAgent.destroy();
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    const call = (method: string, urlPath: string, body?: unknown) =>
      new Promise<{ status: number; json: Body }>((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const headers: Record<string, string> = payload
          ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }
          : {};
        const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: loopbackAgent }, (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, json: (text ? JSON.parse(text) : null) as Body }));
        });
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
      });
    const created = await call("POST", "/api/documents", { title: "Local doc" });
    expect(created.status).toBe(201);
    const id = created.json.document.id as string;
    expect((await call("PUT", `/api/documents/${id}`, { ...created.json.document, title: "v2" })).status).toBe(200);
    expect(existsSync(path.join(documentsDir, `${id}.json`))).toBe(true);
    expect(readdirSync(path.join(historyDir, id))).toHaveLength(1);
    expect(existsSync(path.join(root, "workspaces"))).toBe(false);
    expect((await call("GET", "/api/documents")).json.documents).toHaveLength(1);
  });
});
