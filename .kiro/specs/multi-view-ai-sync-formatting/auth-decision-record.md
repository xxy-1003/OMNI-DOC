# Auth library decision record (T13.16)

Date of spike: 2026-11-27. Scope: sandbox only, `.sandbox/spike-auth/` (own `package.json` and `node_modules`; no repo dependency or source file changed). Emails went to a file outbox stub, never over the network. Port 3191. Temp SQLite files only.

## Decision

**ADOPT Better Auth**, with the conditions in "Required follow-ups". Two checklist items are PARTIAL (not met out of the box) and need a small amount of our own code or a requirement wording decision. None of them needs a library switch, so the Passport fallback was not implemented.

Pinned versions (exact, no caret) from the spike:

| Package | Version | Licence |
|---|---|---|
| better-auth | 1.7.28 (published 2026-11-24) | MIT |
| better-sqlite3 | 13.2.0 (engines: node >= 22) | MIT |
| @node-rs/argon2 | 2.2.2 | MIT |
| express | 5.3.0 (same major as `server/package.json`, `^5.3.0`) | MIT |
| Node | 24.15.0 used in the spike | |

Better Auth pulls in zod, jose, kysely 0.29.9, better-call, nanostores, @noble/hashes and its own adapter packages (mongo, prisma, drizzle, memory, kysely) plus `@better-auth/telemetry`. `npm i` added 90 packages, `node_modules` is 43 MB, `better-auth` itself is 2.1 MB unpacked. Prebuilt `better-sqlite3` binary was used on Windows, no compiler needed. Node >= 22 is required by better-sqlite3 13.

## Result table

