/**
 * T13.4: storage fairness caps per workspace (design 16.4 and 16.12, NR15.18, NR15.21).
 * Temp roots under os.tmpdir() only, a real Express server on an ephemeral 127.0.0.1 port (keep-alive
 * loopback agent), the file outbox as the only "email". No Gemini, no network, no server/data.
 *
 * **Validates: Requirements NR15.18, NR15.21**
 */
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OmniDocumentSchema, type OmniDocument } from "@shared/document";
import { createApp } from "../../server/src/app";
import { isAccountId, openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { createAuth } from "../../server/src/auth/auth";
import { createAuthRouter } from "../../server/src/auth/routes";
import { resetDataConfigForTests, type DataConfig, type GatewayConfig } from "../../server/src/config";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import { createAiGateway } from "../../server/src/gateway/aiGateway";
import { setGatewayForTests } from "../../server/src/gateway";
import { HostedConfigError, type HostedConfig } from "../../server/src/hostedConfig";
import { createOwnerResolver } from "../../server/src/identity";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { resetStorageForTests } from "../../server/src/storage";
import {
  StorageError,
  createStorageManager,
  type StorageManager,
} from "../../server/src/storage/documentStorage";
import {
  DEFAULT_WORKSPACE_LIMITS,
  WORKSPACE_LIMIT_MESSAGE,
  quotaFor,
  resolveWorkspaceLimits,
  type WorkspaceLimits,
} from "../../server/src/storage/workspaceLimits";
import { loopbackAgent } from "./helpers/loopbackAgent";

vi.setConfig({ testTimeout: 60000 });

const A = "0b6e2a8e-3c0f-4f43-9d0e-6a3d8d7a1c11";
const B = "7c1d9f20-5b44-4a8e-8f3a-2e9b6d4c0a22";
const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

let tmp = "";
const cleanups: (() => Promise<void> | void)[] = [];
const logLines: string[] = [];

/* ------------------------------------------------------------------ helpers */

const makeDoc = (docId: string, pad: number): OmniDocument =>
  OmniDocumentSchema.parse({
    id: docId,
    title: "t",
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks: [{ id: "b0", type: "paragraph", content: "x".repeat(pad) }],
    relationships: [],
    views: {},
  });
const sizeOf = (d: OmniDocument) => Buffer.byteLength(JSON.stringify(d, null, 2), "utf8");
const MIN = sizeOf(makeDoc(id(0), 1));
/** Unit size: one "slot" of room. A document of k units serializes to exactly k * UNIT bytes. */
const UNIT = MIN + 100;
const docUnits = (docId: string, units: number): OmniDocument => {
  const doc = makeDoc(docId, units * UNIT - MIN + 1);
  expect(sizeOf(doc)).toBe(units * UNIT);
  return doc;
};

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

const limitsOf = (over: Partial<WorkspaceLimits> = {}): WorkspaceLimits => ({
  maxDocs: 10,
  maxDocBytes: 3 * UNIT,
  maxWorkspaceBytes: 6 * UNIT,
  unverifiedMaxDocs: 2,
  ...over,
});

const hosted = (root: string, limits?: WorkspaceLimits, scope?: Parameters<typeof createStorageManager>[0]["scope"]): StorageManager =>
  createStorageManager({
    mode: "hosted",
    hostedRoot: root,
    isAccountId,
    ...(limits ? { limits } : {}),
    ...(scope ? { scope } : {}),
  });

const wsDir = (root: string, account: string) => path.join(root, "workspaces", account);

async function refused(promise: Promise<unknown>, limit: string): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StorageError);
  const e = error as StorageError;
  expect(e.code).toBe("WORKSPACE_LIMIT");
  expect(e.limit).toBe(limit);
  expect(e.message).toBe(WORKSPACE_LIMIT_MESSAGE);
  expect(e.message).not.toMatch(/\d/);
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-ws-limits-"));
  resetDataConfigForTests();
  resetStorageForTests();
  logLines.length = 0;
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logLines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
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
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ configuration */

