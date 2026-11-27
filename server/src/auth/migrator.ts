/**
 * Versioned SQL migrations for the account store (design 16.3.3, T13.17).
 *
 * Files: migrations/NNNN_name.sql, applied in numeric order, each inside one IMMEDIATE
 * transaction together with its schema_migrations row. A file that was applied is never
 * edited: its SHA-256 (line endings normalized) is stored and compared at every start.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";

export type AccountStoreErrorCode =
  | "protected-path"
  | "schema-newer"
  | "checksum-mismatch"
  | "unknown-migration"
  | "not-migrated"
  | "bad-migrations";

export class AccountStoreError extends Error {
  readonly code: AccountStoreErrorCode;
  constructor(code: AccountStoreErrorCode, message: string) {
    super(message);
    this.name = "AccountStoreError";
    this.code = code;
  }
}

export type Migration = { version: number; name: string; sql: string; checksum: string };

export const MIGRATIONS_DIR = path.join(__dirname, "migrations");

/** Tables the code relies on. assertAccountStoreReady checks they exist. */
export const REQUIRED_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "rateLimit",
  "security_events",
  "deletion_counters",
  "login_throttle",
  "ip_counters",
] as const;

export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const migrations = files.map((file): Migration => {
    const match = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(file);
    if (!match) throw new AccountStoreError("bad-migrations", `Bad migration file name: ${file}`);
    const sql = readFileSync(path.join(dir, file), "utf8");
    return { version: Number(match[1]), name: match[2], sql, checksum: checksumOf(sql) };
  });
  migrations.sort((a, b) => a.version - b.version);
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new AccountStoreError("bad-migrations", "Migration versions must be 1, 2, 3 without gaps or duplicates.");
    }
  });
  return migrations;
}

type AppliedRow = { version: number; name: string; checksum: string };

function ensureMigrationsTable(db: Database.Database): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER NOT NULL PRIMARY KEY,
       name TEXT NOT NULL,
       checksum TEXT NOT NULL,
       appliedAt TEXT NOT NULL
     )`
  );
}

function readApplied(db: Database.Database): AppliedRow[] {
  return db.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all() as AppliedRow[];
}

/** Throws when the database is ahead of the code, or an applied migration changed. */
function verifyApplied(applied: readonly AppliedRow[], migrations: readonly Migration[]): void {
  const latest = migrations.length;
  for (const row of applied) {
    if (row.version > latest) {
      throw new AccountStoreError(
        "schema-newer",
        `Account database schema version ${row.version} is newer than this server supports (${latest}). Refusing to start.`
      );
    }
  }
  for (const row of applied) {
    const known = migrations[row.version - 1];
    if (!known || known.name !== row.name) {
      throw new AccountStoreError("unknown-migration", `Applied migration ${row.version} is not known to this server.`);
    }
    if (known.checksum !== row.checksum) {
      throw new AccountStoreError(
        "checksum-mismatch",
        `Migration ${row.version} (${row.name}) differs from the version that was applied. Refusing to start.`
      );
    }
  }
}

/** Applies pending migrations in order. Idempotent. Returns the versions applied by this call. */
export function migrate(db: Database.Database, migrations: readonly Migration[] = loadMigrations()): number[] {
  ensureMigrationsTable(db);
  const done: number[] = [];
  const applyOne = db.transaction((m: Migration) => {
    // Re-read inside the write lock: another process may have applied it meanwhile.
    const applied = readApplied(db);
    verifyApplied(applied, migrations);
    if (applied.some((a) => a.version === m.version)) return false;
    db.exec(m.sql);
    db.prepare("INSERT INTO schema_migrations (version, name, checksum, appliedAt) VALUES (?, ?, ?, ?)").run(
      m.version,
      m.name,
      m.checksum,
      new Date().toISOString()
    );
    return true;
  });
  verifyApplied(readApplied(db), migrations);
  for (const m of migrations) {
    if (applyOne.immediate(m)) done.push(m.version);
  }
  return done;
}

/**
 * Start-up check (design 16.3.3): the schema is exactly at the code's version, every applied
 * migration matches its file, and the required tables exist. Throws AccountStoreError.
 */
export function assertAccountStoreReady(db: Database.Database, migrations: readonly Migration[] = loadMigrations()): void {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  if (!hasTable.get("schema_migrations")) {
    throw new AccountStoreError("not-migrated", "Account database has not been migrated.");
  }
  const applied = readApplied(db);
  verifyApplied(applied, migrations);
  if (applied.length < migrations.length) {
    throw new AccountStoreError("not-migrated", "Account database is behind this server's schema. Run migrations.");
  }
  for (const table of REQUIRED_TABLES) {
    if (!hasTable.get(table)) {
      throw new AccountStoreError("not-migrated", `Account database is missing table ${table}.`);
    }
  }
}
