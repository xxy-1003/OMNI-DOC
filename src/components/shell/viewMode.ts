export const APP_MODES = ["text", "grid", "mindmap", "flowchart"] as const;

export type AppMode = (typeof APP_MODES)[number];

/** Returns the matching mode, or `text` for any other value (including removed modes). */
export function parseAppMode(value: unknown): AppMode {
  return typeof value === "string" && (APP_MODES as readonly string[]).includes(value)
    ? (value as AppMode)
    : "text";
}