describe("limits configuration", () => {
  it("defaults are 200 documents, 1 MiB per document, 50 MiB per workspace, 5 unverified documents", () => {
    expect(resolveWorkspaceLimits({})).toEqual({
      maxDocs: 200,
      maxDocBytes: 1024 * 1024,
      maxWorkspaceBytes: 50 * 1024 * 1024,
      unverifiedMaxDocs: 5,
    });
    expect(resolveWorkspaceLimits({ OMNI_MAX_DOCS: "  " })).toEqual({ ...DEFAULT_WORKSPACE_LIMITS });
  });

  it("accepts overrides inside the bounds", () => {
    const l = resolveWorkspaceLimits({
      OMNI_MAX_DOCS: "50",
      OMNI_MAX_DOC_BYTES: "204800",
      OMNI_MAX_WORKSPACE_BYTES: "10485760",
      OMNI_UNVERIFIED_MAX_DOCS: "3",
    });
    expect(l).toEqual({ maxDocs: 50, maxDocBytes: 204800, maxWorkspaceBytes: 10485760, unverifiedMaxDocs: 3 });
  });

  it("refuses values out of bounds or not whole numbers, naming the settings and never the values", () => {
    const bads: [string, string][] = [
      ["OMNI_MAX_DOCS", "0"],
      ["OMNI_MAX_DOCS", "100001"],
      ["OMNI_MAX_DOCS", "abc"],
      ["OMNI_MAX_DOCS", "1.5"],
      ["OMNI_MAX_DOCS", "-4"],
      ["OMNI_MAX_DOC_BYTES", "100"],
      ["OMNI_MAX_DOC_BYTES", "999999999999"],
      ["OMNI_MAX_WORKSPACE_BYTES", "5"],
      ["OMNI_UNVERIFIED_MAX_DOCS", "0"],
      ["OMNI_UNVERIFIED_MAX_DOCS", "99999"],
    ];
    for (const [name, value] of bads) {
      let caught: unknown;
      try {
        resolveWorkspaceLimits({ [name]: value });
      } catch (e) {
        caught = e;
      }
      expect(caught, `${name}=${value}`).toBeInstanceOf(HostedConfigError);
      const err = caught as HostedConfigError;
      expect(err.settings).toEqual([name]);
      expect(err.message).not.toContain(value === "0" ? "=0" : value);
    }
  });

  it("refuses a per-document cap above the workspace cap", () => {
    expect(() => resolveWorkspaceLimits({ OMNI_MAX_DOC_BYTES: "2097152", OMNI_MAX_WORKSPACE_BYTES: "1048576" })).toThrow(
      HostedConfigError,
    );
  });

  it("an unverified allowance at or above the full count is reported as the ordinary count cap", () => {
    expect(quotaFor({ ...DEFAULT_WORKSPACE_LIMITS, unverifiedMaxDocs: 5 }, false)).toMatchObject({ maxDocs: 5, countLimit: "UNVERIFIED_LIMIT" });
    expect(quotaFor({ ...DEFAULT_WORKSPACE_LIMITS, maxDocs: 4, unverifiedMaxDocs: 5 }, false)).toMatchObject({ maxDocs: 4, countLimit: "DOC_COUNT" });
    expect(quotaFor(DEFAULT_WORKSPACE_LIMITS, true)).toMatchObject({ maxDocs: 200, countLimit: "DOC_COUNT" });
  });
});

/* ------------------------------------------------------------------ the store */

