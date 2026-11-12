import { describe, it, expect } from "vitest";
import { parseCommand } from "../components/repl/replParser";

describe("replParser", () => {
  describe("connect label with spaces", () => {
    it('parses label="Yes proceed" preserving the space', () => {
      const result = parseCommand('connect a b type=branch label="Yes proceed"');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.command.cmd).toBe("connect");
      if (result.command.cmd !== "connect") return;
      expect(result.command.label).toBe("Yes proceed");
      expect(result.command.relType).toBe("branch");
      expect(result.command.sourceId).toBe("a");
      expect(result.command.targetId).toBe("b");
    });

    it("parses label with escaped inner quotes", () => {
      const result = parseCommand('connect a b type=branch label="Escaped \\"quote\\" here"');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      if (result.command.cmd !== "connect") return;
      expect(result.command.label).toBe('Escaped "quote" here');
    });
  });

  describe("unclosed quotes", () => {
    it("returns an error for unclosed quote in label", () => {
      const result = parseCommand('connect a b label="unclosed');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.message.toLowerCase()).toContain("unclosed");
    });

    it("returns an error for unclosed quote in content", () => {
      const result = parseCommand('add concept "unclosed content');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.message.toLowerCase()).toContain("unclosed");
    });
  });

  describe("unknown relationship type", () => {
    it("returns error for invalid type=", () => {
      const result = parseCommand("connect a b type=invalid");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.message).toContain("invalid");
    });
  });

  describe("connect without label", () => {
    it("produces undefined label when not provided", () => {
      const result = parseCommand("connect a b type=related");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      if (result.command.cmd !== "connect") return;
      expect(result.command.label).toBeUndefined();
    });
  });

  describe("add with multi-word quoted content", () => {
    it("parses quoted content preserving spaces", () => {
      const result = parseCommand('add concept "multi word content"');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      if (result.command.cmd !== "add") return;
      expect(result.command.content).toBe("multi word content");
      expect(result.command.blockType).toBe("concept");
    });
  });

  describe("search", () => {
    it("joins multiple tokens for query", () => {
      const result = parseCommand("search multi word");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      if (result.command.cmd !== "search") return;
      expect(result.command.query).toBe("multi word");
    });
  });

  describe("update with no content", () => {
    it("returns error when content is missing", () => {
      const result = parseCommand("update abc123");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.message).toContain("Usage");
    });
  });

  describe("list", () => {
    it("returns error for unknown list target", () => {
      const result = parseCommand("list xyz");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.message).toContain("Usage");
    });

    it("parses list blocks successfully", () => {
      const result = parseCommand("list blocks");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.command.cmd).toBe("list");
      if (result.command.cmd !== "list") return;
      expect(result.command.target).toBe("blocks");
    });

    it("parses list relationships successfully", () => {
      const result = parseCommand("list relationships");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.command.cmd).toBe("list");
      if (result.command.cmd !== "list") return;
      expect(result.command.target).toBe("relationships");
    });
  });
});


it.each([
  "connect a b typo=branch",
  "connect a b branch",
  "connect a b type=",
  "connect a b label=",
  "connect a b type=next type=branch",
  'connect a b label="Yes" unexpected',
])("rejects malformed or duplicate options: %s", (input) => {
  expect(parseCommand(input).ok).toBe(false);
});
