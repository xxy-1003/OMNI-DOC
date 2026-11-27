/**
 * The account screens (T13.22): sign up, sign in, verify email, forgot password, reset password.
 * Plain forms: labelled inputs, autocomplete hints, method="post" with the submit handled in script
 * (so a password can never end up in the URL), and every password field is emptied after a submit.
 */
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { useStore } from "zustand";

import { useAuthStore } from "../../store/authStore";
import {
  MISSING_TOKEN_MESSAGE,
  RESET_DONE_MESSAGE,
  SIGN_UP_SENT_MESSAGE,
  VERIFY_OK_MESSAGE,
  submitForgot,
  submitReset,
  submitResend,
  submitSignIn,
  submitSignUp,
  verifyEmailOnce,
} from "./authActions";
import { navigate, pathOf, readQueryParam, type AuthRoute } from "./authRoute";
import { PASSWORD_HINT, PASSWORD_MAX_LENGTH } from "./authValidation";
import {
  PRIVACY_ACK_LABEL,
  PRIVACY_NOTICE_TEXT,
  PRIVACY_NOTICE_TITLE,
  PRIVACY_PAGE_LINK_LABEL,
  TERMS_LINK_LABEL,
  TERMS_URL,
} from "./privacyNotice";
import "./auth.css";

// ------------------------------------------------------------------ shared pieces

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-card__brand">OMNI</div>
        <h1 className="auth-card__title" id="auth-title">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}

function PageLink({ to, children }: { to: AuthRoute; children: ReactNode }) {
  return (
    <a
      href={pathOf(to)}
      onClick={(event) => {
        event.preventDefault();
        navigate(pathOf(to));
      }}
    >
      {children}
    </a>
  );
}

