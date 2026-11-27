/**
 * T13.22: account frontend (design 16.3.7; NR15.1, NR15.8, NR15.9, NR15.21 to NR15.31).
 * No network: fetch is stubbed. No real email, no Gemini. Static markup via renderToStaticMarkup.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { InputBar } from "../components/chat/InputBar";
import { AccountMenuView, COMING_SOON, UNVERIFIED_BANNER_TEXT, UnverifiedBannerView } from "../components/auth/AccountMenu";
import { AuthGateView } from "../components/auth/AuthGate";
import { ForgotPasswordScreen, ResetPasswordScreen, SignInScreen, SignUpScreen, VerifyEmailScreen } from "../components/auth/AuthScreens";
import {
  FORGOT_NEUTRAL_MESSAGE,
  RESEND_NEUTRAL_MESSAGE,
  resetVerifyCacheForTests,
  submitChangePassword,
  submitForgot,
  submitReset,
  submitResend,
  submitSignIn,
  submitSignUp,
  verifyEmailOnce,
} from "../components/auth/authActions";
import { chooseScreen, parseAuthRoute } from "../components/auth/authRoute";
import { signUpProblem, validateEmail, validateNewPassword } from "../components/auth/authValidation";
import { PRIVACY_NOTICE_TEXT, TERMS_URL } from "../components/auth/privacyNotice";
import { getAllDocuments } from "../services/api";
import { AUTH_MESSAGES, detectAuthMode, mapAuthFailure, parseMe, signIn } from "../services/authApi";
import { isHostedSession, setHostedSession } from "../services/session";
import { VERIFY_EMAIL_FOR_AI_MESSAGE } from "../store/aiStatusStore";
import { accountView, createAuthStore, useAuthStore, type AuthDeps } from "../store/authStore";

// zustand's server snapshot ignores state preset with setState(); use the live snapshot instead.
const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

const reply = (status: number, body?: unknown, raw?: string) =>
  new Response(raw ?? (body === undefined ? null : JSON.stringify(body)), {
    status,
    headers: { "content-type": raw ? "text/html" : "application/json" },
  });

type Call = { url: string; init: RequestInit | undefined };
function stubFetch(answer: (url: string, init: RequestInit | undefined) => Response | Error): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const out = answer(url, init);
    if (out instanceof Error) throw out;
    return out;
  });
  return calls;
}

const plain = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const APP = createElement("div", { id: "the-app" }, "THE APP");
const GOOD_PASSWORD = "correct horse battery";

afterEach(() => {
  vi.unstubAllGlobals();
  resetVerifyCacheForTests();
  setHostedSession(false);
  useAuthStore.setState({ mode: "unknown", status: "loading", emailVerified: false, email: null, sessionEnded: false, lastEmail: null });
});

// ------------------------------------------------------------------ error mapping

describe("error mapping", () => {
  it("never shows raw server text", () => {
    const raw = "SQLITE_CONSTRAINT: user alice@example.test at /srv/app/db.ts:44 token=abc123";
    for (const status of [400, 401, 403, 404, 422, 429, 500, 503]) {
      for (const context of ["sign-in", "sign-up", "token", "change-password", "generic"] as const) {
        const error = mapAuthFailure(status, { message: raw, code: "WHATEVER", stack: raw }, context);
        expect(error.message).not.toContain("alice");
        expect(error.message).not.toContain("SQLITE");
        expect(error.message).not.toContain("abc123");
        expect(Object.values(AUTH_MESSAGES).some((m) => m === error.message) || context === "change-password").toBe(true);
      }
    }
  });

  it("maps the statuses and codes to friendly kinds", () => {
    expect(mapAuthFailure(429, { message: "x" }).kind).toBe("rate-limited");
    expect(mapAuthFailure(403, { code: "REGISTRATION_CLOSED" }, "sign-up")).toEqual({ kind: "registration-closed", message: "Registration is not open yet" });
    expect(mapAuthFailure(401, { code: "INVALID_EMAIL_OR_PASSWORD" }, "sign-in").message).toBe("Email or password is incorrect");
    expect(mapAuthFailure(401, undefined, "sign-in").kind).toBe("invalid-credentials");
    expect(mapAuthFailure(400, { code: "PASSWORD_NOT_ALLOWED" }, "sign-up").kind).toBe("password-rejected");
    expect(mapAuthFailure(401, { code: "INVALID_TOKEN" }, "token").kind).toBe("invalid-token");
    expect(mapAuthFailure(400, undefined, "token").kind).toBe("invalid-token");
    expect(mapAuthFailure(401, undefined, "generic").message).toBe("Your session ended, sign in again");
    expect(mapAuthFailure(403, undefined, "generic").kind).toBe("forbidden");
    expect(mapAuthFailure(400, undefined, "generic").kind).toBe("validation");
    expect(mapAuthFailure(500, undefined, "generic").kind).toBe("unknown");
  });

  it("reports a network failure generically and never throws", async () => {
    stubFetch(() => new TypeError("fetch failed: ECONNREFUSED 127.0.0.1"));
    const result = await signIn("a@b.test", GOOD_PASSWORD);
    expect(result).toEqual({ ok: false, error: { kind: "network", message: AUTH_MESSAGES.network } });
    expect(JSON.stringify(result)).not.toContain("ECONNREFUSED");
  });
});

// ------------------------------------------------------------------ pure validation and routing

describe("validation and routes", () => {
  it("checks the password length rule 10 to 128 and the email shape", () => {
    expect(validateNewPassword("x".repeat(9))).not.toBeNull();
    expect(validateNewPassword("x".repeat(10))).toBeNull();
    expect(validateNewPassword("x".repeat(128))).toBeNull();
    expect(validateNewPassword("x".repeat(129))).not.toBeNull();
    expect(validateEmail("  a@b.test ")).toBeNull();
    expect(validateEmail("nope")).not.toBeNull();
    expect(validateEmail("")).not.toBeNull();
  });

  it("requires the acknowledgement for sign-up", () => {
    const base = { email: "a@b.test", password: GOOD_PASSWORD };
    expect(signUpProblem({ ...base, acknowledged: false })).not.toBeNull();
    expect(signUpProblem({ ...base, acknowledged: true })).toBeNull();
  });

  it("knows the five account paths and falls back to the app for others", () => {
    for (const p of ["sign-in", "sign-up", "forgot-password", "reset-password", "verify-email"]) {
      expect(parseAuthRoute(`/${p}`)).toBe(p);
    }
    expect(parseAuthRoute("/sign-in/")).toBe("sign-in");
    for (const p of ["/", "/docs", "/sign-in/extra", "/SIGN-IN", ""]) expect(parseAuthRoute(p)).toBeNull();
  });

  it("parses /me strictly", () => {
    expect(parseMe({ authenticated: true, emailVerified: true, email: "a@b.test" })).toEqual({ authenticated: true, emailVerified: true, email: "a@b.test" });
    expect(parseMe({ authenticated: false, emailVerified: true, email: "a@b.test" })).toEqual({ authenticated: false, emailVerified: false, email: null });
    expect(parseMe({ authenticated: "yes" })).toBeNull();
    expect(parseMe(null)).toBeNull();
  });
});

// ------------------------------------------------------------------ detection

describe("server mode detection", () => {
  const me = { authenticated: false, emailVerified: false, email: null };

  it("404 on /api/auth/me means local mode", async () => {
    const calls = stubFetch(() => reply(404, undefined, "<html>Cannot GET /api/auth/me</html>"));
    expect(await detectAuthMode()).toEqual({ mode: "local" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.endsWith("/api/auth/me")).toBe(true);
    // A local server answers with Allow-Origin "*": a credentialed probe would be blocked by the browser.
    expect(calls[0]!.init?.credentials).toBe("omit");
  });

  it("200 JSON with a boolean `authenticated` means hosted, and the session is read with credentials", async () => {
    const calls = stubFetch((_url, init) =>
      init?.credentials === "include" ? reply(200, { authenticated: true, emailVerified: false, email: "a@b.test" }) : reply(200, me),
    );
    expect(await detectAuthMode()).toEqual({ mode: "hosted", me: { authenticated: true, emailVerified: false, email: "a@b.test" } });
    expect(calls.map((c) => c.init?.credentials)).toEqual(["omit", "include"]);
  });

  it("anything else is unknown: network failure, 5xx, HTML 200, wrong shape", async () => {
    stubFetch(() => new TypeError("down"));
    expect(await detectAuthMode()).toEqual({ mode: "unknown" });
    stubFetch(() => reply(500, { error: "x" }));
    expect(await detectAuthMode()).toEqual({ mode: "unknown" });
    stubFetch(() => reply(200, undefined, "<!doctype html><html></html>"));
    expect(await detectAuthMode()).toEqual({ mode: "unknown" });
    stubFetch(() => reply(200, { hello: "world" }));
    expect(await detectAuthMode()).toEqual({ mode: "unknown" });
  });
});

// ------------------------------------------------------------------ the store

function deps(over: Partial<AuthDeps> = {}): AuthDeps {
  return {
    detect: async () => ({ mode: "local" }),
    readMe: async () => null,
    signOut: async () => ({ ok: true, data: {} }),
    revokeSessions: async () => ({ ok: true, data: {} }),
    ...over,
  };
}

describe("auth store", () => {
  it("local mode: no account UI, status settles", async () => {
    const store = createAuthStore(deps());
    expect(store.getState().status).toBe("loading");
    await store.getState().initialize();
    expect(store.getState()).toMatchObject({ mode: "local", status: "signedOut" });
    expect(accountView(store.getState())).toEqual({ showAccount: false, needsVerification: false });
  });

  it("hosted: signed in and verified, signed in and unverified, signed out", async () => {
    const make = (me: { authenticated: boolean; emailVerified: boolean; email: string | null }) =>
      createAuthStore(deps({ detect: async () => ({ mode: "hosted", me }) }));
    const a = make({ authenticated: true, emailVerified: true, email: "a@b.test" });
    await a.getState().initialize();
    expect(a.getState()).toMatchObject({ mode: "hosted", status: "signedIn", emailVerified: true, email: "a@b.test" });
    expect(accountView(a.getState())).toEqual({ showAccount: true, needsVerification: false });
    const b = make({ authenticated: true, emailVerified: false, email: "b@b.test" });
    await b.getState().initialize();
    expect(accountView(b.getState())).toEqual({ showAccount: true, needsVerification: true });
    const c = make({ authenticated: false, emailVerified: false, email: null });
    await c.getState().initialize();
    expect(c.getState()).toMatchObject({ mode: "hosted", status: "signedOut", email: null });
    expect(accountView(c.getState()).showAccount).toBe(false);
  });

  it("a failed detection behaves as local (unknown) and shows no account UI", async () => {
    const store = createAuthStore(deps({ detect: async () => { throw new Error("x"); } }));
    await store.getState().initialize();
    expect(store.getState()).toMatchObject({ mode: "unknown", status: "signedOut" });
    expect(accountView(store.getState()).showAccount).toBe(false);
  });

  it("initialize runs the detection once", async () => {
    const detect = vi.fn(async () => ({ mode: "local" as const }));
    const store = createAuthStore(deps({ detect }));
    await Promise.all([store.getState().initialize(), store.getState().initialize()]);
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it("401 ends a signed-in hosted session; local mode and signed-out are untouched", async () => {
    const hosted = createAuthStore(deps({ detect: async () => ({ mode: "hosted", me: { authenticated: true, emailVerified: true, email: "a@b.test" } }) }));
    await hosted.getState().initialize();
    hosted.getState().handleUnauthorized();
    expect(hosted.getState()).toMatchObject({ status: "signedOut", sessionEnded: true, email: null, lastEmail: "a@b.test" });

    const local = createAuthStore(deps());
    await local.getState().initialize();
    local.getState().handleUnauthorized();
    expect(local.getState().sessionEnded).toBe(false);
  });

  it("signing in after an ended session flags a different account", async () => {
    const store = createAuthStore(deps({ detect: async () => ({ mode: "hosted", me: { authenticated: true, emailVerified: true, email: "a@b.test" } }) }));
    await store.getState().initialize();
    store.getState().handleUnauthorized();
    expect(store.getState().completeSignIn({ authenticated: true, emailVerified: true, email: "a@b.test" })).toBe(false);
    expect(store.getState()).toMatchObject({ status: "signedIn", sessionEnded: false });
    store.getState().handleUnauthorized();
    expect(store.getState().completeSignIn({ authenticated: true, emailVerified: true, email: "other@b.test" })).toBe(true);
  });

  it("sign out and sign out everywhere call the server and clear the state only on success", async () => {
    const signOut = vi.fn(async () => ({ ok: true as const, data: {} }));
    const revoke = vi.fn(async () => ({ ok: false as const, error: { kind: "network" as const, message: "x" } }));
    const store = createAuthStore(deps({ detect: async () => ({ mode: "hosted", me: { authenticated: true, emailVerified: true, email: "a@b.test" } }), signOut, revokeSessions: revoke }));
    await store.getState().initialize();
    expect((await store.getState().signOutEverywhere()).ok).toBe(false);
    expect(store.getState().status).toBe("signedIn");
    expect((await store.getState().signOut()).ok).toBe(true);
    expect(store.getState()).toMatchObject({ status: "signedOut", email: null });
  });

  it("the API client turns a 401 from any document call into signed out (one interceptor)", async () => {
    useAuthStore.setState({ mode: "hosted", status: "signedIn", emailVerified: true, email: "a@b.test", lastEmail: "a@b.test", sessionEnded: false });
    expect(isHostedSession()).toBe(true); // the store's subscription switched cookies on
    const calls = stubFetch(() => reply(401, { error: "Sign in required" }));
    await expect(getAllDocuments()).rejects.toThrow();
    expect(calls[0]!.init?.credentials).toBe("include");
    expect(useAuthStore.getState()).toMatchObject({ status: "signedOut", sessionEnded: true });
  });

  it("local mode API calls are unchanged: no credentials option, and a 401 changes nothing", async () => {
    useAuthStore.setState({ mode: "local", status: "signedOut" });
    expect(isHostedSession()).toBe(false);
    const calls = stubFetch(() => reply(401, {}));
    await expect(getAllDocuments()).rejects.toThrow();
    expect(calls[0]!.init).toBeUndefined();
    expect(useAuthStore.getState().sessionEnded).toBe(false);
  });
});

// ------------------------------------------------------------------ screens and gate

describe("what the page shows", () => {
  it("local mode (and unknown): the app only, no auth UI", () => {
    for (const mode of ["local", "unknown"] as const) {
      const html = renderToStaticMarkup(createElement(AuthGateView, { mode, status: "signedOut", pathname: "/sign-in" }, APP));
      expect(html).toBe(renderToStaticMarkup(APP));
    }
  });

  it("hosted and still loading: a neutral placeholder, not the app", () => {
    const html = renderToStaticMarkup(createElement(AuthGateView, { mode: "unknown", status: "loading", pathname: "/" }, APP));
    expect(html).not.toContain("THE APP");
  });

  it("hosted signed out: only the sign-in screen, never the app", () => {
    const html = renderToStaticMarkup(createElement(AuthGateView, { mode: "hosted", status: "signedOut", pathname: "/" }, APP));
    expect(html).not.toContain("THE APP");
    expect(plain(html)).toContain("Sign in");
    expect(html).toContain('autoComplete="current-password"');
  });

  it("hosted signed out, unknown path: sign in. Account paths pick their screen", () => {
    expect(chooseScreen({ mode: "hosted", status: "signedOut", pathname: "/some/doc" })).toBe("sign-in");
    expect(chooseScreen({ mode: "hosted", status: "signedOut", pathname: "/sign-up" })).toBe("sign-up");
    expect(chooseScreen({ mode: "hosted", status: "signedOut", pathname: "/forgot-password" })).toBe("forgot-password");
    expect(chooseScreen({ mode: "hosted", status: "signedIn", pathname: "/some/doc" })).toBeNull();
    expect(chooseScreen({ mode: "hosted", status: "signedIn", pathname: "/verify-email" })).toBe("verify-email");
    expect(chooseScreen({ mode: "local", status: "signedOut", pathname: "/verify-email" })).toBeNull();
  });

  it("hosted signed in: the app, inside the stable wrapper", () => {
    const html = renderToStaticMarkup(createElement(AuthGateView, { mode: "hosted", status: "signedIn", pathname: "/" }, APP));
    expect(html).toContain("THE APP");
    expect(html).not.toContain(" hidden");
  });

  it("an ended session keeps the app mounted but hidden, with the sign-in screen and the notice in front", () => {
    const html = renderToStaticMarkup(createElement(AuthGateView, { mode: "hosted", status: "signedOut", sessionEnded: true, pathname: "/" }, APP));
    expect(html).toContain("THE APP");
    expect(html).toMatch(/<div class="auth-app-wrap" hidden="" aria-hidden="true">/);
    expect(plain(html)).toContain("Your session ended, sign in again");
  });

  it("sign-up shows the privacy notice, a terms link, and a checkbox that is required before submit", () => {
    const html = renderToStaticMarkup(createElement(SignUpScreen));
    expect(plain(html)).toContain(PRIVACY_NOTICE_TEXT);
    expect(html).toContain(`href="${TERMS_URL}"`);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*required=""|<input[^>]*required=""[^>]*type="checkbox"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/);
    expect(html).toContain('autoComplete="email"');
    expect(html).toContain('autoComplete="new-password"');
    expect(plain(html)).toContain("10 to 128 characters");
    expect(html).toContain('method="post"');
    // acknowledged: the submit button is enabled
    const ack = renderToStaticMarkup(createElement(SignUpScreen, { initialAcknowledged: true }));
    expect(ack).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it("sign-in, forgot and reset forms use the right autocomplete hints and post in script, not in the URL", () => {
    vi.stubGlobal("window", { location: { search: "?token=t1", pathname: "/reset-password" } });
    const signIn = renderToStaticMarkup(createElement(SignInScreen));
    expect(signIn).toContain('autoComplete="current-password"');
    expect(signIn).toContain('method="post"');
    expect(signIn).toContain("Forgot your password?");
    const forgot = renderToStaticMarkup(createElement(ForgotPasswordScreen));
    expect(forgot).toContain('autoComplete="email"');
    const reset = renderToStaticMarkup(createElement(ResetPasswordScreen));
    expect(reset).toContain('autoComplete="new-password"');
    expect(reset).toContain('method="post"');
    expect(reset).not.toContain("t1"); // the token is never put on the page
  });

  it("the verify landing page starts in a working state when it has a token, and fails generically without", () => {
    vi.stubGlobal("window", { location: { search: "?token=t1", pathname: "/verify-email" } });
    expect(plain(renderToStaticMarkup(createElement(VerifyEmailScreen)))).toContain("Checking your link");
    vi.stubGlobal("window", { location: { search: "", pathname: "/verify-email" } });
    const none = plain(renderToStaticMarkup(createElement(VerifyEmailScreen)));
    expect(none).toContain("not valid or has expired");
    expect(none).toContain("Resend verification email");
  });
});

// ------------------------------------------------------------------ the submit rules

describe("submit rules", () => {
  it("sign-up needs the acknowledgement and a valid password: no request is sent otherwise", async () => {
    const calls = stubFetch(() => reply(200, {}));
    expect((await submitSignUp({ email: "a@b.test", password: GOOD_PASSWORD, acknowledged: false })).ok).toBe(false);
    expect((await submitSignUp({ email: "a@b.test", password: "short", acknowledged: true })).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await submitSignUp({ email: " a@b.test ", password: GOOD_PASSWORD, acknowledged: true })).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.endsWith("/api/auth/sign-up/email")).toBe(true);
    expect(calls[0]!.init?.credentials).toBe("include");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ email: "a@b.test", password: GOOD_PASSWORD });
    expect(calls[0]!.url).not.toContain(GOOD_PASSWORD);
  });

  it("closed registration and rate limits show friendly text", async () => {
    stubFetch(() => reply(403, { message: "Registration is closed.", code: "REGISTRATION_CLOSED" }));
    expect(await submitSignUp({ email: "a@b.test", password: GOOD_PASSWORD, acknowledged: true })).toEqual({ ok: false, message: "Registration is not open yet" });
    stubFetch(() => reply(429, { message: "Too many requests. Please try again later." }));
    const limited = await submitSignUp({ email: "a@b.test", password: GOOD_PASSWORD, acknowledged: true });
    expect(limited).toEqual({ ok: false, message: AUTH_MESSAGES["rate-limited"] });
  });

  it("sign-in failure is the one generic sentence, for a wrong password and an unknown account alike", async () => {
    stubFetch(() => reply(401, { message: "Invalid password for alice", code: "INVALID_EMAIL_OR_PASSWORD" }));
    expect(await submitSignIn("a@b.test", "x".repeat(12))).toEqual({ ok: false, message: "Email or password is incorrect" });
    stubFetch(() => reply(401, { message: "User not found" }));
    expect(await submitSignIn("a@b.test", "x".repeat(12))).toEqual({ ok: false, message: "Email or password is incorrect" });
  });

  it("sign-in success reads /me and stores the session", async () => {
    const calls = stubFetch((url) =>
      url.endsWith("/sign-in/email") ? reply(200, { token: "secret", user: {} }) : reply(200, { authenticated: true, emailVerified: false, email: "a@b.test" }),
    );
    expect(await submitSignIn("a@b.test", GOOD_PASSWORD)).toEqual({ ok: true, reload: false });
    expect(calls.map((c) => c.url.split("/api/auth")[1])).toEqual(["/sign-in/email", "/me"]);
    expect(useAuthStore.getState()).toMatchObject({ mode: "hosted", status: "signedIn", emailVerified: false, email: "a@b.test" });
  });

  it("the verify-email link calls GET verify-email exactly once per token", async () => {
    const calls = stubFetch(() => reply(200, { status: true }));
    const [a, b] = await Promise.all([verifyEmailOnce("tok en/1"), verifyEmailOnce("tok en/1")]);
    await verifyEmailOnce("tok en/1");
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.endsWith("/api/auth/verify-email?token=tok%20en%2F1")).toBe(true);
    expect(calls[0]!.init?.method).toBe("GET");
  });

  it("verify-email with a bad token or no token fails generically", async () => {
    const calls = stubFetch(() => reply(401, { message: "invalid token", code: "INVALID_TOKEN" }));
    expect(await verifyEmailOnce("bad")).toEqual({ ok: false, message: AUTH_MESSAGES["invalid-token"] });
    expect((await verifyEmailOnce("")).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("reset-password posts the token and new password once; failure is generic", async () => {
    const calls = stubFetch(() => reply(200, { status: true }));
    expect(await submitReset("tok", GOOD_PASSWORD)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.endsWith("/api/auth/reset-password")).toBe(true);
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ token: "tok", newPassword: GOOD_PASSWORD });
    stubFetch(() => reply(400, { message: "Invalid token", code: "INVALID_TOKEN" }));
    expect(await submitReset("tok", GOOD_PASSWORD)).toEqual({ ok: false, message: AUTH_MESSAGES["invalid-token"] });
    const none = stubFetch(() => reply(200, {}));
    expect((await submitReset("", GOOD_PASSWORD)).ok).toBe(false);
    expect((await submitReset("tok", "short")).ok).toBe(false);
    expect(none).toHaveLength(0);
  });

  it("forgot-password and resend always give the same neutral confirmation", async () => {
    for (const status of [200, 400, 404, 500]) {
      stubFetch(() => reply(status, { message: "User not found" }));
      expect(await submitForgot("a@b.test")).toEqual({ ok: true, message: FORGOT_NEUTRAL_MESSAGE });
      expect(await submitResend("a@b.test")).toEqual({ ok: true, message: RESEND_NEUTRAL_MESSAGE });
    }
    const limited = stubFetch(() => reply(429, {}));
    expect((await submitForgot("a@b.test")).ok).toBe(false);
    expect(limited).toHaveLength(1);
  });

  it("change-password posts current and new password to the right route", async () => {
    const calls = stubFetch(() => reply(200, { status: true }));
    expect(await submitChangePassword("old password 1", GOOD_PASSWORD)).toEqual({ ok: true });
    expect(calls[0]!.url.endsWith("/api/auth/change-password")).toBe(true);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ currentPassword: "old password 1", newPassword: GOOD_PASSWORD });
    expect((await submitChangePassword("", GOOD_PASSWORD)).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ account menu, banner, AI

describe("account menu, banner and AI gate", () => {
  it("the account menu lists the actions; export and delete are disabled with 'Coming soon'", () => {
    const html = renderToStaticMarkup(createElement(AccountMenuView, { email: "a@b.test", initialOpen: true }));
    const text = plain(html);
    for (const item of ["a@b.test", "Sign out", "Sign out everywhere", "Change password", "Export my documents", "Delete account"]) {
      expect(text).toContain(item);
    }
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*title="${COMING_SOON}"[^>]*>Export my documents`));
    expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*title="${COMING_SOON}"[^>]*>Delete account`));
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Sign out</);
  });

  it("the change-password form has current and new password fields with the right autocomplete", () => {
    const html = renderToStaticMarkup(createElement(AccountMenuView, { email: "a@b.test", initialOpen: true, initialPanel: "change-password" }));
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('autoComplete="new-password"');
  });

  it("the unverified banner offers a resend", () => {
    const text = plain(renderToStaticMarkup(createElement(UnverifiedBannerView, { email: "a@b.test" })));
    expect(text).toContain(UNVERIFIED_BANNER_TEXT);
    expect(text).toContain("Resend verification email");
  });

  it("the chat dock explains 'Verify your email to use AI' for an unverified hosted account only", () => {
    useAuthStore.setState({ mode: "hosted", status: "signedIn", emailVerified: false, email: "a@b.test" });
    expect(plain(renderToStaticMarkup(createElement(InputBar)))).toContain(VERIFY_EMAIL_FOR_AI_MESSAGE);
    useAuthStore.setState({ emailVerified: true });
    expect(plain(renderToStaticMarkup(createElement(InputBar)))).not.toContain(VERIFY_EMAIL_FOR_AI_MESSAGE);
    useAuthStore.setState({ mode: "local", status: "signedOut", emailVerified: false });
    expect(plain(renderToStaticMarkup(createElement(InputBar)))).not.toContain(VERIFY_EMAIL_FOR_AI_MESSAGE);
  });
});

// ------------------------------------------------------------------ no browser storage

describe("no browser storage", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
  const targets = [
    ...files(join(__dirname, "..", "components", "auth")),
    join(__dirname, "..", "store", "authStore.ts"),
    join(__dirname, "..", "services", "authApi.ts"),
    join(__dirname, "..", "services", "session.ts"),
  ];
  const STORAGE = /localStorage|sessionStorage|indexedDB|document\.cookie/;

  it("scans the auth sources for storage use", () => {
    expect(targets.length).toBeGreaterThan(6);
    for (const file of targets) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(STORAGE);
    }
  });

  // T13.8: the AI-notice acknowledgement is the one allowed use of browser storage. It lives in
  // exactly one module (services/noticeAck.ts); no other client source may touch storage.
  it("only services/noticeAck.ts uses browser storage in the whole client", () => {
    const src = join(__dirname, "..");
    const clientFiles = files(src).filter((f) => !f.includes(`${join("src", "__tests__")}`) && /\.(ts|tsx)$/.test(f));
    expect(clientFiles.length).toBeGreaterThan(50);
    const users = clientFiles.filter((f) => STORAGE.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1).replace(/\\/g, "/"));
    expect(users).toEqual(["services/noticeAck.ts"]);
  });
});
