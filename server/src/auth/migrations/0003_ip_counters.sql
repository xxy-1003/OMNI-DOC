-- 0003_ip_counters: per-address abuse counters that survive a restart (T13.11, NR15.18, NR15.27,
-- design 16.3.6).
--
-- kind "backstop":   the per-address backstop over the throttled auth endpoints (ipBackstop.ts).
-- kind "signup-day": successful sign-ups per address and UTC day (signupCap.ts).
--
-- The key is an HMAC-SHA256 (hex) of the grouped address (IPv6 by /64) under the auth secret and a
-- per-kind label. The address itself is never stored. All times are whole seconds since the epoch
-- (coarse on purpose). Rows are pruned by the application: backstop rows after the strike memory,
-- signup-day rows after two days, and the table is capped in size.

CREATE TABLE "ip_counters" (
  "kind" text NOT NULL CHECK ("kind" IN ('backstop', 'signup-day')),
  "keyHash" text NOT NULL CHECK (length("keyHash") = 64),
  "windowStart" integer NOT NULL,
  "count" integer NOT NULL DEFAULT 0,
  "strikes" integer NOT NULL DEFAULT 0,
  "blockedUntil" integer NOT NULL DEFAULT 0,
  "lastStrike" integer NOT NULL DEFAULT 0,
  "touched" integer NOT NULL,
  PRIMARY KEY ("kind", "keyHash")
) WITHOUT ROWID;
CREATE INDEX "ip_counters_touched_idx" ON "ip_counters" ("kind", "touched");
