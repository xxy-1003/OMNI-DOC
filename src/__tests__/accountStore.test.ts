/**
 * T13.17: account store (SQLite, versioned migrations, repository).
 * Temporary directories under os.tmpdir() only. Nothing here touches server/data.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  AccountStoreError,
  SECURITY_EVENT_KINDS,
  assertAccountStoreReady,
  generateAccountId,
  isAccountId,
  loadMigrations,
  migrate,
  normalizeEmail,
  openAccountStore,
  type AccountStore,
} from "../../server/src/auth/accountStore";
import { PROTECTED_DATA_DIR } from "./setup/protectedPaths";

// better-sqlite3 is a dependency of server/ only, so resolve it from there.
const Database = createRequire(path.join(__dirname, "..", "..", "server", "package.json"))(
  "better-sqlite3"
) as new (file: string) => AccountStore["db"];

let tmp: string;
const open: AccountStore[] = [];
let counter = 0;

const newRoot = (): string => path.join(tmp, `root-${++counter}`);
function openStore(root = newRoot(), options: Parameters<typeof openAccountStore>[1] = {}): AccountStore {
  const store = openAccountStore({ dataRoot: root }, options);
  open.push(store);
  return store;
}

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "omni-account-store-"));
});
afterEach(() => {
  while (open.length) {
    try {
      open.pop()!.close();
    } catch {
      /* already closed */
    }
  }
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const iso = (d: Date) => d.toISOString();
let seedN = 0;
function addUser(store: AccountStore, email: string, opts: { verified?: boolean; createdAt?: Date; id?: string } = {}): string {
  const id = opts.id ?? generateAccountId();
  const at = iso(opts.createdAt ?? new Date());
  store.db
    .prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, `n${++seedN}`, email, opts.verified ? 1 : 0, at, at);
  return id;
}

describe("normalizeEmail", () => {
  it("trims, applies NFKC and lowercases; idempotent", () => {
    expect(normalizeEmail("  Alice@X.com ")).toBe("alice@x.com");
    expect(normalizeEmail("ＡＬＩＣＥ@x.com")).toBe("alice@x.com"); // full-width letters
    expect(normalizeEmail(normalizeEmail("  Bob@Y.COM\t"))).toBe("bob@y.com");
  });
});

describe("account ids", () => {
  it("are random UUIDv4 values with no email in them", () => {
    const ids = new Set(Array.from({ length: 200 }, () => generateAccountId()));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(isAccountId(id)).toBe(true);
      expect(id).not.toMatch(/@/);
    }
    expect(isAccountId("alice@x.com")).toBe(false);
    expect(isAccountId("../etc/passwd")).toBe(false);
  });
});

