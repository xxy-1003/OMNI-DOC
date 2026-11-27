/**
 * Phase 2: pure helpers behind New Document, the documents list and the history menu.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOCUMENT_TITLE,
  describeVersion,
  formatSavedAt,
  isSavedDocument,
  normalizeNewTitle,
  sortByRecent,
} from "../components/shell/documentList";

describe("normalizeNewTitle", () => {
  it("trims the title the user typed", () => {
    expect(normalizeNewTitle("  Weekly notes  ")).toBe("Weekly notes");
  });
  it("falls back to the default for blank input", () => {
    expect(DEFAULT_DOCUMENT_TITLE).toBe("Untitled document");
    expect(normalizeNewTitle("")).toBe("Untitled document");
    expect(normalizeNewTitle("   \t ")).toBe("Untitled document");
  });
  it("keeps inner spaces and punctuation", () => {
    expect(normalizeNewTitle("Q3 plan: v2 (draft)")).toBe("Q3 plan: v2 (draft)");
  });
});

describe("sortByRecent", () => {
  const doc = (title: string, updatedAt: string) => ({ title, updatedAt });
  it("puts the most recently updated first and does not change the input", () => {
    const input = [doc("old", "2026-01-01T00:00:00.000Z"), doc("new", "2026-03-01T00:00:00.000Z"), doc("mid", "2026-02-01T00:00:00.000Z")];
    const copy = [...input];
    expect(sortByRecent(input).map((d) => d.title)).toEqual(["new", "mid", "old"]);
    expect(input).toEqual(copy);
  });
  it("orders equal times by title, and survives an invalid date", () => {
    const same = "2026-01-01T00:00:00.000Z";
    expect(sortByRecent([doc("b", same), doc("a", same)]).map((d) => d.title)).toEqual(["a", "b"]);
    expect(() => sortByRecent([doc("x", "not a date"), doc("y", same)])).not.toThrow();
  });
});

describe("isSavedDocument", () => {
  it("is true only when the open document is in the stored list", () => {
    expect(isSavedDocument([{ id: "a" }, { id: "b" }], { id: "b" })).toBe(true);
    expect(isSavedDocument([{ id: "a" }], { id: "new" })).toBe(false);
    expect(isSavedDocument([], { id: "a" })).toBe(false);
  });
});

describe("history labels", () => {
  it("formats a valid time and passes through an invalid one", () => {
    const text = formatSavedAt("2026-11-22T10:15:30.000Z", "en-US");
    expect(text).toMatch(/2026/);
    expect(text).toMatch(/Nov/);
    expect(formatSavedAt("garbage")).toBe("garbage");
  });

  it("describes a version by title and block count", () => {
    expect(describeVersion({ versionId: "v", savedAt: "x", title: "Plan", blockCount: 3 })).toEqual({ title: "Plan", detail: "3 blocks" });
    expect(describeVersion({ versionId: "v", savedAt: "x", title: "Plan", blockCount: 1 }).detail).toBe("1 block");
    expect(describeVersion({ versionId: "v", savedAt: "x", title: "Plan", blockCount: 0 }).detail).toBe("0 blocks");
  });

  it("marks an unreadable snapshot instead of hiding it", () => {
    expect(describeVersion({ versionId: "v", savedAt: "x", title: null, blockCount: null })).toEqual({
      title: "(unreadable version)",
      detail: "content unavailable",
    });
  });
});
