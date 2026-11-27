/**
 * Decides what the page shows (T13.22, design 16.3.7).
 *
 *  - Local, sandbox, or a server that could not be identified: the normal app, no auth UI at all.
 *  - Hosted, signed out: ONLY the account screens (sign in by default). No documents, no chat, no views.
 *  - Hosted, signed in: the app. The link pages (verify email, reset password, forgot password) show
 *    on their own path whether or not the user is signed in.
 *  - Hosted, session ended by a 401 while signed in: the app stays mounted but hidden, so unsaved
 *    edits stay in memory, and the sign-in screen shows in front with "Your session ended".
 */
import { useEffect, type ReactNode } from "react";
import { useStore } from "zustand";

import { useAuthStore, type AuthMode, type AuthStatus } from "../../store/authStore";
import { chooseScreen, usePathname, type AuthRoute } from "./authRoute";
import { ForgotPasswordScreen, PrivacyScreen, ResetPasswordScreen, SignInScreen, SignUpScreen, VerifyEmailScreen } from "./AuthScreens";

export interface AuthGateViewProps {
  mode: AuthMode;
  status: AuthStatus;
  sessionEnded?: boolean;
  pathname: string;
  /** The normal app. */
  children: ReactNode;
}

function screenFor(route: AuthRoute, sessionEnded: boolean): ReactNode {
  switch (route) {
    case "sign-up":
      return <SignUpScreen />;
    case "verify-email":
      return <VerifyEmailScreen />;
    case "forgot-password":
      return <ForgotPasswordScreen />;
    case "reset-password":
      return <ResetPasswordScreen />;
    case "privacy":
      return <PrivacyScreen />;
    case "sign-in":
      return <SignInScreen sessionEnded={sessionEnded} />;
  }
}

export function AuthGateView({ mode, status, sessionEnded = false, pathname, children }: AuthGateViewProps) {
  const choice = chooseScreen({ mode, status, pathname });
  if (choice === "loading") {
    return (
      <div className="auth-loading" role="status">
        Loading…
      </div>
    );
  }
  if (mode !== "hosted") return <>{children}</>; // local: exactly the app, no wrapper, no auth UI
  // Hosted: one stable structure (screen slot, then the app wrapper), so hiding the app after a
  // session ended never remounts it and its in-memory edits survive until the user signs in again.
  const appVisible = choice === null;
  const appKept = appVisible || sessionEnded;
  return (
    <>
      {choice !== null ? screenFor(choice, sessionEnded) : null}
      <div className="auth-app-wrap" hidden={!appVisible} aria-hidden={appVisible ? undefined : true}>
        {appKept ? children : null}
      </div>
    </>
  );
}

/** Connected gate: detects the server mode once, then follows the auth store and the path. */
export function AuthGate({ children }: { children: ReactNode }) {
  const mode = useStore(useAuthStore, (s) => s.mode);
  const status = useStore(useAuthStore, (s) => s.status);
  const sessionEnded = useStore(useAuthStore, (s) => s.sessionEnded);
  const pathname = usePathname();

  useEffect(() => {
    void useAuthStore.getState().initialize();
  }, []);

  return (
    <AuthGateView mode={mode} status={status} sessionEnded={sessionEnded} pathname={pathname}>
      {children}
    </AuthGateView>
  );
}
