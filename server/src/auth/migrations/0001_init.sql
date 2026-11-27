-- 0001_init: account store schema (T13.17, design 16.3.3, NR15.21 to NR15.31).
--
-- The five tables user, session, account, verification and rateLimit use the exact
-- table and column names Better Auth 1.7.28 expects for our configuration (email and
-- password, database sessions, database rate limiting, no plugins). Column types follow the
-- library's own generated SQLite schema ("date" columns hold ISO-8601 UTC text, booleans are
-- 0/1). Columns marked OURS are extra: the library neither reads nor writes them, so they are
-- nullable or have defaults.
--
-- The table "rateLimit" keys are "ip|path" (library). No email address is stored in it.

CREATE TABLE "user" (
  "id" text NOT NULL PRIMARY KEY,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "emailVerified" integer NOT NULL DEFAULT 0,
  "image" text,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL,
  -- OURS
  "lastLoginAt" date,
  "failedLoginCount" integer NOT NULL DEFAULT 0,
  "lockedUntil" date
);

-- Backstop for NR15 email uniqueness. The application normalizes (trim, lowercase, NFKC)
-- before every write and lookup; this index also rejects values that differ only by case or
-- surrounding spaces, whatever code wrote them.
CREATE UNIQUE INDEX "user_email_normalized_uq" ON "user" (lower(trim("email")));

CREATE TABLE "session" (
  "id" text NOT NULL PRIMARY KEY,
  "expiresAt" date NOT NULL,
  "token" text NOT NULL UNIQUE,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  -- OURS: 90-day absolute cap (T13.19 sets it at creation, resolveOwner enforces it)
  "absoluteExpiresAt" date
);
CREATE INDEX "session_userId_idx" ON "session" ("userId");
CREATE INDEX "session_expiresAt_idx" ON "session" ("expiresAt");

CREATE TABLE "account" (
  "id" text NOT NULL PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);
CREATE INDEX "account_userId_idx" ON "account" ("userId");
CREATE UNIQUE INDEX "account_provider_uq" ON "account" ("providerId", "accountId");

CREATE TABLE "verification" (
  "id" text NOT NULL PRIMARY KEY,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expiresAt" date NOT NULL,
  "createdAt" date NOT NULL,
  "updatedAt" date NOT NULL
);
CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");

CREATE TABLE "rateLimit" (
  "id" text NOT NULL PRIMARY KEY,
  "key" text NOT NULL UNIQUE,
  "count" integer NOT NULL,
  "lastRequest" bigint NOT NULL
);

-- Security events (NR15.31). No email, no password, no token, no raw IP: only the account id,
-- an event kind from a fixed list (checked in code), a time and a keyed hash of the IP.
-- Rows go away with the account.
CREATE TABLE "security_events" (
  "id" integer PRIMARY KEY AUTOINCREMENT,
  "accountId" text REFERENCES "user" ("id") ON DELETE CASCADE,
  "kind" text NOT NULL CHECK (length("kind") BETWEEN 1 AND 64),
  "createdAt" text NOT NULL,
  "ipHash" text CHECK ("ipHash" IS NULL OR length("ipHash") <= 64)
);
CREATE INDEX "security_events_account_idx" ON "security_events" ("accountId", "createdAt");
CREATE INDEX "security_events_kind_idx" ON "security_events" ("kind", "createdAt");

-- Anonymized deletion tombstones (T13.23): a count per UTC day and reason. No id, no email.
CREATE TABLE "deletion_counters" (
  "day" text NOT NULL,
  "reason" text NOT NULL,
  "count" integer NOT NULL DEFAULT 0,
  PRIMARY KEY ("day", "reason")
);