describe("hosted store caps", () => {
  it("document count: a new document beyond the cap is refused and nothing is written", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf({ maxDocs: 3 })).storageFor(A);
    for (let n = 1; n <= 3; n++) await store.create(id(n), docUnits(id(n), 1));
    const before = treeHash(wsDir(root, A));
    await refused(store.create(id(4), docUnits(id(4), 1)), "DOC_COUNT");
    expect(treeHash(wsDir(root, A))).toBe(before);
    expect(readdirSync(path.join(wsDir(root, A), "documents"))).toHaveLength(3);
  });

  it("size per document: a create above the cap is refused before the workspace folder exists", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf()).storageFor(A);
    await refused(store.create(id(1), docUnits(id(1), 4)), "DOC_SIZE");
    expect(existsSync(wsDir(root, A))).toBe(false);
    await store.create(id(1), docUnits(id(1), 3)); // exactly the cap is fine
    expect(statSync(path.join(wsDir(root, A), "documents", `${id(1)}.json`)).size).toBe(3 * UNIT);
  });

  it("size per document: an overwrite above the cap is refused with no snapshot and no change", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf()).storageFor(A);
    await store.create(id(1), docUnits(id(1), 1));
    const before = treeHash(wsDir(root, A));
    await refused(store.overwrite(id(1), docUnits(id(1), 4)), "DOC_SIZE");
    expect(treeHash(wsDir(root, A))).toBe(before);
    expect(existsSync(path.join(wsDir(root, A), "history"))).toBe(false);
  });

  it("total size: a create or an overwrite that pushes the total over the cap is refused; refusal leaves files and snapshots byte-identical", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf()).storageFor(A); // total cap = 6 units
    await store.create(id(1), docUnits(id(1), 3));
    await store.create(id(2), docUnits(id(2), 2));
    await store.overwrite(id(2), docUnits(id(2), 2)); // gives document 2 one snapshot
    const before = treeHash(wsDir(root, A));

    await refused(store.create(id(3), docUnits(id(3), 2)), "WORKSPACE_SIZE"); // 3+2+2 = 7 > 6
    await store.create(id(3), docUnits(id(3), 1)); // 3+2+1 = 6 is exactly the cap: allowed
    const full = treeHash(wsDir(root, A));
    expect(full).not.toBe(before);
    await refused(store.overwrite(id(2), docUnits(id(2), 3)), "WORKSPACE_SIZE"); // 3+3+1 = 7 > 6
    expect(treeHash(wsDir(root, A))).toBe(full); // no file changed and no snapshot was added
    expect(readdirSync(path.join(wsDir(root, A), "history", id(2)))).toHaveLength(1);
  });

  it("an update that keeps or shrinks a document is allowed at every cap; growth by even one unit is not", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf({ maxDocs: 3 })).storageFor(A); // at the cap in count AND bytes below
    await store.create(id(1), docUnits(id(1), 3));
    await store.create(id(2), docUnits(id(2), 2));
    await store.create(id(3), docUnits(id(3), 1)); // 3 documents, 6 units: full on both
    await refused(store.create(id(4), docUnits(id(4), 1)), "DOC_COUNT");
    await refused(store.overwrite(id(3), docUnits(id(3), 2)), "WORKSPACE_SIZE");
    await store.overwrite(id(1), docUnits(id(1), 3)); // same size
    await store.overwrite(id(1), docUnits(id(1), 2)); // shrink
    await store.overwrite(id(2), docUnits(id(2), 1)); // shrink
    await store.overwrite(id(3), docUnits(id(3), 3)); // now 2+1+3 = 6: grows into the freed space
    await store.overwrite(id(3), docUnits(id(3), 3)); // same size
    await refused(store.overwrite(id(2), docUnits(id(2), 2)), "WORKSPACE_SIZE"); // 2+2+3 = 7
  });

  it("a document already above a lowered cap can still be saved smaller or the same, never larger", async () => {
    const root = path.join(tmp, "h");
    await hosted(root, limitsOf({ maxDocBytes: 5 * UNIT, maxWorkspaceBytes: 20 * UNIT })).storageFor(A).create(id(1), docUnits(id(1), 5));
    const lowered = hosted(root, limitsOf({ maxDocBytes: 3 * UNIT, maxWorkspaceBytes: 20 * UNIT })).storageFor(A); // a restart with a lower cap
    await lowered.overwrite(id(1), docUnits(id(1), 5)); // same size
    await lowered.overwrite(id(1), docUnits(id(1), 4)); // smaller, still above the cap
    await refused(lowered.overwrite(id(1), docUnits(id(1), 5)), "DOC_SIZE");
  });

  it("delete is always allowed and frees its space and its count at once", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf({ maxDocs: 2, maxWorkspaceBytes: 6 * UNIT })).storageFor(A);
    await store.create(id(1), docUnits(id(1), 3));
    await store.create(id(2), docUnits(id(2), 3));
    await refused(store.create(id(3), docUnits(id(3), 1)), "DOC_COUNT");
    await store.remove(id(1));
    await store.create(id(3), docUnits(id(3), 3)); // count and bytes are free again
    await refused(store.create(id(4), docUnits(id(4), 1)), "DOC_COUNT");
    await store.remove(id(2));
    await store.remove(id(3));
    expect(readdirSync(path.join(wsDir(root, A), "documents"))).toHaveLength(0);
    await store.create(id(5), docUnits(id(5), 3));
  });

  it("restore is checked too: a restore that would exceed the total or the count is refused before any snapshot", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf({ maxDocs: 3 })).storageFor(A);
    await store.create(id(1), docUnits(id(1), 3));
    await store.overwrite(id(1), docUnits(id(1), 1)); // snapshot of the 3-unit version
    const [version] = await store.listHistory(id(1));
    await store.create(id(2), docUnits(id(2), 3));
    await store.create(id(3), docUnits(id(3), 2)); // 1+3+2 = 6: full
    const before = treeHash(wsDir(root, A));
    await refused(store.restore(id(1), version!.versionId), "WORKSPACE_SIZE"); // 3+3+2 = 8
    expect(treeHash(wsDir(root, A))).toBe(before);
    await store.remove(id(3));
    const afterDelete = treeHash(wsDir(root, A));
    expect((await store.restore(id(1), version!.versionId)).id).toBe(id(1)); // 3+3 = 6
    expect(treeHash(wsDir(root, A))).not.toBe(afterDelete);

    // a deleted document counts as new when it is restored
    const small = hosted(path.join(tmp, "h2"), limitsOf({ maxDocs: 2 })).storageFor(A);
    await small.create(id(1), docUnits(id(1), 1));
    await small.create(id(2), docUnits(id(2), 1));
    await small.remove(id(1));
    const [deleted] = await small.listHistory(id(1));
    await small.create(id(3), docUnits(id(3), 1));
    await refused(small.restore(id(1), deleted!.versionId), "DOC_COUNT");
  });

  it("caps are per account: B is unaffected by A being full, and both are checked independently", async () => {
    const root = path.join(tmp, "h");
    const m = hosted(root, limitsOf({ maxDocs: 2 }));
    const a = m.storageFor(A);
    const b = m.storageFor(B);
    await a.create(id(1), docUnits(id(1), 3));
    await a.create(id(2), docUnits(id(2), 3));
    await refused(a.create(id(3), docUnits(id(3), 1)), "DOC_COUNT");
    await b.create(id(1), docUnits(id(1), 3));
    await b.create(id(2), docUnits(id(2), 3));
    await refused(b.create(id(3), docUnits(id(3), 1)), "DOC_COUNT");
    await a.remove(id(1));
    await refused(b.create(id(3), docUnits(id(3), 1)), "DOC_COUNT"); // A's delete frees nothing for B
    await a.create(id(3), docUnits(id(3), 1));
  });

  it("an unverified account gets the smaller count, and the same account gets the full cap once verified", async () => {
    const root = path.join(tmp, "h");
    const m = hosted(root, limitsOf({ maxDocs: 6, unverifiedMaxDocs: 2 }));
    const unverified = m.storageFor(A, { verified: false });
    await unverified.create(id(1), docUnits(id(1), 1));
    await unverified.create(id(2), docUnits(id(2), 1));
    const before = treeHash(wsDir(root, A));
    await refused(unverified.create(id(3), docUnits(id(3), 1)), "UNVERIFIED_LIMIT");
    expect(treeHash(wsDir(root, A))).toBe(before);
    await unverified.overwrite(id(1), docUnits(id(1), 2)); // editing and deleting stay allowed
    await unverified.remove(id(2));
    await unverified.create(id(3), docUnits(id(3), 1));

    const verified = m.storageFor(A, { verified: true });
    await verified.create(id(4), docUnits(id(4), 1)); // the same files, now the full allowance
    await verified.create(id(5), docUnits(id(5), 1));
    expect(readdirSync(path.join(wsDir(root, A), "documents"))).toHaveLength(4);
    await refused(unverified.create(id(6), docUnits(id(6), 1)), "UNVERIFIED_LIMIT"); // 4 >= 2
    expect(m.storageFor(A)).toBe(verified);
    expect(m.storageFor(A, { verified: false })).toBe(unverified);
  });

  it("concurrent creates racing at the count cap never exceed it", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf({ maxDocs: 5, maxWorkspaceBytes: 50 * UNIT })).storageFor(A);
    const results = await Promise.allSettled(Array.from({ length: 30 }, (_, n) => store.create(id(n + 1), docUnits(id(n + 1), 1))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    for (const r of results) if (r.status === "rejected") expect((r.reason as StorageError).limit).toBe("DOC_COUNT");
    expect(readdirSync(path.join(wsDir(root, A), "documents"))).toHaveLength(5);
  });

  it("concurrent creates and growing overwrites racing at the total cap never exceed it", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root, limitsOf({ maxDocBytes: 2 * UNIT, maxWorkspaceBytes: 6 * UNIT })).storageFor(A);
    await store.create(id(100), docUnits(id(100), 1));
    const jobs: Promise<unknown>[] = [];
    for (let n = 1; n <= 12; n++) jobs.push(store.create(id(n), docUnits(id(n), 2)));
    jobs.push(store.overwrite(id(100), docUnits(id(100), 2)));
    await Promise.allSettled(jobs);
    const dir = path.join(wsDir(root, A), "documents");
    const total = readdirSync(dir).reduce((sum, f) => sum + statSync(path.join(dir, f)).size, 0);
    expect(total).toBeLessThanOrEqual(6 * UNIT);
    expect(total).toBeGreaterThan(4 * UNIT); // the room really was used
  });

  it("the total is cached per owner: computed once by stat-ing the folder, then updated on write and delete", async () => {
    const root = path.join(tmp, "h");
    const docsDir = path.join(wsDir(root, A), "documents");
    mkdirSync(docsDir, { recursive: true });
    for (let n = 1; n <= 3; n++) writeFileSync(path.join(docsDir, `${id(n)}.json`), JSON.stringify(docUnits(id(n), 1), null, 2));

    let readdirs = 0;
    let stats = 0;
    const spy = {
      readdir: ((p: string, ...rest: unknown[]) => {
        if (path.resolve(String(p)) === path.resolve(docsDir)) readdirs++;
        return (nodeFs.readdir as (...a: unknown[]) => unknown)(p, ...rest);
      }) as typeof nodeFs.readdir,
      stat: ((p: string) => {
        stats++;
        return nodeFs.stat(p);
      }) as typeof nodeFs.stat,
    };
    const limits = limitsOf({ maxDocs: 4, maxWorkspaceBytes: 6 * UNIT });
    const store = hosted(root, limits, { fs: spy }).storageFor(A);
    await store.create(id(4), docUnits(id(4), 1)); // count 3 existing (found by stat) + 1 = 4: allowed
    await refused(store.create(id(5), docUnits(id(5), 1)), "DOC_COUNT"); // the 3 files on disk were counted
    expect(readdirs).toBe(1);
    const statsAfterLoad = stats;
    await store.overwrite(id(1), docUnits(id(1), 2)); // 2+1+1+1 = 5
    await refused(store.overwrite(id(2), docUnits(id(2), 3)), "WORKSPACE_SIZE"); // 5 + 2 = 7
    await store.remove(id(4));
    await store.create(id(6), docUnits(id(6), 1));
    await store.overwrite(id(2), docUnits(id(2), 2)); // 2+2+1+1 = 6, the bytes freed by delete were used
    expect(readdirs).toBe(1); // never rescanned
    expect(stats - statsAfterLoad).toBeLessThanOrEqual(3); // only the create existence checks, no folder scan

    // A new process (a new manager) recomputes lazily, once, from the files.
    readdirs = 0;
    const again = hosted(root, limits, { fs: spy }).storageFor(A);
    await refused(again.overwrite(id(3), docUnits(id(3), 3)), "WORKSPACE_SIZE");
    await again.overwrite(id(3), docUnits(id(3), 1));
    expect(readdirs).toBe(1);
  });

  it("hosted default limits apply when none are given: 1 MiB per document", async () => {
    const root = path.join(tmp, "h");
    const store = hosted(root).storageFor(A);
    await refused(store.create(id(1), makeDoc(id(1), 1024 * 1024 + 1)), "DOC_SIZE");
    await store.create(id(2), makeDoc(id(2), 100 * 1024));
  });

  it("local and sandbox mode have no caps", async () => {
    const m = createStorageManager({ mode: "local", documentsDir: path.join(tmp, "d"), historyDir: path.join(tmp, "hi") });
    const store = m.storageFor("local", { verified: false });
    for (let n = 1; n <= 205; n++) await store.create(id(n), makeDoc(id(n), 1));
    await store.overwrite(id(1), makeDoc(id(1), 2 * 1024 * 1024)); // above the hosted per-document default
    expect(readdirSync(path.join(tmp, "d"))).toHaveLength(205);
    expect(store.withQuota).toBeTypeOf("function");
  });
});

