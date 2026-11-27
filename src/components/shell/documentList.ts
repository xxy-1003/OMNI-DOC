import type { OmniDocument } from "../../core/document";
import type { DocumentVersion } from "../../services/api";

export const DEFAULT_DOCUMENT_TITLE = "Untitled document";

/** The title to create a document with: trimmed, or the default when blank. */
export function normalizeNewTitle(input: string): string {
  const title = input.trim();
  return title === "" ? DEFAULT_DOCUMENT_TITLE : title;
}

/** Documents, most recently updated first. Returns a new array. */
export function sortByRecent<T extends Pick<OmniDocument, "updatedAt" | "title">>(documents: readonly T[]): T[] {
  return [...documents].sort((a, b) => {
    const byTime = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (Number.isFinite(byTime) && byTime !== 0) return byTime;
    return a.title.localeCompare(b.title);
  });
}

/** True when the open document exists on the server (documents list contains it). */
export function isSavedDocument(
  documents: readonly Pick<OmniDocument, "id">[],
  current: Pick<OmniDocument, "id">
): boolean {
  return documents.some((d) => d.id === current.id);
}

/** Readable local date and time for a snapshot. Falls back to the raw text for an invalid date. */
export function formatSavedAt(iso: string, locale?: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  return new Date(time).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" });
}

/** One line describing what a snapshot contains. */
export function describeVersion(version: DocumentVersion): { title: string; detail: string } {
  const title = version.title && version.title.trim() ? version.title : "(unreadable version)";
  const detail =
    version.blockCount === null
      ? "content unavailable"
      : `${version.blockCount} block${version.blockCount === 1 ? "" : "s"}`;
  return { title, detail };
}
