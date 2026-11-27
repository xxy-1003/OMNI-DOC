/**
 * The AI privacy notice as a dialog (T13.8, NR15.9).
 *
 *  - "gate": before the first AI request of an account in this browser (hosted mode). The user
 *    must acknowledge it to go on, or cancel (nothing is sent).
 *  - "readonly": opened afterwards from the account menu or the chat dock. Close only.
 */
import { useEffect, useRef } from "react";
import { useStore } from "zustand";

import { useAiNoticeStore } from "../../store/aiNoticeStore";
import {
  PRIVACY_ACCEPT_LABEL,
  PRIVACY_CANCEL_LABEL,
  PRIVACY_CLOSE_LABEL,
  PRIVACY_NOTICE_SHORT,
  PRIVACY_NOTICE_TEXT,
  PRIVACY_NOTICE_TITLE,
  TERMS_LINK_LABEL,
  TERMS_URL,
} from "./privacyNotice";
import "./auth.css";

export interface PrivacyNoticeDialogProps {
  mode: "gate" | "readonly";
  onAccept?: () => void;
  onClose: () => void;
}

export function PrivacyNoticeDialog({ mode, onAccept, onClose }: PrivacyNoticeDialogProps) {
  const primaryRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    primaryRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.document.addEventListener("keydown", onKeyDown);
    return () => window.document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const gate = mode === "gate";
  return (
    <div className="notice-dialog__backdrop">
      <div className="notice-dialog" role="dialog" aria-modal="true" aria-labelledby="notice-dialog-title">
        <h2 className="notice-dialog__title" id="notice-dialog-title">
          {PRIVACY_NOTICE_TITLE}
        </h2>
        <p className="notice-dialog__text">{gate ? PRIVACY_NOTICE_SHORT : PRIVACY_NOTICE_TEXT}</p>
        <p className="notice-dialog__links">
          {gate && (
            <>
              <a href="/privacy" target="_blank" rel="noopener noreferrer">
                Read the full notice
              </a>{" "}
            </>
          )}
          <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">
            {TERMS_LINK_LABEL}
          </a>
        </p>
        <div className="notice-dialog__actions">
          {gate ? (
            <>
              <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
                {PRIVACY_CANCEL_LABEL}
              </button>
              <button type="button" className="btn btn--sm" ref={primaryRef} onClick={onAccept}>
                {PRIVACY_ACCEPT_LABEL}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn--sm" ref={primaryRef} onClick={onClose}>
              {PRIVACY_CLOSE_LABEL}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Mounted once in the app shell. Draws nothing unless the gate or a menu item opened the notice. */
export function PrivacyNoticeHost() {
  const dialog = useStore(useAiNoticeStore, (s) => s.dialog);
  const accept = useStore(useAiNoticeStore, (s) => s.accept);
  const dismiss = useStore(useAiNoticeStore, (s) => s.dismiss);
  if (dialog === null) return null;
  return <PrivacyNoticeDialog mode={dialog} onAccept={accept} onClose={dismiss} />;
}
