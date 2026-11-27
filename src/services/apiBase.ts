/**
 * Base URL of the API (T13.10, design 16.2).
 *
 * - VITE_API_URL set (sandbox launcher, dev, a split deployment): used as given.
 * - VITE_API_URL unset in a production build: "" so every call is the relative "/api/..." on the
 *   same origin as the page. The hosted SPA is served from the same origin as its API.
 * - VITE_API_URL unset in dev or test: http://localhost:3001, unchanged.
 */
export const DEV_API_URL = "http://localhost:3001";

export function resolveApiBase(configured: string | undefined, isProductionBuild: boolean): string {
  const trimmed = configured?.trim();
  if (trimmed) return trimmed;
  return isProductionBuild ? "" : DEV_API_URL;
}
