/**
 * Account menu and unverified-email banner (T13.22). Both render nothing unless the server is
 * hosted and the user is signed in, so local and sandbox mode show no account UI.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useStore } from "zustand";

import { prepareViewSwitch } from "../shared/viewSwitch";
import { useAiNoticeStore } from "../../store/aiNoticeStore";
import { useAccountView, useAuthStore } from "../../store/authStore";
import { submitChangePassword, submitResend } from "./authActions";
import { Field, FormMessage } from "./AuthScreens";
import { PASSWORD_HINT } from "./authValidation";
import { PRIVACY_NOTICE_LINK_LABEL } from "./privacyNotice";
import "./auth.css";

export const COMING_SOON = "Coming soon";
export const UNVERIFIED_BANNER_TEXT = "Verify your email to use AI features";
export const PASSWORD_CHANGED_MESSAGE = "Your password was changed. Other devices were signed out.";
export const SIGN_OUT_BLOCKED_MESSAGE = "Finish or discard the edit in progress first, then sign out.";

export interface AccountMenuViewProps {
  email: string;
  /** Test seam: start open (and optionally on the change-password form). The app never sets these. */
  initialOpen?: boolean;
  initialPanel?: "menu" | "change-password";
  onSignOut?: () => void;
  onSignOutEverywhere?: () => void;
  /** Opens the AI privacy notice read-only. */
  onOpenPrivacyNotice?: () => void;
  notice?: string | null;
  busy?: boolean;
}

export function AccountMenuView({
  email,
  initialOpen = false,
  initialPanel = "menu",
  onSignOut,
  onSignOutEverywhere,
  onOpenPrivacyNotice,
  notice = null,
  busy = false,
}: AccountMenuViewProps) {
  const [open, setOpen] = useState(initialOpen);
  const [panel, setPanel] = useState<"menu" | "change-password">(initialPanel);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.document.addEventListener("mousedown", onPointerDown);
    window.document.addEventListener("keydown", onKeyDown);
    return () => {
      window.document.removeEventListener("mousedown", onPointerDown);
      window.document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="history-menu account-menu" ref={ref}>
      <button
        type="button"
        className="docs-toggle account-menu__button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setPanel("menu");
          setOpen(!open);
        }}
        title="Your account"
      >
        Account
      </button>
      {open && (
        <div className="header-popover history-menu__popover account-menu__popover" role="dialog" aria-label="Account">
          <p className="account-menu__email" title={email}>
            {email}
          </p>
          {notice && <FormMessage kind="info">{notice}</FormMessage>}
          {panel === "menu" ? (
            <ul className="account-menu__list">
              <li>
                <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onSignOut}>
                  Sign out
                </button>
              </li>
              <li>
                <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onSignOutEverywhere}>
                  Sign out everywhere
                </button>
              </li>
              <li>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPanel("change-password")}>
                  Change password
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    setOpen(false);
                    onOpenPrivacyNotice?.();
                  }}
                >
                  {PRIVACY_NOTICE_LINK_LABEL}
                </button>
              </li>
              <li>
                <button type="button" className="btn btn--ghost btn--sm" disabled title={COMING_SOON}>
                  Export my documents
                </button>
              </li>
              <li>
                <button type="button" className="btn btn--ghost btn--sm" disabled title={COMING_SOON}>
                  Delete account
                </button>
              </li>
            </ul>
          ) : (
            <ChangePasswordForm onDone={() => setPanel("menu")} />
          )}
        </div>
      )}
    </div>
  );
}

function ChangePasswordForm({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await submitChangePassword(current, next);
    setCurrent("");
    setNext("");
    setBusy(false);
    if (result.ok) setChanged(true);
    else setError(result.message);
  };

  if (changed) {
    return (
      <>
        <FormMessage kind="info">{PASSWORD_CHANGED_MESSAGE}</FormMessage>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDone}>
          Back
        </button>
      </>
    );
  }
  return (
    <form className="auth-form" method="post" onSubmit={(e) => void onSubmit(e)} aria-label="Change password">
      <Field label="Current password" type="password" value={current} onChange={setCurrent} autoComplete="current-password" disabled={busy} />
      <Field label="New password" type="password" value={next} onChange={setNext} autoComplete="new-password" hint={PASSWORD_HINT} disabled={busy} />
      {error && <FormMessage kind="error">{error}</FormMessage>}
      <div className="auth-form__row">
        <button type="submit" className="btn btn--sm" disabled={busy}>
          Change password
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDone} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Header account menu. Nothing unless hosted and signed in. */
export function AccountMenu() {
  const { showAccount } = useAccountView();
  const email = useStore(useAuthStore, (s) => s.email);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!showAccount || !email) return null;

  // A full page load afterwards, so no document, draft or chat of this account stays in memory.
  const leave = async (action: "signOut" | "signOutEverywhere") => {
    if (!prepareViewSwitch()) {
      setNotice(SIGN_OUT_BLOCKED_MESSAGE);
      return;
    }
    setBusy(true);
    setNotice(null);
    const result = await useAuthStore.getState()[action]();
    setBusy(false);
    if (result.ok) window.location.assign("/sign-in");
    else setNotice(result.error.message);
  };

  return (
    <AccountMenuView
      email={email}
      notice={notice}
      busy={busy}
      onSignOut={() => void leave("signOut")}
      onSignOutEverywhere={() => void leave("signOutEverywhere")}
      onOpenPrivacyNotice={() => useAiNoticeStore.getState().openReadOnly()}
    />
  );
}

export interface UnverifiedBannerViewProps {
  email: string | null;
}

/** The banner for a signed-in account whose email is not verified yet. */
export function UnverifiedBannerView({ email }: UnverifiedBannerViewProps) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const resend = async () => {
    if (!email || busy) return;
    setBusy(true);
    const result = await submitResend(email);
    setBusy(false);
    setNote(result.message);
  };
  const checkAgain = async () => {
    setBusy(true);
    await useAuthStore.getState().refresh();
    setBusy(false);
  };

  return (
    <div className="auth-banner" role="status">
      <span className="auth-banner__text">{UNVERIFIED_BANNER_TEXT}</span>
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy || !email} onClick={() => void resend()}>
        Resend verification email
      </button>
      <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void checkAgain()}>
        I have verified
      </button>
      {note && <span className="auth-banner__note">{note}</span>}
    </div>
  );
}

/** Banner slot for the shell: nothing unless hosted, signed in and unverified. */
export function UnverifiedBanner() {
  const { needsVerification } = useAccountView();
  const email = useStore(useAuthStore, (s) => s.email);
  return needsVerification ? <UnverifiedBannerView email={email} /> : null;
}
