/**
 * Account state (T13.22, design 16.3.7).
 *
 * mode:   "unknown" until detected, then "hosted" (the server has accounts) or "local" (no accounts,
 *         the app is exactly as before). "unknown" after a failed detection also behaves as local:
 *         no auth UI is drawn, and a hosted server still refuses what it must.
 * status: "loading" until detected. In hosted mode "signedIn" or "signedOut". In local and unknown
 *         mode it settles on "signedOut" and nothing reads it.
 *
 * Nothing here is persisted in the browser. Passwords and tokens never enter this store.
 */
import { create, useStore } from "zustand";
import type { StoreApi } from "zustand";

import { detectAuthMode, getMe, signOut as apiSignOut, revokeSessions, type AuthResult, type Detection, type MeInfo } from "../services/authApi";
import { setHostedSession, setUnauthorizedHandler } from "../services/session";

export type AuthMode = "local" | "hosted" | "unknown";
export type AuthStatus = "loading" | "signedOut" | "signedIn";

export interface AuthState {
  mode: AuthMode;
  status: AuthStatus;
  emailVerified: boolean;
  email: string | null;
  /** True after a 401 ended a session that was signed in. Unsaved edits stay in memory behind the sign-in. */
  sessionEnded: boolean;
  /** The email of the last signed-in session on this page, to tell a re-sign-in from a different account. */
  lastEmail: string | null;
  initialize: () => Promise<void>;
  /** Re-reads the session (for example after the user verified in another tab). */
  refresh: () => Promise<void>;
  /** Stores a successful sign-in. Returns true when this is a DIFFERENT account than before a session ended. */
  completeSignIn: (me: MeInfo) => boolean;
  /** Any 401 from the document or AI API in hosted mode. */
  handleUnauthorized: () => void;
  signOut: () => Promise<AuthResult<unknown>>;
  signOutEverywhere: () => Promise<AuthResult<unknown>>;
}

export interface AuthDeps {
  detect: () => Promise<Detection>;
  readMe: () => Promise<MeInfo | null>;
  signOut: () => Promise<AuthResult<unknown>>;
  revokeSessions: () => Promise<AuthResult<unknown>>;
}

const SIGNED_OUT = { status: "signedOut", emailVerified: false, email: null } as const;

export function createAuthStore(deps: AuthDeps): StoreApi<AuthState> {
  let started = false;
  return create<AuthState>((set, get) => ({
    mode: "unknown",
    status: "loading",
    emailVerified: false,
    email: null,
    sessionEnded: false,
    lastEmail: null,

    initialize: async () => {
      if (started) return;
      started = true;
      let found: Detection;
      try {
        found = await deps.detect();
      } catch {
        found = { mode: "unknown" };
      }
      if (found.mode !== "hosted") {
        set({ mode: found.mode, ...SIGNED_OUT });
        return;
      }
      if (found.me.authenticated) {
        set({ mode: "hosted", status: "signedIn", emailVerified: found.me.emailVerified, email: found.me.email, lastEmail: found.me.email });
      } else {
        set({ mode: "hosted", ...SIGNED_OUT });
      }
    },

    refresh: async () => {
      if (get().mode !== "hosted") return;
      const me = await deps.readMe();
      if (!me) return;
      if (me.authenticated) set({ status: "signedIn", emailVerified: me.emailVerified, email: me.email });
      else if (get().status === "signedIn") get().handleUnauthorized();
    },

    completeSignIn: (me) => {
      const { sessionEnded, lastEmail } = get();
      const differentAccount = sessionEnded && lastEmail !== null && me.email !== lastEmail;
      set({ mode: "hosted", status: "signedIn", emailVerified: me.emailVerified, email: me.email, lastEmail: me.email, sessionEnded: false });
      return differentAccount;
    },

    handleUnauthorized: () => {
      const { mode, status } = get();
      if (mode !== "hosted" || status !== "signedIn") return;
      set({ status: "signedOut", emailVerified: false, email: null, sessionEnded: true });
    },

    signOut: async () => {
      const result = await deps.signOut();
      if (result.ok) set({ ...SIGNED_OUT, sessionEnded: false, lastEmail: null });
      return result;
    },

    signOutEverywhere: async () => {
      const result = await deps.revokeSessions();
      if (result.ok) set({ ...SIGNED_OUT, sessionEnded: false, lastEmail: null });
      return result;
    },
  }));
}

export const useAuthStore = createAuthStore({
  detect: detectAuthMode,
  readMe: getMe,
  signOut: apiSignOut,
  revokeSessions,
});

// The API client sends cookies only for a hosted server, and reports 401 here.
useAuthStore.subscribe((state) => setHostedSession(state.mode === "hosted"));
setUnauthorizedHandler(() => useAuthStore.getState().handleUnauthorized());

export interface AccountView {
  /** Hosted and signed in: show the account menu. */
  showAccount: boolean;
  /** Signed in with an unverified email: AI is off and the banner shows. */
  needsVerification: boolean;
}

/** Pure: what the signed-in chrome shows for a given auth state. Local and unknown show nothing. */
export function accountView(s: Pick<AuthState, "mode" | "status" | "emailVerified">): AccountView {
  const signedIn = s.mode === "hosted" && s.status === "signedIn";
  return { showAccount: signedIn, needsVerification: signedIn && !s.emailVerified };
}

/** Reads the account view from the live store. */
export function useAccountView(): AccountView {
  const mode = useStore(useAuthStore, (s) => s.mode);
  const status = useStore(useAuthStore, (s) => s.status);
  const emailVerified = useStore(useAuthStore, (s) => s.emailVerified);
  return accountView({ mode, status, emailVerified });
}
