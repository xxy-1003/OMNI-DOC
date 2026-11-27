-- 0002_login_throttle: failed-login throttle for addresses that have NO account (T13.21, NR15.27).
--
-- Known accounts keep their counter and lock in "user"."failedLoginCount" and "user"."lockedUntil".
-- An unknown address must escalate and lock exactly like a known one, otherwise the difference
-- would tell an attacker which addresses are registered. This table holds that state.
--
-- The key is an HMAC-SHA256 of the normalized email with the auth secret (hex). The email itself
-- is never stored. Rows older than the retention period are deleted by the application.

CREATE TABLE "login_throttle" (
  "keyHash" text NOT NULL PRIMARY KEY CHECK (length("keyHash") = 64),
  "failedCount" integer NOT NULL DEFAULT 0,
  "lockedUntil" text,
  "updatedAt" text NOT NULL
);
CREATE INDEX "login_throttle_updated_idx" ON "login_throttle" ("updatedAt");
