import { describe, it, expect } from "vitest";
import { resolveId } from "../components/shared/blockUtils";

interface Item {
  id: string;
}

function items(...ids: string[]): Item[] {
  return ids.map((id) => ({ id }));
}

describe("resolveId", () => {
  describe("exact match", () => {
    it("returns exact ID even when a prefix also matches multiple items", () => {
      const list = items("abc123", "abc456", "abc789");
      // "abc123" is an exact match — should succeed even though "abc" would be ambiguous
      const result = resolveId(list, "abc123", "Block");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.id).toBe("abc123");
    });

    it("resolves full UUIDs exactly", () => {
      const id = "550e8400-e29b-41d4-a716-446655440000";
      const list = items(id);
      const result = resolveId(list, id, "Block");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.id).toBe(id);
    });
  });

  describe("unique prefix", () => {
    it("resolves a unique prefix to the full ID", () => {
      const list = items("aaaa-1111", "bbbb-2222", "cccc-3333");
      const result = resolveId(list, "aaaa", "Block");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.id).toBe("aaaa-1111");
    });

    it("resolves an 8-character prefix uniquely", () => {
      const list = items("deadbeef-cafe-0000", "deadbeef-cafe-1111");
      const result = resolveId(list, "deadbeef-cafe-0", "Block");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.id).toBe("deadbeef-cafe-0000");
    });
  });

  describe("ambiguous prefix", () => {
    it("returns an error listing the matched IDs", () => {
      const list = items("abc123", "abc456");
      const result = resolveId(list, "abc", "Block");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain("ambiguous");
      expect(result.error).toContain("2");
    });

    it("includes matched ID prefixes in the error message", () => {
      const list = items("xyz-aaa", "xyz-bbb", "xyz-ccc");
      const result = resolveId(list, "xyz", "Block");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain("xyz-aaa".slice(0, 12));
    });
  });

  describe("no match", () => {
    it("returns an error when nothing matches", () => {
      const list = items("aaaa-1111", "bbbb-2222");
      const result = resolveId(list, "zzzz", "Block");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain("zzzz");
      expect(result.error.toLowerCase()).toContain("not found");
    });
  });

  describe("empty input", () => {
    it("returns an error for empty input", () => {
      const list = items("aaaa-1111");
      const result = resolveId(list, "", "Block");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.toLowerCase()).toContain("cannot be empty");
    });
  });

  describe("empty list", () => {
    it("returns not found for an empty list", () => {
      const result = resolveId([], "abc", "Relationship");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.toLowerCase()).toContain("not found");
    });
  });
});