| # | Checklist item | Result | Evidence (run `results-A/B/C.json`) |
|---|---|---|---|
| 1 | Express 5 compatibility, mounting and body parsing order | PASS | `app.all("/api/auth/*splat", toNodeHandler(auth))` mounted before `express.json()`. Sign-up through it returned 200, and `POST /api/echo` through `express.json()` returned 200 with the parsed body. The `*splat` wildcard syntax is required by Express 5. Mounting after `express.json()` was not tested (library docs say the handler needs the raw body). |
| 2 | Cookie flags: httpOnly, SameSite=Lax | PASS | dev: `better-auth.session_token=...; Max-Age=7776000; Path=/; HttpOnly; SameSite=Lax` |
| 2b | Secure in production | PASS | With `advanced.useSecureCookies: true`: `__Secure-better-auth.session_token=...; HttpOnly; Secure; SameSite=Lax`. Secure is driven by that flag or an https `baseURL`, not by `X-Forwarded-Proto`. Without the flag on `http://` it is not Secure. |
| 2c | Cookie signed | PASS | Cookie value is `<token>.<signature>`. A tampered signature and a bare unsigned token both gave 401 on `getSession`; the valid cookie gave 200. |
| 3 | Session id rotation on login | PASS | Two logins gave different tokens. Fixation test: a pre-set attacker cookie was replaced after login and the attacker value never reached the `session` table. |
| 3b | Session id after password reset | PASS | Reset revokes all sessions and creates none (`Set-Cookie` count 0). The next login produced a new token. |
| 4 | Verification token: hashed at rest | PASS (N/A) | Token is a signed JWT (`email`, `userId`, `iat`, `exp`). Nothing is stored: `verification` table had 0 rows after sign-up. |
| 4b | Verification expiry 24 h configurable | PASS | `emailVerification.expiresIn: 86400`; JWT `exp - iat = 86400`. A tampered token returned 401 `INVALID_TOKEN`. A real 24 h wait was not run. |
| 4c | Verification single use | **PARTIAL** | Link is stateless. Re-opening the used link returned 302 to the callback again with no new session. Effect is idempotent (the email is already verified), but the link is not invalidated. See follow-up F1. |
| 5 | Reset token hashed at rest | PASS | `verification.storeIdentifier: "hashed"` stores a SHA-256 base64url of `reset-password:<token>`. The plain token was absent from every column. This option must be set; the default is `plain`. |
| 5b | Reset expiry 1 h | PASS | `resetPasswordTokenExpiresIn: 3600`; DB `expiresAt` was 3600 s ahead. |
| 5c | Reset single use | PASS | Second use of the same token returned 400 `INVALID_TOKEN`. |
| 5d | Reset revokes other sessions | PASS | With `revokeSessionsOnPasswordReset: true`, both prior sessions returned 401 afterwards. Old password login 401, new password login 200. |
| 6 | Uniform responses, sign-up | PASS | New and existing email both returned 200 with the same body shape (`token: null`, synthetic user with a random id). `requireEmailVerification: true` triggers this behaviour. Existing path hashes the password to equalize time (source `sign-up.mjs`). |
| 6b | Uniform responses, reset | PASS | Same 200 and message for known and unknown email. Source simulates a token and DB lookup for unknown email. |
| 6c | Uniform responses, resend | PASS | Same 200 `{status:true}` for unverified, verified and unknown email. |
| 6d | Uniform responses, login | PASS | Same 401 `Invalid email or password` for wrong password and unknown email. |
| 7 | Timing (30 requests each, mean ms) | PASS with caveat | login wrong pw 73.4 vs unknown email 70.7. sign-up new 74.2 vs existing 70.6. reset known 3.5 vs unknown 2.3. resend unverified 510.2, verified 512.0, unknown 511.2. A dummy hash is used for sign-up (existing email) and login. Caveat: the 1 to 3 ms gaps come from the extra DB write. The reset gap would grow if the email send were awaited (the library awaits `sendResetPassword` and `sendVerificationEmail` via `runInBackgroundOrAwait`). See F4. |
| 8 | Built-in rate limiting | PASS with gaps | `rateLimit: {enabled, window, max, storage: "database", customRules}` per path. Stored in table `rateLimit` (`key`, `count`, `lastRequest`). Sign-in limit 5 per 60 s: `401 x5` then `429` with `X-Retry-After: 60`. Reset and resend: 3 then 429. Sign-up: 5 then 429. Gaps: key is `ip|path` only, so there is **no per-account throttle** (8 wrong passwords for one email from 8 different IPs all gave 401; F2). No progressive delay or lock-out. IP comes only from headers (see 8b). |
| 8b | Client IP source | PASS with condition | No socket-address fallback. Without an IP header all requests share the key `no-trusted-ip` (one attacker could lock out sign-in for everyone). With `ipAddress.ipAddressHeaders: ["x-forwarded-for"]` the session row stored `203.0.113.7`. A client-supplied `X-Forwarded-For` created separate buckets, so the proxy must overwrite the header, not append (F3). IPv6 /64 normalization advisory is fixed in 1.7.28. |
| 9 | Password policy hooks | PASS | `minPasswordLength: 10`, `maxPasswordLength: 128`: 9 chars 400 `PASSWORD_TOO_SHORT`, 10 and 128 chars 200, 129 chars 400 `PASSWORD_TOO_LONG`. A `hooks.before` middleware gave the blocklist on sign-up and reset (case-insensitive; 400 `password-too-common`). No composition rules by default. |
| 10 | Custom hasher, OWASP parameters | PASS (with config) | Default is `node:crypto` scrypt, N=16384, r=16, p=1, 64-byte key, salt 16 bytes, stored `salt:hash`. OWASP minimum for scrypt is N=2^17, r=8, p=1 (or equivalent), so the default is below guidance by about 4x in CPU cost. Custom `emailAndPassword.password.{hash, verify}` with `@node-rs/argon2` (algorithm 2 = argon2id, m=19456, t=2, p=1, OWASP minimum) worked: stored `$argon2id$v=19$m=19456,t=2,p=1$...`, login right and wrong password both correct. Default verify compares hex strings with `===` (not constant time). |
| 11 | Session revocation, list, sign out everywhere | PASS | `GET /list-sessions` returned 3 sessions (fields include the raw `token`; do not expose that route to the client unfiltered, F7). `revoke-other-sessions`: others 401, current 200. `revoke-sessions`: all 401. `sign-out`: session row deleted. |
| 11b | Idle timeout and absolute lifetime | **PARTIAL** | `session.expiresIn` (90 days set) with `updateAge` gives a sliding window. There is no absolute cap: source refreshes `expiresAt` on use and has no use of `createdAt` except the `freshAge` check. The 90-day absolute lifetime in NR15.25 needs our own check (F5). |
| 12 | Account deletion API | PASS | `user.deleteUser.enabled: true`. `POST /delete-user` with a wrong password 400, correct password 200. User, account and session rows gone, old cookie 401. It only deletes auth rows; our workspace files must be deleted by a `beforeDelete` / `afterDelete` hook (F6). |
| 13 | Account ids and email normalization | PASS with note | `advanced.database.generateId: () => crypto.randomUUID()` produced UUID ids for user and session. Email is lowercased (`Mixed.Case@Example.TEST` stored as `mixed.case@example.test`) and `user.email` has a unique constraint; a second sign-up with different case was treated as the duplicate. It is **not trimmed**: `"  a@b.test "` is rejected with `VALIDATION_ERROR`. Our layer must trim first. |
| 14 | `OwnerIdentity.resolveOwner(req)` adapter | PASS | `auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` returns `{ session, user }` or null. Mapped to `{ ownerId: user.id, accountId: user.id, verified: user.emailVerified }`. Unauthenticated gave 401, unverified blocked at login (403 `EMAIL_NOT_VERIFIED`), verified gave 200. See snippet below. |
| 15 | Schema and migration approach | PASS with note | Five tables: `user`, `session`, `account`, `verification`, `rateLimit` (SQLite via `better-sqlite3` instance passed as `database`). `getMigrations(options)` then `runMigrations()` creates and alters tables at runtime; there is no version table. The CLI (`@better-auth/cli generate`) can emit SQL. Design 16.3.3 wants versioned SQL files and a startup version check, so we generate the SQL once, commit it as migration 001, and use `getMigrations().toBeCreated/toBeAdded` as a drift check at startup (F8). |
| 16 | Footprint and licence | PASS | MIT. See version table. Telemetry package is a dependency; it is off unless enabled in options (set `telemetry: { enabled: false }` to be explicit; not verified in this spike). |
| 17 | Maintenance and advisories | PASS with watch | 248 stable releases since 2024-04; latest 1.7.28 on 2026-11-24, with releases on 11-14, 11-18, 11-20, 11-24. `npm audit` for the spike: 0 vulnerabilities (`audit.txt`). The advisory page lists many advisories, mostly in plugins we do not use (OAuth, SSO, phone, API key, magic link, organization). Relevant to us: CVE-2026-45364 (rate limiter IPv6 bypass) is fixed in releases from 1.4.17, so 1.7.28 is covered; GHSA-fmh4-wcc4-5jm3 notes that `requireEmailVerification` defaults to false, and we set it true. Pin exactly and re-check advisories at each upgrade. |

