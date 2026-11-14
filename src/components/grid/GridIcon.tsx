const PATHS = {
  up: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  down: "M8 3v10M3.5 8.5 8 13l4.5-4.5",
  close: "M4 4l8 8M12 4l-8 8",
  plus: "M8 3v10M3 8h10",
  expanded: "M4 6l4 4 4-4",
  collapsed: "M6 4l4 4-4 4",
} as const;

/** Font-independent stroke icon (glyphs like ↑ may be missing from fonts). */
export function GridIcon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="grid-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
