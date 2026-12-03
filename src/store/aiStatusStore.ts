/**
 * Whether AI is available (design 16.5, 16.12; NR15.14, NR15.15).
 *
 * Checked on demand: when a chat or Extract panel appears, and when the window regains focus.
 * Checks are at least 60 seconds apart and never overlap, so there is no polling loop. A failed
 * AI call that carries a failure code updates the state directly, without a network call.
 * Only "AI can be used" and "try soon / try later" are known here: no counts, limits or model.
 */
import { useEffect } from "react";
import { create, useStore } from "zustand";
import type { StoreApi } from "zustand";

import { getAiStatus, type AiStatusResult } from "../services/api";
import { useAccountView } from "./authStore";

/** Shown beside the disabled AI controls while the account's email is not verified (NR15.25). */
export const VERIFY_EMAIL_FOR_AI_MESSAGE = "Verify your email to use AI";

export const AI_STATUS_MIN_INTERVAL_MS = 60_000;

export type TryAgain = "soon" | "later";

/** Fixed friendly wording, used when the server sent no message. No numbers, limits or model. */
export const FRIENDLY_DEFAULTS = {
  "ai-unavailable-soon": "AI is taking a short break. Try again in a few minutes. Everything else still works.",
  "ai-unavailable-later":
    "AI is resting for now and will be back later. You can keep writing, and Extract still works.",
  "ai-too-large": "This document is a bit long for AI to read in one go. Extract still works on any size.",
  "ai-busy": "AI is busy right now. Please try again in a moment.",
  "ai-misconfigured": "AI isn't set up correctly right now. Please let the site owner know. Writing, editing and Extract still work.",
} as const;

export type AiFailureCode = keyof typeof FRIENDLY_DEFAULTS;

export const AI_GENERIC_FAILURE = "The assistant could not complete that request. Nothing was changed.";

export function isAiFailureCode(code: unknown): code is AiFailureCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(FRIENDLY_DEFAULTS, code);
}

/** The message for an AI failure: the server's own message when present, else the fixed wording. */
export function friendlyFailureMessage(code: unknown, serverMessage?: unknown): string {
  if (typeof serverMessage === "string" && serverMessage.trim()) return serverMessage;
  return isAiFailureCode(code) ? FRIENDLY_DEFAULTS[code] : AI_GENERIC_FAILURE;
}

/** The message to show beside a disabled AI control. */
export function unavailableMessage(tryAgain: TryAgain | null): string {
  return tryAgain === "later" ? FRIENDLY_DEFAULTS["ai-unavailable-later"] : FRIENDLY_DEFAULTS["ai-unavailable-soon"];
}

export interface AiStatusState {
  /** "unknown" (not checked, or the check failed) keeps AI controls enabled. */
  status: "unknown" | "available" | "unavailable";
  tryAgain: TryAgain | null;
  lastCheckedAt: number | null;
  inFlight: boolean;
  /** Checks the server, unless a check ran in the last 60 seconds or one is running. Returns whether it asked. */
  refresh: () => Promise<boolean>;
  /** Records an AI failure that carried a failure code. No network call. */
  noteFailure: (code: unknown) => void;
}

export interface AiStatusDeps {
  getStatus: () => Promise<AiStatusResult>;
  now: () => number;
  minIntervalMs: number;
}

export function createAiStatusStore(deps: AiStatusDeps): StoreApi<AiStatusState> {
  return create<AiStatusState>((set, get) => ({
    status: "unknown",
    tryAgain: null,
    lastCheckedAt: null,
    inFlight: false,

    refresh: async () => {
      const { inFlight, lastCheckedAt } = get();
      const now = deps.now();
      if (inFlight) return false;
      if (lastCheckedAt !== null && now - lastCheckedAt < deps.minIntervalMs) return false;
      set({ inFlight: true, lastCheckedAt: now });
      let result: AiStatusResult;
      try {
        result = await deps.getStatus();
      } catch {
        result = { state: "unknown" };
      }
      if (result.state === "available") set({ status: "available", tryAgain: null, inFlight: false });
      else if (result.state === "unavailable") {
        set({ status: "unavailable", tryAgain: result.tryAgain, inFlight: false });
      } else set({ status: "unknown", tryAgain: null, inFlight: false });
      return true;
    },

    noteFailure: (code) => {
      if (code === "ai-unavailable-soon") {
        set({ status: "unavailable", tryAgain: "soon", lastCheckedAt: deps.now() });
      } else if (code === "ai-unavailable-later" || code === "ai-misconfigured") {
        // Rejected credentials will not fix themselves in a few minutes: AI stays off until the next check.
        set({ status: "unavailable", tryAgain: "later", lastCheckedAt: deps.now() });
      }
      // too-large and busy concern one request, not whether AI is available.
    },
  }));
}

export const useAiStatusStore = createAiStatusStore({
  getStatus: () => getAiStatus(),
  now: () => Date.now(),
  minIntervalMs: AI_STATUS_MIN_INTERVAL_MS,
});

export interface AiAvailability {
  /** False only when the server said AI is unavailable. Unknown counts as available. */
  available: boolean;
  tryAgain: TryAgain | null;
  /** The friendly note to show beside a disabled AI control, or null. */
  message: string | null;
}

/** Reads the status, and checks it once when the component appears and when the window regains focus. */
export function useAiAvailability(): AiAvailability {
  const status = useStore(useAiStatusStore, (s) => s.status);
  const tryAgain = useStore(useAiStatusStore, (s) => s.tryAgain);

  useEffect(() => {
    void useAiStatusStore.getState().refresh();
    const onFocus = () => void useAiStatusStore.getState().refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // Hosted and signed in with an unverified email: AI stays off, with its own explanation.
  const needsVerification = useAccountView().needsVerification;
  if (needsVerification) return { available: false, tryAgain: null, message: VERIFY_EMAIL_FOR_AI_MESSAGE };

  const available = status !== "unavailable";
  return { available, tryAgain, message: available ? null : unavailableMessage(tryAgain) };
}