## Surprises

1. Verification emails use a stateless JWT, so single use cannot hold without extra code.
2. `verification.storeIdentifier` defaults to plain; reset tokens are stored readable unless it is set to `"hashed"`.
3. The rate limiter has no socket-IP fallback and trusts `X-Forwarded-For` by default. No header means one shared bucket.
4. No per-account throttle or lock-out, and no absolute session lifetime.
5. `list-sessions` returns the raw session token field.
6. Sign-up with `requireEmailVerification: true` returns a synthetic success for existing emails; the existing owner gets no email unless `onExistingUserSignUp` is set.
7. Library logs "User not found" and "Invalid password" at warn level; logs here carried no email, but set `logger.level: "error"` and review log output before release (NR15.30, NR15.31).
8. Shared `fetch` keep-alive connections caused false "fetch failed" in the test harness after server restart; harness only.

## Configuration snippet for the repo

```ts
import { betterAuth } from "better-auth";
import { createAuthMiddleware, APIError } from "better-auth/api";
import { hash, verify } from "@node-rs/argon2";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

export function buildAuth(cfg: { dbFile: string; publicBaseUrl: string; secret: string; email: EmailSender; blocklist: Set<string> }) {
  return betterAuth({
    baseURL: cfg.publicBaseUrl,               // HTTPS in hosted mode; never from Host header
    secret: cfg.secret,                       // env only
    database: new Database(cfg.dbFile),       // <hostedRoot>/auth/auth.sqlite, WAL
    trustedOrigins: [cfg.publicBaseUrl],
    logger: { level: "error" },
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      requireEmailVerification: true,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      sendResetPassword: async ({ user, url }) => { void cfg.email.send({ to: user.email, subject: "Reset your password", text: url, tag: "reset" }).catch(() => {}); },
      password: {
        hash: (p) => hash(p, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
        verify: ({ hash: h, password }) => verify(h, password),
      },
    },
    emailVerification: {
      expiresIn: 86400,
      sendOnSignUp: true,
      sendVerificationEmail: async ({ user, url }) => { void cfg.email.send({ to: user.email, subject: "Verify your email", text: url, tag: "verify" }).catch(() => {}); },
    },
    verification: { storeIdentifier: "hashed" },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },   // 30 days sliding; absolute cap is ours (F5)
    user: { deleteUser: { enabled: true } },
    advanced: {
      useSecureCookies: true,
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },               // proxy must overwrite, F3
      database: { generateId: () => randomUUID() },
    },
    rateLimit: {
      enabled: true, window: 60, max: 100, storage: "database",
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (["/sign-up/email", "/reset-password", "/change-password"].includes(ctx.path)) {
          const pw = ctx.body?.password ?? ctx.body?.newPassword;
          if (typeof pw === "string" && cfg.blocklist.has(pw.toLowerCase())) throw new APIError("BAD_REQUEST", { message: "password-too-common" });
        }
      }),
    },
  });
}

// Express 5: mount BEFORE express.json()
app.all("/api/auth/*splat", toNodeHandler(auth));
app.use(express.json());

// Hosted OwnerResolver
const resolveOwner = async (req) => {
  const s = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  return s ? { ownerId: s.user.id, accountId: s.user.id, verified: !!s.user.emailVerified } : null;
};
```