/* ------------------------------------------------------------------ HTTP: real accounts */

const BASE = "https://omni.example.test";
const PASSWORD = "correct horse battery";
const GENEROUS = {
  fallback: { window: 60, max: 10000 },
  signIn: { window: 60, max: 10000 },
  signUp: { window: 60, max: 10000 },
  resendVerification: { window: 60, max: 10000 },
  requestPasswordReset: { window: 60, max: 10000 },
};

type Json = Record<string, unknown> & { document?: OmniDocument; documents?: OmniDocument[] };
type Reply = { status: number; text: string; json: Json | null; headers: http.IncomingHttpHeaders; setCookie: string[] };

async function startHosted(limits: WorkspaceLimits) {
  const root = path.join(tmp, "http-root");
  const outbox = path.join(root, "outbox");
  const config: HostedConfig = {
    mode: "hosted",
    dataRoot: root,
    authSecret: "t13-4-test-secret-t13-4-test-secret-0123456789",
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
    storage: createStorageManager({ mode: "hosted", hostedRoot: root, isAccountId, limits }),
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
    new Promise<Reply>((resolve, reject) => {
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
          let json: Json | null = null;
          try {
            if (text !== "") json = JSON.parse(text) as Json;
          } catch {
            /* not JSON */
          }
          resolve({
            status: res.statusCode ?? 0,
            text,
            json,
            headers: res.headers,
            setCookie: (res.headers["set-cookie"] as string[] | undefined) ?? [],
          });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  async function verifyLatestMail(): Promise<void> {
    let mail: OutboxRecord | undefined;
    for (const start = Date.now(); Date.now() - start < 4000; await new Promise((r) => setTimeout(r, 25))) {
      mail = (await readOutbox(outbox)).pop();
      if (mail) break;
    }
    const link = /https?:\/\/[^\s]+/.exec(mail?.text ?? "")?.[0] ?? "";
    const token = new URL(link).searchParams.get("token") ?? "";
    expect((await call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null })).status).toBe(200);
  }
  async function signIn(email: string): Promise<string> {
    const inn = await call("POST", "/api/auth/sign-in/email", { body: { email, password: PASSWORD } });
    expect(inn.status).toBe(200);
    const cookie = inn.setCookie.find((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c))?.split(";")[0] ?? "";
    expect(cookie).not.toBe("");
    return cookie;
  }
  async function signUp(email: string, verify: boolean): Promise<{ cookie: string; accountId: string }> {
    expect((await call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD } })).status).toBe(200);
    if (verify) await verifyLatestMail();
    const cookie = await signIn(email);
    const accountId = store.findByEmailNormalized(email)?.id as string;
    expect(isAccountId(accountId)).toBe(true);
    return { cookie, accountId };
  }
  return { root, call, signUp, signIn, verifyLatestMail };
}

