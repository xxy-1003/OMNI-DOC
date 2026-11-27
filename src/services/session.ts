/**
 * Shared session facts for the API client (T13.22, design 16.3.7).
 *
 * - Hosted flag: only a hosted server uses cookies and an origin allow-list with credentials.
 *   Local and sandbox servers answer with the open `cors()` (`Access-Control-Allow-Origin: *`),
 *   and a browser REFUSES a credentialed request to such a server. So `credentials: "include"`
 *   is switched on only once the server has been detected as hosted. Local mode is unchanged.
 * - Unauthorized handler: one place that hears about any 401 from the document or AI API.
 *
 * No cookie, token or password is stored here or anywhere in the browser storage.
 */
let hosted = false;
let unauthorizedHandler: (() => void) | null = null;

export function setHostedSession(value: boolean): void {
  hosted = value;
}

export function isHostedSession(): boolean {
  return hosted;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function notifyUnauthorized(): void {
  unauthorizedHandler?.();
}