Cookie secret rotation, the `/api/auth/*` route allow-list (hide `list-sessions` token) and the email trim are in the follow-ups.

## Risks

- Better Auth moves fast (four releases in the last 10 days) and has a large advisory list. Exact pinning and a review at each bump are needed.
- Rate-limit client IP depends on reverse-proxy behaviour that we do not control in code (F3).
- Reset and sign-up timing depend on the email sender not blocking the request (F4).
- Default scrypt is below OWASP and must not ship; the argon2id hasher is part of the config.
- Spike did not test: a real 24 h or 1 h expiry wait, mounting after `express.json()`, https `baseURL` Secure derivation behind a real proxy, concurrent writes under load, `telemetry.enabled: false` effect.

## Required follow-ups for T13.17 to T13.21

- **F1 (T13.18, needs user decision):** verification link is not single-use. Either amend NR15.21 to "idempotent and expiring" (replay only re-confirms an already verified email and creates no session), or add a `hooks.before` on `/verify-email` that records a hash of used tokens in our own table and rejects reuse.
- **F2 (T13.19):** add per-account login throttling with progressive delay and temporary lock-out (NR15.27); the library only limits per IP and path. Must not reveal whether the account exists (return the same 401).
- **F3 (T13.19, hosting checklist):** reverse proxy must overwrite `X-Forwarded-For` (or set a dedicated header and configure `ipAddressHeaders` to that name). Add a startup refusal or warning when hosted and no IP header is configured, so all users do not share one bucket.
- **F4 (T13.18):** `EmailSender` wrapper must not block the request (queue or fire-and-forget with error logging) so timing does not reveal known emails. Add a timing test with a deliberately slow mock sender.
- **F5 (T13.18):** enforce the absolute session lifetime (90 days, to be confirmed) in `resolveOwner` using `session.createdAt`, and revoke when exceeded.
- **F6 (T13.20):** account deletion hook must remove the workspace root, history, snapshots and ledger keys for the account id; test with two accounts.
- **F7 (T13.18):** expose only an allow-listed set of `/api/auth/*` routes (sign-up, sign-in, sign-out, verify, resend, reset, change/list/revoke sessions with token field stripped, delete-user). Reject the rest, including any future plugin routes.
- **F8 (T13.17):** generate SQL once with the CLI, commit as versioned migration 001, store the schema version, and at startup compare with `getMigrations()` (`toBeCreated` and `toBeAdded` must be empty) before listening. Set WAL and keep the file under `<hostedRoot>/auth/`.
- **F9 (T13.18):** trim email before calling the library; apply the blocklist in sign-up, reset and change-password; keep logs free of email (the library log at level `error` only, plus our own account-id events for NR15.31).
- **F10 (T13.21):** auth tests per NR15 with the file outbox: registration, verification, login and logout, reset, enumeration uniformity, brute-force throttling, session fixation, cookie flags, two-account isolation. The spike scripts `.sandbox/spike-auth/run.mjs` and `server.mjs` can seed these.
- **F11:** run `npm audit` and read the Better Auth advisories at every upgrade; record the pinned version in the hosting checklist.

## Spike artifacts (sandbox only)

`.sandbox/spike-auth/`: `server.mjs` (Express 5 + Better Auth + file outbox), `run.mjs` (checklist runner, modes A/B/C), `results-A.json`, `results-B.json`, `results-C.json`, `audit.txt`, `outbox/` (fake emails), `tmp-*` (temp SQLite files). Nothing here contains secrets; the signing secret in `server.mjs` is a throwaway test value.