const LIMIT_BODY_KEYS = ["code", "error", "limit", "message", "success"];

describe("hosted HTTP: refusals", () => {
  it("count, size and total refusals answer 409 / 413 / 409 with the fixed generic body and no numbers anywhere", async () => {
    const limits = limitsOf({ maxDocs: 10, maxDocBytes: 24681, maxWorkspaceBytes: 98765, unverifiedMaxDocs: 10 });
    const env = await startHosted(limits);
    const a = await env.signUp("alice@example.test", true);

    // size: 413
    const first = await env.call("POST", "/api/documents", { cookie: a.cookie, body: { title: "one" } });
    expect(first.status).toBe(201);
    const doc = first.json?.document as OmniDocument;
    const big = { ...doc, blocks: [{ id: "b0", type: "paragraph", content: "y".repeat(30000) }] };
    const bigBefore = readFileSync(path.join(wsDir(env.root, a.accountId), "documents", `${doc.id}.json`));
    const tooBig = await env.call("PUT", `/api/documents/${doc.id}`, { cookie: a.cookie, body: big });
    expect(tooBig.status).toBe(413);
    expect(tooBig.json).toEqual({
      success: false,
      error: "Workspace limit reached",
      code: "WORKSPACE_LIMIT",
      limit: "DOC_SIZE",
      message: "Workspace limit reached",
    });
    expect(readFileSync(path.join(wsDir(env.root, a.accountId), "documents", `${doc.id}.json`)).equals(bigBefore)).toBe(true);
    expect(existsSync(path.join(wsDir(env.root, a.accountId), "history"))).toBe(false); // no snapshot for a refused write

    // total: four documents of about 22 KB fit under the total cap, the fifth does not
    const grow = (d: OmniDocument, ch: string): OmniDocument => ({
      ...d,
      blocks: [{ id: "b0", type: "paragraph", content: ch.repeat(22000) }],
    });
    const ids = [doc.id];
    for (let n = 1; n < 5; n++) {
      const made = await env.call("POST", "/api/documents", { cookie: a.cookie, body: { title: `n${n}` } });
      expect(made.status).toBe(201);
      ids.push((made.json?.document as OmniDocument).id);
    }
    const docsOnDisk = () => path.join(wsDir(env.root, a.accountId), "documents");
    for (const [n, docId] of ids.slice(0, 4).entries()) {
      const current = JSON.parse(readFileSync(path.join(docsOnDisk(), `${docId}.json`), "utf8")) as OmniDocument;
      expect((await env.call("PUT", `/api/documents/${docId}`, { cookie: a.cookie, body: grow(current, "zqwx"[n] as string) })).status).toBe(200);
    }
    const last = JSON.parse(readFileSync(path.join(docsOnDisk(), `${ids[4]}.json`), "utf8")) as OmniDocument;
    const lastBefore = readFileSync(path.join(docsOnDisk(), `${ids[4]}.json`));
    const sizeRefusal = await env.call("PUT", `/api/documents/${ids[4]}`, { cookie: a.cookie, body: grow(last, "k") });
    expect(sizeRefusal.status).toBe(409);
    expect(sizeRefusal.json).toMatchObject({ code: "WORKSPACE_LIMIT", limit: "WORKSPACE_SIZE" });
    expect(readFileSync(path.join(docsOnDisk(), `${ids[4]}.json`)).equals(lastBefore)).toBe(true);

    for (const r of [tooBig, sizeRefusal]) {
      expect(Object.keys(r.json ?? {}).sort()).toEqual(LIMIT_BODY_KEYS);
      expect(`${r.text} ${JSON.stringify(r.headers)}`).not.toMatch(/24681|98765|30000|22000/);
    }
    // nothing in the logs mentions a cap, a code or a limit number
    const logs = logLines.join("\n");
    expect(logs).not.toMatch(/24681|98765|WORKSPACE_LIMIT|DOC_COUNT|DOC_SIZE|WORKSPACE_SIZE|UNVERIFIED_LIMIT|Workspace limit/i);
  });

  it("count cap over HTTP, then delete frees room; account B is unaffected by A being full", async () => {
    const env = await startHosted(limitsOf({ maxDocs: 2, unverifiedMaxDocs: 2, maxWorkspaceBytes: 40 * UNIT }));
    const a = await env.signUp("carol@example.test", true);
    const b = await env.signUp("dave@example.test", true);
    const ids: string[] = [];
    for (let n = 0; n < 2; n++) {
      const r = await env.call("POST", "/api/documents", { cookie: a.cookie, body: { title: `a${n}` } });
      expect(r.status).toBe(201);
      ids.push((r.json?.document as OmniDocument).id);
    }
    const third = await env.call("POST", "/api/documents", { cookie: a.cookie, body: { title: "a3" } });
    expect(third.status).toBe(409);
    expect(third.json).toEqual({
      success: false,
      error: "Workspace limit reached",
      code: "WORKSPACE_LIMIT",
      limit: "DOC_COUNT",
      message: "Workspace limit reached",
    });
    expect((await env.call("POST", "/api/documents", { cookie: b.cookie, body: { title: "b1" } })).status).toBe(201);
    expect((await env.call("DELETE", `/api/documents/${ids[0]}`, { cookie: a.cookie })).status).toBe(200);
    expect((await env.call("POST", "/api/documents", { cookie: a.cookie, body: { title: "a3" } })).status).toBe(201);
  });

  it("an unverified account gets the small allowance (UNVERIFIED_LIMIT), then the full cap after verifying", async () => {
    const env = await startHosted(limitsOf({ maxDocs: 6, unverifiedMaxDocs: 2, maxWorkspaceBytes: 40 * UNIT }));
    const u = await env.signUp("erin@example.test", false);
    for (let n = 0; n < 2; n++) {
      expect((await env.call("POST", "/api/documents", { cookie: u.cookie, body: { title: `u${n}` } })).status).toBe(201);
    }
    const blocked = await env.call("POST", "/api/documents", { cookie: u.cookie, body: { title: "u3" } });
    expect(blocked.status).toBe(409);
    expect(blocked.json).toMatchObject({ code: "WORKSPACE_LIMIT", limit: "UNVERIFIED_LIMIT" });
    expect((await env.call("GET", "/api/documents", { cookie: u.cookie })).json?.documents).toHaveLength(2); // reading stays open

    await env.verifyLatestMail();
    const cookie = await env.signIn("erin@example.test");
    for (let n = 0; n < 4; n++) {
      expect((await env.call("POST", "/api/documents", { cookie, body: { title: `v${n}` } })).status).toBe(201);
    }
    const full = await env.call("POST", "/api/documents", { cookie, body: { title: "v5" } });
    expect(full.status).toBe(409);
    expect(full.json).toMatchObject({ limit: "DOC_COUNT" });
  });
});