export function FormMessage({ kind, children }: { kind: "error" | "info"; children: ReactNode }) {
  return (
    <p className={`auth-message auth-message--${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </p>
  );
}

interface FieldProps {
  label: string;
  type: "email" | "password";
  value: string;
  onChange: (value: string) => void;
  autoComplete: "email" | "current-password" | "new-password";
  hint?: string;
  disabled?: boolean;
}

export function Field({ label, type, value, onChange, autoComplete, hint, disabled }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={type === "email" ? "email" : autoComplete === "current-password" ? "current-password" : "new-password"}
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        required
        disabled={disabled}
        aria-describedby={hint ? hintId : undefined}
        maxLength={type === "password" ? PASSWORD_MAX_LENGTH + 100 : 320}
        autoCapitalize="none"
        spellCheck={false}
      />
      {hint && (
        <p className="auth-field__hint" id={hintId}>
          {hint}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ sign up

export interface SignUpFormProps {
  /** Test seam: render the form with the acknowledgement already ticked. The app never sets it. */
  initialAcknowledged?: boolean;
}

export function SignUpScreen({ initialAcknowledged = false }: SignUpFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acknowledged, setAcknowledged] = useState(initialAcknowledged);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const ackId = useId();

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await submitSignUp({ email, password, acknowledged });
    setPassword(""); // never kept after a submit
    setBusy(false);
    if (result.ok) setSent(true);
    else setError(result.message);
  };

  if (sent) {
    return (
      <AuthCard title="Check your email">
        <FormMessage kind="info">{SIGN_UP_SENT_MESSAGE}</FormMessage>
        <p className="auth-links">
          <PageLink to="sign-in">Go to sign in</PageLink>
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Create your account">
      <form className="auth-form" method="post" onSubmit={(e) => void onSubmit(e)} aria-label="Create account">
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" disabled={busy} />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          hint={PASSWORD_HINT}
          disabled={busy}
        />
        <section className="auth-notice" aria-label="AI privacy notice">
          <h2 className="auth-notice__heading">AI and your privacy</h2>
          <p className="auth-notice__text">{PRIVACY_NOTICE_TEXT}</p>
          <p className="auth-notice__terms">
            <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">
              {TERMS_LINK_LABEL}
            </a>{" "}
            <a href={pathOf("privacy")} target="_blank" rel="noopener noreferrer">
              {PRIVACY_PAGE_LINK_LABEL}
            </a>
          </p>
        </section>
        <div className="auth-check">
          <input
            id={ackId}
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            required
            disabled={busy}
          />
          <label htmlFor={ackId}>{PRIVACY_ACK_LABEL}</label>
        </div>
        {error && <FormMessage kind="error">{error}</FormMessage>}
        <button type="submit" className="btn" disabled={busy || !acknowledged}>
          {busy ? "Creating…" : "Create account"}
        </button>
      </form>
      <p className="auth-links">
        Already have an account? <PageLink to="sign-in">Sign in</PageLink>
      </p>
    </AuthCard>
  );
}

// ------------------------------------------------------------------ privacy page

/** /privacy: the full AI privacy notice on its own page. Static, no account needed. */
export function PrivacyScreen() {
  return (
    <AuthCard title={PRIVACY_NOTICE_TITLE}>
      <section className="auth-notice" aria-label="AI privacy notice">
        <p className="auth-notice__text">{PRIVACY_NOTICE_TEXT}</p>
        <p className="auth-notice__terms">
          <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">
            {TERMS_LINK_LABEL}
          </a>
        </p>
      </section>
      <p className="auth-links">
        <PageLink to="sign-in">Back to sign in</PageLink>
      </p>
    </AuthCard>
  );
}

// ------------------------------------------------------------------ sign in

export const SESSION_ENDED_NOTICE = "Your session ended, sign in again";

export function SignInScreen({ sessionEnded = false }: { sessionEnded?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await submitSignIn(email, password);
    setPassword("");
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // A different account over an ended session: a clean page, so nothing of the first account stays in memory.
    if (result.reload) window.location.assign("/");
    else if (window.location.pathname !== "/") navigate("/", true);
  };

  return (
    <AuthCard title="Sign in">
      {sessionEnded && <FormMessage kind="info">{SESSION_ENDED_NOTICE}</FormMessage>}
      <form className="auth-form" method="post" onSubmit={(e) => void onSubmit(e)} aria-label="Sign in">
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" disabled={busy} />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" disabled={busy} />
        {error && <FormMessage kind="error">{error}</FormMessage>}
        <button type="submit" className="btn" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="auth-links">
        <PageLink to="forgot-password">Forgot your password?</PageLink>
      </p>
      <p className="auth-links">
        New here? <PageLink to="sign-up">Create an account</PageLink>
      </p>
    </AuthCard>
  );
}

// ------------------------------------------------------------------ resend (shared)

/** "Resend verification email": always the same neutral confirmation. `knownEmail` skips the email field. */
export function ResendVerification({ knownEmail }: { knownEmail?: string | null }) {
  const [email, setEmail] = useState(knownEmail ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "error" | "info"; text: string } | null>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const result = await submitResend(knownEmail ?? email);
    setBusy(false);
    setNote({ kind: result.ok ? "info" : "error", text: result.message });
  };

  return (
    <form className="auth-form" method="post" onSubmit={(e) => void onSubmit(e)} aria-label="Resend verification email">
      {!knownEmail && <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" disabled={busy} />}
      {note && <FormMessage kind={note.kind}>{note.text}</FormMessage>}
      <button type="submit" className="btn btn--ghost" disabled={busy}>
        Resend verification email
      </button>
    </form>
  );
}

// ------------------------------------------------------------------ verify email

type VerifyState = { phase: "working" } | { phase: "done"; ok: boolean; message: string };

export function VerifyEmailScreen() {
  const [token] = useState(() => readQueryParam(window.location.search, "token"));
  const [state, setState] = useState<VerifyState>(
    token ? { phase: "working" } : { phase: "done", ok: false, message: MISSING_TOKEN_MESSAGE },
  );
  const signedInEmail = useStore(useAuthStore, (s) => (s.status === "signedIn" ? s.email : null));

  useEffect(() => {
    if (!token) return;
    let current = true;
    void verifyEmailOnce(token).then((result) => {
      if (!current) return;
      setState({ phase: "done", ok: result.ok, message: result.ok ? VERIFY_OK_MESSAGE : result.message });
      if (result.ok) void useAuthStore.getState().refresh();
    });
    return () => {
      current = false;
    };
  }, [token]);

  return (
    <AuthCard title="Verify your email">
      {state.phase === "working" ? (
        <FormMessage kind="info">Checking your link…</FormMessage>
      ) : state.ok ? (
        <>
          <FormMessage kind="info">{state.message}</FormMessage>
          <p className="auth-links">{signedInEmail ? <a href="/">Continue to OMNI</a> : <PageLink to="sign-in">Sign in</PageLink>}</p>
        </>
      ) : (
        <>
          <FormMessage kind="error">{state.message}</FormMessage>
          <ResendVerification knownEmail={signedInEmail} />
        </>
      )}
    </AuthCard>
  );
}

// ------------------------------------------------------------------ forgot / reset

export function ForgotPasswordScreen() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "error" | "info"; text: string } | null>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const result = await submitForgot(email);
    setBusy(false);
    setNote({ kind: result.ok ? "info" : "error", text: result.message });
  };

  return (
    <AuthCard title="Reset your password">
      <form className="auth-form" method="post" onSubmit={(e) => void onSubmit(e)} aria-label="Request password reset">
        <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" disabled={busy} />
        {note && <FormMessage kind={note.kind}>{note.text}</FormMessage>}
        <button type="submit" className="btn" disabled={busy}>
          Send reset link
        </button>
      </form>
      <p className="auth-links">
        <PageLink to="sign-in">Back to sign in</PageLink>
      </p>
    </AuthCard>
  );
}

export function ResetPasswordScreen() {
  const [token] = useState(() => readQueryParam(window.location.search, "token"));
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : MISSING_TOKEN_MESSAGE);
  const [done, setDone] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await submitReset(token, password);
    setPassword("");
    setBusy(false);
    if (result.ok) setDone(true);
    else setError(result.message);
  };

  if (done) {
    return (
      <AuthCard title="Password changed">
        <FormMessage kind="info">{RESET_DONE_MESSAGE}</FormMessage>
        <p className="auth-links">
          <PageLink to="sign-in">Sign in</PageLink>
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password">
      <form className="auth-form" method="post" onSubmit={(e) => void onSubmit(e)} aria-label="Choose a new password">
        <Field
          label="New password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          hint={PASSWORD_HINT}
          disabled={busy}
        />
        {error && <FormMessage kind="error">{error}</FormMessage>}
        <button type="submit" className="btn" disabled={busy || !token}>
          Change password
        </button>
      </form>
      <p className="auth-links">
        <PageLink to="forgot-password">Ask for a new link</PageLink>
      </p>
    </AuthCard>
  );
}
