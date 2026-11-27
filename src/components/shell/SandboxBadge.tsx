import type { BackendInfo } from "../../services/api";
import { describeBackend } from "./backendInfo";

/**
 * Shown in the header only when the connected backend reports sandbox mode.
 * It makes it visible which server (and port) the frontend is using.
 */
export function SandboxBadge({ info }: { info: BackendInfo | null }) {
  const label = describeBackend(info);
  if (label === null) return null;
  return (
    <span
      className="sandbox-badge"
      role="status"
      title="Connected to the sandbox server. Your real documents are not in use."
    >
      {label}
    </span>
  );
}
