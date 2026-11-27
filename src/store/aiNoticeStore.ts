/**
 * First-AI-use gate for the AI privacy notice (T13.8, NR15.9, design 16.7).
 *
 * Hosted mode only: before the first AI request of an account in this browser, the user must
 * acknowledge the notice. Local, sandbox and unidentified servers never see a dialog and every
 * request goes straight through, exactly as before. The acknowledgement is a UX record (see
 * services/noticeAck.ts); the server does not enforce it.
 *
 * Every client-side AI entry point calls `ensureAiNotice()` BEFORE it creates a message, sets a
 * pending state or calls the API: the chat store (send, retry, explicit update, and so
 * "Improve with AI"), and the document store (legacy generate and edit).
 */
import { create } from "zustand";

import { PRIVACY_NOTICE_VERSION } from "../components/auth/privacyNotice";
import { readAck, shouldShowNotice, writeAck } from "../services/noticeAck";
import { useAuthStore, type AuthState } from "./authStore";

export type NoticeDialog = null | "gate" | "readonly";

export interface AiNoticeState {
  dialog: NoticeDialog;
  /** The user acknowledged the dialog opened by the gate. */
  accept: () => void;
  /** The user closed the dialog. Cancels a pending gate (the request is not sent). */
  dismiss: () => void;
  /** Opens the notice read-only (account menu, chat dock link). */
  openReadOnly: () => void;
}

type AuthSlice = Pick<AuthState, "mode" | "status" | "email">;

/** Pure: does an AI request of this auth state need the notice first? Hosted and signed in only. */
export function needsNoticeBeforeAi(auth: AuthSlice, version: string = PRIVACY_NOTICE_VERSION): boolean {
  if (auth.mode !== "hosted" || auth.status !== "signedIn") return false;
  // A signed-in state always carries an email (authStore sets them together). Without one there is
  // nobody to record an acknowledgement for, and the server refuses the request anyway.
  if (!auth.email) return false;
  return shouldShowNotice(auth.email, version, readAck(auth.email));
}

let waiting: { email: string; promise: Promise<boolean>; settle: (ok: boolean) => void } | null = null;

export const useAiNoticeStore = create<AiNoticeState>((set, get) => ({
  dialog: null,

  accept: () => {
    if (get().dialog === "gate" && waiting) {
      writeAck(waiting.email, PRIVACY_NOTICE_VERSION);
      const done = waiting;
      waiting = null;
      set({ dialog: null });
      done.settle(true);
      return;
    }
    set({ dialog: null });
  },

  dismiss: () => {
    const done = waiting;
    waiting = null;
    set({ dialog: null });
    done?.settle(false);
  },

  openReadOnly: () => {
    if (get().dialog === "gate") return; // a request is waiting on the dialog
    set({ dialog: "readonly" });
  },
}));

/**
 * `true` (synchronously) when the request may go ahead now, otherwise a promise that resolves
 * true after the user acknowledges the notice, or false when they cancel. Callers must not send
 * anything unless the answer is true. Concurrent callers share one dialog.
 */
export function ensureAiNotice(): true | Promise<boolean> {
  const auth = useAuthStore.getState();
  if (!needsNoticeBeforeAi(auth)) return true;
  const email = auth.email as string; // needsNoticeBeforeAi is false without an email
  if (waiting && waiting.email === email) return waiting.promise;
  let settle: (ok: boolean) => void = () => undefined;
  const promise = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  waiting = { email, promise, settle };
  useAiNoticeStore.setState({ dialog: "gate" });
  return promise;
}
