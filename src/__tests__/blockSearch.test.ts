import { describe, it, expect } from "vitest";
import { blockSearchText, blockLabel } from "../components/shared/blockUtils";
import type { ContentBlock } from "../core/document";

function makeBlock(
  type: ContentBlock["type"],
  content: ContentBlock["content"]
): ContentBlock {
  return { id: "test-id", type, content };
}

describe("blockSearchText", () => {
  describe("string blocks", () => {
    it("returns the full content without truncation", () => {
      const longContent = "a".repeat(200);
      const block = makeBlock("paragraph", longContent);
      expect(blockSearchText(block)).toBe(longContent);
      // blockLabel truncates — confirm the difference
      expect(blockLabel(block).length).toBeLessThan(longContent.length);
    });
  });

  describe("list blocks", () => {
    it("returns all 5 items joined by newline", () => {
      const items = ["alpha", "beta", "gamma", "delta", "epsilon"];
      const block = makeBlock("list", items);
      const text = blockSearchText(block);
      for (const item of items) {
        expect(text).toContain(item);
      }
      // blockLabel only shows first 2
      const label = blockLabel(block);
      expect(label).not.toContain("delta");
      expect(label).not.toContain("epsilon");
    });

    it("joins items with newline", () => {
      const items = ["one", "two", "three"];
      const block = makeBlock("list", items);
      expect(blockSearchText(block)).toBe("one\ntwo\nthree");
    });
  });

  describe("table/record blocks", () => {
    it("returns all leaf string values recursively", () => {
      const content = {
        name: "Alice",
        address: {
          city: "Wonderland",
          zip: "12345",
        },
        tags: ["curious", "adventurous"],
      };
      const block = makeBlock("table", content);
      const text = blockSearchText(block);
      expect(text).toContain("Alice");
      expect(text).toContain("Wonderland");
      expect(text).toContain("12345");
      expect(text).toContain("curious");
      expect(text).toContain("adventurous");
    });

    it("returns number values as strings", () => {
      const block = makeBlock("table", { count: 42, active: true });
      const text = blockSearchText(block);
      expect(text).toContain("42");
      expect(text).toContain("true");
    });

    it("returns empty string for empty table", () => {
      const block = makeBlock("table", {});
      expect(blockSearchText(block)).toBe("");
    });
  });

  describe("search finds item 5 of 5-item list", () => {
    it("blockSearchText finds 5th item that blockLabel omits", () => {
      const items = ["alpha", "beta", "gamma", "delta", "epsilon"];
      const block = makeBlock("list", items);

      // blockLabel truncates to 2 — 5th item not found via label
      expect(blockLabel(block).toLowerCase()).not.toContain("epsilon");

      // blockSearchText searches full content
      const q = "epsilon";
      expect(blockSearchText(block).toLowerCase()).toContain(q);
    });
  });
});


it("searches objects and nested arrays inside table rows without modifying them", () => {
  const content = { rows: [{ name: "hidden_keyword", values: [["deep", { count: 7, active: false }]] }], missing: null };
  const before = JSON.stringify(content);
  const text = blockSearchText(makeBlock("table", content));
  for (const value of ["hidden_keyword", "deep", "7", "false"]) expect(text).toContain(value);
  expect(text).not.toContain("[object Object]");
  expect(JSON.stringify(content)).toBe(before);
});
