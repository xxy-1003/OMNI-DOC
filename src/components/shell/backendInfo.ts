import { useEffect, useState } from "react";
import { checkBackendHealth, type BackendInfo } from "../../services/api";

/** Text for the header badge, or null when the connected server is not a sandbox. */
export function describeBackend(info: BackendInfo | null): string | null {
  if (!info?.sandbox) return null;
  return typeof info.port === "number" ? `SANDBOX :${info.port}` : "SANDBOX";
}

/**
 * Asks the connected backend what it is (once, on mount), so the header can
 * show which server the frontend is using. A failed request leaves `info`
 * null; the rest of the app reports connection problems as before.
 */
export function useBackendInfo(): BackendInfo | null {
  const [info, setInfo] = useState<BackendInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    checkBackendHealth()
      .then((result) => {
        if (!cancelled) setInfo(result);
      })
      .catch(() => {
        if (!cancelled) setInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return info;
}
