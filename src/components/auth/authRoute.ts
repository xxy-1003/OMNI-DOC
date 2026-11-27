/**
 * The smallest path switch for the account pages (no router dependency). Only these five paths
 * are account pages; every other path is the normal app. Pure parsing plus a tiny navigation helper.
 */
import { useSyncExternalStore } from "react";

export type AuthRoute = "sign-in" | "sign-up" | "forgot-password" | "reset-password" | "verify-email" | "privacy";

const ROUTES: Record<string, AuthRoute> = {
  "/sign-in": "sign-in",
  "/sign-up": "sign-up",
  "/forgot-password": "forgot-password",
  "/reset-password": "reset-password",
  "/verify-email": "verify-email",
  "/privacy": "privacy",
};

/** Matches the path exactly, ignoring one trailing slash. Unknown paths give null. */
export function parseAuthRoute(pathname: string): AuthRoute | null {
  const clean = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return Object.prototype.hasOwnProperty.call(ROUTES, clean) ? ROUTES[clean]! : null;
}

/** Routes that open from an email link and work whether or not the user is signed in. */
export const LINK_ROUTES: readonly AuthRoute[] = ["verify-email", "reset-password", "forgot-password", "privacy"];

/** Which account screen to show, or null for the normal app. Pure. Local and unknown servers never get one. */
export function chooseScreen(p: {
  mode: "local" | "hosted" | "unknown";
  status: "loading" | "signedOut" | "signedIn";
  pathname: string;
}): AuthRoute | "loading" | null {
  if (p.status === "loading") return "loading";
  if (p.mode !== "hosted") return null;
  const route = parseAuthRoute(p.pathname);
  if (route && LINK_ROUTES.includes(route)) return route;
  if (p.status === "signedIn") return null;
  return route ?? "sign-in";
}

export function pathOf(route: AuthRoute): string {
  return `/${route}`;
}

/** The value of one query parameter, or "" when absent. */
export function readQueryParam(search: string, name: string): string {
  return new URLSearchParams(search).get(name) ?? "";
}

const NAV_EVENT = "omni:navigate";

/** Moves to a path without reloading the page. */
export function navigate(path: string, replace = false): void {
  if (replace) window.history.replaceState({}, "", path);
  else window.history.pushState({}, "", path);
  window.dispatchEvent(new Event(NAV_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener(NAV_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(NAV_EVENT, onChange);
  };
}

/** The current location pathname. */
export function usePathname(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.pathname,
    () => "/",
  );
}