describe("open and pragmas", () => {
  it("creates <root>/auth/auth.sqlite with WAL, foreign keys and busy_timeout", () => {
    const root = newRoot();
    const store = openStore(root);
    expect(store.dbFile).toBe(path.join(root, "auth", "auth.sqlite"));
    expect(existsSync(store.dbFile)).toBe(true);
    expect(store.db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(store.db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(store.db.pragma("busy_timeout", { simple: true })).toBe(5000);
  });

  it("creates the library tables and our extra columns", () => {
    const store = openStore();
    const cols = (t: string) =>
      (store.db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("user")).toEqual(
      expect.arrayContaining(["id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt", "lastLoginAt", "failedLoginCount", "lockedUntil"])
    );
    expect(cols("session")).toEqual(
      expect.arrayContaining(["id", "expiresAt", "token", "ipAddress", "userAgent", "userId", "absoluteExpiresAt"])
    );
    expect(cols("account")).toEqual(expect.arrayContaining(["accountId", "providerId", "userId", "password"]));
    expect(cols("verification")).toEqual(expect.arrayContaining(["identifier", "value", "expiresAt"]));
    expect(cols("rateLimit")).toEqual(["id", "key", "count", "lastRequest"]);
    expect(cols("security_events")).toEqual(["id", "accountId", "kind", "createdAt", "ipHash"]);
    expect(cols("deletion_counters")).toEqual(["day", "reason", "count"]);
  });

  it("refuses a hosted root inside server/data and creates nothing", () => {
    const inside = path.join(PROTECTED_DATA_DIR, "omni-test-never-created");
    let error: unknown;
    try {
      openAccountStore({ dataRoot: inside });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AccountStoreError);
    expect((error as AccountStoreError).code).toBe("protected-path");
    expect((error as Error).message).not.toContain(PROTECTED_DATA_DIR);
    // The test fs guard would throw on any file-system call into server/data, so reaching here
    // proves the refusal happened before anything was created.
  });

  it("also refuses the protected directory itself and a custom protected dir", () => {
    const fake = path.join(tmp, "fake-protected");
    mkdirSync(fake);
    expect(() => openAccountStore({ dataRoot: path.join(fake, "deep") }, { protectedDirs: [fake] })).toThrow(AccountStoreError);
    expect(existsSync(path.join(fake, "deep"))).toBe(false);
    expect(() => openAccountStore({ dataRoot: PROTECTED_DATA_DIR })).toThrow(AccountStoreError);
  });

  it("two connections to the same file work concurrently", () => {
    const root = newRoot();
    const a = openStore(root);
    const b = openStore(root);
    const idA = addUser(a, "a@x.test");
    const idB = addUser(b, "b@x.test");
    expect(a.findByEmailNormalized("b@x.test")?.id).toBe(idB);
    expect(b.findByEmailNormalized("a@x.test")?.id).toBe(idA);
    expect(a.db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual({ n: 3 });
  });
});

describe("migrations", () => {
  const writeMigrations = (dir: string, files: Record<string, string>): string => {
    mkdirSync(dir, { recursive: true });
    for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql);
    return dir;
  };

  it("applies pending migrations in order and is idempotent", () => {
    const dir = writeMigrations(path.join(tmp, "m-order"), {
      "0001_a.sql": "CREATE TABLE t1 (id INTEGER);",
      "0002_b.sql": "CREATE TABLE t2 (id INTEGER REFERENCES t1(id));",
      "0003_c.sql": "ALTER TABLE t2 ADD COLUMN x TEXT;",
    });
    const db = new Database(":memory:");
    const migrations = loadMigrations(dir);
    expect(migrate(db, migrations)).toEqual([1, 2, 3]);
    expect(migrate(db, migrations)).toEqual([]);
    const rows = db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all();
    expect(rows).toEqual([
      { version: 1, name: "a" },
      { version: 2, name: "b" },
      { version: 3, name: "c" },
    ]);
    db.close();
  });

  it("a failing migration rolls back and records nothing", () => {
    const dir = writeMigrations(path.join(tmp, "m-fail"), {
      "0001_a.sql": "CREATE TABLE t1 (id INTEGER);",
      "0002_bad.sql": "CREATE TABLE t2 (id INTEGER); INSERT INTO nope VALUES (1);",
    });
    const db = new Database(":memory:");
    expect(() => migrate(db, loadMigrations(dir))).toThrow();
    expect(db.prepare("SELECT version FROM schema_migrations").all()).toEqual([{ version: 1 }]);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 't2'").get()).toBeUndefined();
    db.close();
  });

  it("re-opening an existing store applies nothing and keeps data", () => {
    const root = newRoot();
    const first = openStore(root);
    const id = addUser(first, "keep@x.test");
    first.close();
    const second = openStore(root);
    expect(second.findByEmailNormalized("KEEP@x.test")?.id).toBe(id);
    expect(second.db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual({ n: 3 });
  });

  it("refuses a database whose schema is newer than the code", () => {
    const root = newRoot();
    const first = openStore(root);
    first.db.prepare("INSERT INTO schema_migrations (version, name, checksum, appliedAt) VALUES (99, 'future', 'x', 'now')").run();
    first.close();
    let error: unknown;
    try {
      openAccountStore({ dataRoot: root });
    } catch (e) {
      error = e;
    }
    expect((error as AccountStoreError).code).toBe("schema-newer");
  });

  it("refuses when an applied migration's checksum differs", () => {
    const root = newRoot();
    const first = openStore(root);
    first.db.prepare("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 1").run();
    first.close();
    let error: unknown;
    try {
      openAccountStore({ dataRoot: root });
    } catch (e) {
      error = e;
    }
    expect((error as AccountStoreError).code).toBe("checksum-mismatch");
  });

  it("ignores line-ending differences in the checksum", () => {
    const lf = loadMigrations(writeMigrations(path.join(tmp, "m-lf"), { "0001_a.sql": "CREATE TABLE t1 (id INTEGER);\n" }));
    const crlf = loadMigrations(writeMigrations(path.join(tmp, "m-crlf"), { "0001_a.sql": "CREATE TABLE t1 (id INTEGER);\r\n" }));
    expect(crlf[0].checksum).toBe(lf[0].checksum);
  });

  it("rejects gaps and bad file names", () => {
    expect(() => loadMigrations(writeMigrations(path.join(tmp, "m-gap"), { "0002_b.sql": "SELECT 1;" }))).toThrow(AccountStoreError);
    expect(() => loadMigrations(writeMigrations(path.join(tmp, "m-name"), { "x.sql": "SELECT 1;" }))).toThrow(AccountStoreError);
  });

  it("assertAccountStoreReady passes after open and fails on a bare or behind database", () => {
    const store = openStore();
    expect(() => assertAccountStoreReady(store.db)).not.toThrow();
    const bare = new Database(":memory:");
    expect(() => assertAccountStoreReady(bare)).toThrow(/not been migrated/);
    migrate(bare, loadMigrations(writeMigrations(path.join(tmp, "m-behind"), { "0001_a.sql": "CREATE TABLE t1 (id INTEGER);" })));
    expect(() => assertAccountStoreReady(bare)).toThrow(AccountStoreError); // 0001_init not applied: name differs
    bare.close();
  });

  it("ships numbered migration files that match the loader", () => {
    const files = readdirSync(path.join(__dirname, "..", "..", "server", "src", "auth", "migrations"));
    expect(files).toContain("0001_init.sql");
    expect(loadMigrations().length).toBe(files.filter((f) => f.endsWith(".sql")).length);
  });
});

describe("unique normalized email", () => {
  it("Alice@X.com and alice@x.com collide; so do padded values", () => {
    const store = openStore();
    addUser(store, "alice@x.com");
    expect(() => addUser(store, "Alice@X.com")).toThrow(/UNIQUE/);
    expect(() => addUser(store, " alice@x.com ")).toThrow(/UNIQUE/);
    expect(() => addUser(store, "alice@x.com")).toThrow(/UNIQUE/);
  });

  it("findByEmailNormalized normalizes its input", () => {
    const store = openStore();
    const id = addUser(store, "alice@x.com", { verified: true });
    const found = store.findByEmailNormalized("  Alice@X.COM ");
    expect(found?.id).toBe(id);
    expect(found?.emailVerified).toBe(true);
    expect(store.findByEmailNormalized("nobody@x.com")).toBeUndefined();
  });
});

describe("security events and counters", () => {
  it("stores kind, account id, time and a keyed IP hash only; no email or secret", () => {
    const store = openStore(newRoot(), { ipHashKey: "k".repeat(32) });
    const id = addUser(store, "who@x.test");
    store.recordSecurityEvent({ accountId: id, kind: "login-failed", ip: "203.0.113.9" });
    store.recordSecurityEvent({ kind: "rate-limited", ip: "2001:db8::1" });
    const [event] = store.listSecurityEvents(id);
    expect(Object.keys(event).sort()).toEqual(["accountId", "createdAt", "id", "ipHash", "kind"]);
    expect(event.ipHash).toMatch(/^[0-9a-f]{32}$/);
    const dump = JSON.stringify(store.db.prepare("SELECT * FROM security_events").all());
    expect(dump).not.toContain("who@x.test");
    expect(dump).not.toContain("203.0.113.9");
    expect(dump).not.toContain("2001:db8");
    const cols = (store.db.prepare(`PRAGMA table_info(security_events)`).all() as { name: string }[]).map((c) => c.name);
    expect(cols.join(",")).not.toMatch(/email|password|token|secret/i);
  });

  it("the same IP hashes the same within a store and differently across keys", () => {
    const a = openStore(newRoot(), { ipHashKey: "a".repeat(32) });
    const b = openStore(newRoot(), { ipHashKey: "b".repeat(32) });
    a.recordSecurityEvent({ kind: "logout", ip: "198.51.100.1" });
    a.recordSecurityEvent({ kind: "logout", ip: "198.51.100.1" });
    b.recordSecurityEvent({ kind: "logout", ip: "198.51.100.1" });
    const rows = a.db.prepare("SELECT ipHash FROM security_events").all() as { ipHash: string }[];
    expect(rows[0].ipHash).toBe(rows[1].ipHash);
    expect((b.db.prepare("SELECT ipHash FROM security_events").get() as { ipHash: string }).ipHash).not.toBe(rows[0].ipHash);
  });

  it("rejects an unknown kind and an unknown account id", () => {
    const store = openStore();
    expect(() => store.recordSecurityEvent({ kind: "oops" as never })).toThrow(TypeError);
    expect(() => store.recordSecurityEvent({ accountId: generateAccountId(), kind: "logout" })).toThrow(/FOREIGN KEY/);
    expect(SECURITY_EVENT_KINDS.length).toBeGreaterThan(5);
  });

  it("counts failed logins, locks, and resets on success", () => {
    const store = openStore();
    const id = addUser(store, "c@x.test");
    expect(store.incrementFailedLogin(id)).toBe(1);
    expect(store.incrementFailedLogin(id)).toBe(2);
    expect(store.incrementFailedLogin(generateAccountId())).toBeUndefined();
    store.setLockedUntil(id, "2030-01-01T00:00:00.000Z");
    expect(store.findByEmailNormalized("c@x.test")).toMatchObject({ failedLoginCount: 2, lockedUntil: "2030-01-01T00:00:00.000Z" });
    store.recordLoginSuccess(id);
    const after = store.findByEmailNormalized("c@x.test")!;
    expect(after.failedLoginCount).toBe(0);
    expect(after.lockedUntil).toBeNull();
    expect(after.lastLoginAt).not.toBeNull();
  });

  it("SQL-looking input is only ever data", () => {
    const store = openStore();
    addUser(store, "keep@x.test");
    expect(store.findByEmailNormalized("x' OR '1'='1")).toBeUndefined();
    expect(store.findByEmailNormalized("'; DROP TABLE \"user\"; --")).toBeUndefined();
    expect(store.findByEmailNormalized("keep@x.test")).toBeDefined();
  });
});

describe("purgeUnverified", () => {
  const NOW = new Date("2026-06-15T12:00:00.000Z");
  const day = 24 * 60 * 60 * 1000;

  it("dry run counts without deleting; real run deletes only stale unverified accounts", () => {
    const store = openStore(newRoot(), { now: () => NOW });
    const old1 = addUser(store, "o1@x.test", { createdAt: new Date(NOW.getTime() - 8 * day) });
    const old2 = addUser(store, "o2@x.test", { createdAt: new Date(NOW.getTime() - 30 * day) });
    addUser(store, "fresh@x.test", { createdAt: new Date(NOW.getTime() - 6 * day) });
    addUser(store, "verified@x.test", { verified: true, createdAt: new Date(NOW.getTime() - 100 * day) });

    const dry = store.purgeUnverified({ ttlDays: 7, dryRun: true });
    expect(dry).toEqual({ dryRun: true, count: 2, accountIds: [old2, old1] });
    expect(store.db.prepare(`SELECT COUNT(*) AS n FROM "user"`).get()).toEqual({ n: 4 });

    const real = store.purgeUnverified({ ttlDays: 7 });
    expect(real.count).toBe(2);
    expect(real.dryRun).toBe(false);
    expect(store.db.prepare(`SELECT COUNT(*) AS n FROM "user"`).get()).toEqual({ n: 2 });
    expect(store.findByEmailNormalized("fresh@x.test")).toBeDefined();
    expect(store.findByEmailNormalized("verified@x.test")).toBeDefined();
    expect(store.deletionCounters()).toEqual([{ day: "2026-06-15", reason: "unverified-purge", count: 2 }]);
    expect(store.purgeUnverified({ ttlDays: 7 }).count).toBe(0);
  });

  it("validates ttlDays", () => {
    const store = openStore();
    expect(() => store.purgeUnverified({ ttlDays: 0 })).toThrow(RangeError);
    expect(() => store.purgeUnverified({ ttlDays: Number.NaN })).toThrow(RangeError);
  });
});

describe("deleteAccount cascade", () => {
  it("removes sessions, credentials and events of that account only and adds an anonymous counter", () => {
    const store = openStore(newRoot(), { now: () => new Date("2026-07-01T00:00:00.000Z") });
    const a = addUser(store, "a@x.test", { verified: true });
    const b = addUser(store, "b@x.test", { verified: true });
    const t = iso(new Date());
    for (const [user, tag] of [[a, "a"], [b, "b"]] as const) {
      store.db
        .prepare(`INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId, absoluteExpiresAt) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(`s-${tag}`, t, `tok-${tag}`, t, t, user, t);
      store.db
        .prepare(`INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, 'hash', ?, ?)`)
        .run(`ac-${tag}`, user, user, t, t);
      store.recordSecurityEvent({ accountId: user, kind: "login-succeeded" });
    }
    expect(store.deleteAccount(a, "user")).toBe(true);
    expect(store.deleteAccount(a, "user")).toBe(false);
    const count = (table: string, col: string, id: string) =>
      (store.db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${col}" = ?`).get(id) as { n: number }).n;
    expect(count("session", "userId", a)).toBe(0);
    expect(count("account", "userId", a)).toBe(0);
    expect(count("security_events", "accountId", a)).toBe(0);
    expect(count("session", "userId", b)).toBe(1);
    expect(count("account", "userId", b)).toBe(1);
    expect(count("security_events", "accountId", b)).toBe(1);
    expect(store.deletionCounters()).toEqual([{ day: "2026-07-01", reason: "user", count: 1 }]);
    expect(JSON.stringify(store.deletionCounters())).not.toContain(a);
  });
});
