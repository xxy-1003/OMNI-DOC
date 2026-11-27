import type { LinkStatus } from "../../core/views/linkStatus";
import { sourceBadgeLabel } from "./linkBadge";

/** A small HTML badge ("source changed", "source unclear", "source missing"). Renders nothing for other statuses. */
export function LinkStatusBadge({ status }: { status: LinkStatus }) {
  const label = sourceBadgeLabel(status);
  if (!label) return null;
  return (
    <span className={`link-badge link-badge--${status}`} data-link-status={status}>
      {label}
    </span>
  );
}

/** The badge for an SVG node (Mind Map, Flowchart). Renders nothing for other statuses. */
export function SvgLinkBadge({ status, x, y }: { status: LinkStatus; x: number; y: number }) {
  const label = sourceBadgeLabel(status);
  if (!label) return null;
  return (
    <text x={x} y={y} className={`link-badge-svg link-badge-svg--${status}`} data-link-status={status}>
      {label}
    </text>
  );
}
