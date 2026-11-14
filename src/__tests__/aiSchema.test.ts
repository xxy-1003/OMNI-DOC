/**
 * AI canonical-schema preservation tests.
 *
 * Tests the actual production functions extracted into aiPrompt.ts:
 *   - buildGenerationPrompt / buildEditPrompt  (prompt construction)
 *   - finalizeGeneratedDocument / finalizeEditedDocument  (response processing)
 *
 * These are pure, deterministic functions — no Gemini API call is involved.
 * The async Gemini integration lives in ai.ts and is not tested here.
 *
 * Tests requiring a real Gemini API request are documented in a separate
 * describe block at the end of the file but not executed (no API key).
 */

import { describe, it, expect } from "vitest";
import { OmniDocumentSchema } from "@shared/document";
import type { OmniDocument, ContentBlock, Relationship } from "@shared/document";

// Import the actual production functions — no mocks, no replicas.
import {
  buildGenerationPrompt,
  buildEditPrompt,
  finalizeGeneratedDocument,
  finalizeEditedDocument,
} from "../../server/src/services/aiPrompt";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeBlock(overrides: Partial<ContentBlock> = {}): ContentBlock {
  return { id: "b1", type: "paragraph", content: "text", ...overrides };
}

function makeDoc(overrides: Partial<OmniDocument> = {}): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "Test Document",
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks: [
      { id: "h1", type: "heading", content: "Main Heading", level: 2 },
      { id: "p1", type: "paragraph", content: "Some text." },
      { id: "l1", type: "list", content: ["item a", "item b"], ordered: true },
    ],
    relationships: [
      {
        id: "r1",
        sourceBlockId: "h1",
        targetBlockId: "p1",
        type: "parent-child" as const,
      },
    ],
    views: {},
    ...overrides,
  });
}

const NOW = "2026-11-14T12:00:00.000Z";

// ===========================================================================
// DETERMINISTIC UNIT TESTS — no Gemini API required
// ===========================================================================

// ---------------------------------------------------------------------------
// buildGenerationPrompt
// ---------------------------------------------------------------------------
describe("buildGenerationPrompt", () => {
  const prompt = buildGenerationPrompt("Create a doc about cats", NOW);

  it("includes the user's prompt", () => {
    expect(prompt).toContain("Create a doc about cats");
  });

  it("includes the timestamp in the example JSON", () => {
    expect(prompt).toContain(NOW);
  });

  it("example heading block includes level: 1", () => {
    expect(prompt).toContain('"level": 1');
  });

  it("example list block includes ordered: false", () => {
    expect(prompt).toContain('"ordered": false');
  });

  it("instructs Gemini to include level on headings", () => {
    expect(prompt).toContain("level");
    expect(prompt).toContain("heading");
  });

  it("instructs Gemini to include ordered on lists", () => {
    expect(prompt).toContain("ordered");
    expect(prompt).toContain("list");
  });

  it("instructs Gemini not to add level/ordered to non-applicable block types", () => {
    expect(prompt).toContain("Do not add");
    expect(prompt).toContain("paragraph");
    expect(prompt).toContain("table");
    expect(prompt).toContain("concept");
    expect(prompt).toContain("process");
    expect(prompt).toContain("decision");
  });

  it("lists all seven canonical block types", () => {
    for (const type of ["heading", "paragraph", "list", "table", "concept", "process", "decision"]) {
      expect(prompt).toContain(type);
    }
  });

  it("instructs valid content types", () => {
    expect(prompt).toContain("string");
    expect(prompt).toContain("array of strings");
    expect(prompt).toContain("object");
  });

  it("instructs all four relationship types", () => {
    for (const type of ["parent-child", "related", "next", "branch"]) {
      expect(prompt).toContain(type);
    }
  });

  it("instructs unique non-empty block IDs", () => {
    expect(prompt).toContain("unique non-empty ID");
  });

  it("instructs no Markdown fences", () => {
    expect(prompt).toContain("Markdown code fences");
  });

  it("returns a string (not undefined or null)", () => {
    expect(typeof prompt).toBe("string");
    expect(prompt.length).toBeGreaterThan(100);
  });
});

// ---------------------------------------------------------------------------
// buildEditPrompt
// ---------------------------------------------------------------------------
describe("buildEditPrompt", () => {
  const doc = makeDoc();
  const prompt = buildEditPrompt(doc, "Add a conclusion section");

  it("includes the user's instruction", () => {
    expect(prompt).toContain("Add a conclusion section");
  });

  it("includes the full document JSON with existing level", () => {
    expect(prompt).toContain('"level": 2');
  });

  it("includes the full document JSON with existing ordered", () => {
    expect(prompt).toContain('"ordered": true');
  });

  it("includes existing block IDs", () => {
    expect(prompt).toContain("h1");
    expect(prompt).toContain("p1");
    expect(prompt).toContain("l1");
  });

  it("includes existing relationships", () => {
    expect(prompt).toContain("r1");
    expect(prompt).toContain("parent-child");
  });

  it("instructs preserving the document's existing ID", () => {
    expect(prompt).toContain("Preserve the document's existing ID");
  });

  it("instructs preserving createdAt and schemaVersion", () => {
    expect(prompt).toContain("createdAt");
    expect(prompt).toContain("schemaVersion");
  });

  it("instructs keeping block IDs consistent for unchanged blocks", () => {
    expect(prompt).toContain("Keep block IDs consistent");
  });

  it("instructs preserving level on headings", () => {
    expect(prompt).toContain("Preserve");
    expect(prompt).toContain("level");
    expect(prompt).toContain("heading");
  });

  it("instructs preserving ordered on lists", () => {
    expect(prompt).toContain("ordered");
    expect(prompt).toContain("list");
  });

  it("instructs not to add these fields to other block types", () => {
    expect(prompt).toContain("Do not add");
  });

  it("instructs updating relationships when blocks change", () => {
    expect(prompt).toContain("Update relationships");
  });

  it("instructs no Markdown fences", () => {
    expect(prompt).toContain("Markdown code fences");
  });

  it("returns a string (not undefined or null)", () => {
    expect(typeof prompt).toBe("string");
    expect(prompt.length).toBeGreaterThan(100);
  });
});

// ---------------------------------------------------------------------------
// finalizeGeneratedDocument
// ---------------------------------------------------------------------------
describe("finalizeGeneratedDocument", () => {
  it("returns a document that passes schema validation", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [
        { id: "b1", type: "heading", content: "Title", level: 1 },
        { id: "b2", type: "paragraph", content: "Body" },
        { id: "b3", type: "list", content: ["x", "y"], ordered: true },
      ],
      relationships: [],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(() => OmniDocumentSchema.parse(result)).not.toThrow();
  });

  it("overrides the AI-generated id with a fresh UUID", () => {
    const aiOutput = {
      id: "ai-temp-id",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [{ id: "b1", type: "heading", content: "T" }],
      relationships: [],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(result.id).not.toBe("ai-temp-id");
    expect(result.id).toHaveLength(36);
  });

  it("overrides schemaVersion to 1", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 99,
      createdAt: "1999-01-01T00:00:00.000Z",
      updatedAt: "1999-01-01T00:00:00.000Z",
      blocks: [],
      relationships: [],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(result.schemaVersion).toBe(1);
  });

  it("overrides createdAt and updatedAt to the provided now", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "1999-01-01T00:00:00.000Z",
      updatedAt: "1999-01-01T00:00:00.000Z",
      blocks: [],
      relationships: [],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(result.createdAt).toBe(NOW);
    expect(result.updatedAt).toBe(NOW);
  });

  it("preserves level and ordered from AI output", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [
        { id: "h1", type: "heading", content: "Title", level: 3 },
        { id: "l1", type: "list", content: ["a", "b"], ordered: true },
      ],
      relationships: [],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(result.blocks[0].level).toBe(3);
    expect(result.blocks[1].ordered).toBe(true);
  });

  it("preserves blocks without level or ordered (backward compatible)", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [{ id: "h1", type: "heading", content: "T" }],
      relationships: [],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(result.blocks[0].level).toBeUndefined();
  });

  it("preserves relationships from AI output", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [
        { id: "h1", type: "heading", content: "T", level: 1 },
        { id: "p1", type: "paragraph", content: "B" },
      ],
      relationships: [
        { id: "r1", sourceBlockId: "h1", targetBlockId: "p1", type: "parent-child" },
      ],
      views: {},
    };

    const result = finalizeGeneratedDocument(aiOutput, NOW);
    expect(result.relationships).toHaveLength(1);
    expect(result.relationships[0].id).toBe("r1");
  });

  it("rejects AI output with invalid level value", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [{ id: "b1", type: "heading", content: "T", level: 5 }],
      relationships: [],
      views: {},
    };

    expect(() => finalizeGeneratedDocument(aiOutput, NOW)).toThrow();
  });

  it("rejects AI output with invalid block type", () => {
    const aiOutput = {
      id: "temp",
      title: "AI Doc",
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      blocks: [{ id: "b1", type: "invalid_type", content: "T" }],
      relationships: [],
      views: {},
    };

    expect(() => finalizeGeneratedDocument(aiOutput, NOW)).toThrow();
  });

  it("rejects AI output missing required document fields", () => {
    expect(() => finalizeGeneratedDocument({ title: "incomplete" }, NOW)).toThrow();
  });

  it("rejects non-object AI output", () => {
    expect(() => finalizeGeneratedDocument("not an object", NOW)).toThrow();
    expect(() => finalizeGeneratedDocument(null, NOW)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// finalizeEditedDocument
// ---------------------------------------------------------------------------
describe("finalizeEditedDocument", () => {
  it("preserves the original document id", () => {
    const original = makeDoc({ id: "original-id" });
    const aiOutput = { ...original, id: "ai-changed-id" };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.id).toBe("original-id");
  });

  it("preserves the original schemaVersion", () => {
    const original = makeDoc({ schemaVersion: 1 });
    const aiOutput = { ...original, schemaVersion: 99 };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.schemaVersion).toBe(1);
  });

  it("preserves the original createdAt", () => {
    const original = makeDoc({ createdAt: "2026-06-01T00:00:00.000Z" });
    const aiOutput = { ...original, createdAt: "1999-12-31T00:00:00.000Z" };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.createdAt).toBe("2026-06-01T00:00:00.000Z");
  });

  it("updates updatedAt to the provided now", () => {
    const original = makeDoc({ updatedAt: "2026-01-01T00:00:00.000Z" });
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.updatedAt).toBe(NOW);
  });

  it("preserves heading level when AI output includes it", () => {
    const original = makeDoc();
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.blocks.find((b) => b.id === "h1")?.level).toBe(2);
  });

  it("preserves ordered flag when AI output includes it", () => {
    const original = makeDoc();
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.blocks.find((b) => b.id === "l1")?.ordered).toBe(true);
  });

  it("preserves unordered (absent ordered) flag", () => {
    const original = makeDoc({
      blocks: [
        makeBlock({ id: "h1", type: "heading", content: "T", level: 1 }),
        makeBlock({ id: "l1", type: "list", content: ["a"] }),
      ],
    });
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.blocks.find((b) => b.id === "l1")?.ordered).toBeUndefined();
  });

  it("preserves relationships when AI output includes them", () => {
    const original = makeDoc();
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(result.relationships).toHaveLength(1);
    expect(result.relationships[0].id).toBe("r1");
    expect(result.relationships[0].sourceBlockId).toBe("h1");
    expect(result.relationships[0].targetBlockId).toBe("p1");
    expect(result.relationships[0].type).toBe("parent-child");
  });

  it("preserves existing block IDs when AI output includes them", () => {
    const original = makeDoc();
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    const ids = result.blocks.map((b) => b.id);
    expect(ids).toContain("h1");
    expect(ids).toContain("p1");
    expect(ids).toContain("l1");
  });

  it("returns a document that passes schema validation", () => {
    const original = makeDoc();
    const aiOutput = { ...original };

    const result = finalizeEditedDocument(original, aiOutput, NOW);
    expect(() => OmniDocumentSchema.parse(result)).not.toThrow();
  });

  it("accepts AI output with heading levels 1, 2, and 3", () => {
    for (const level of [1, 2, 3]) {
      const original = makeDoc();
      const aiOutput = { ...original, blocks: [makeBlock({ id: "h1", type: "heading", content: "T", level })] };

      const result = finalizeEditedDocument(original, aiOutput, NOW);
      expect(result.blocks[0].level).toBe(level);
    }
  });

  it("accepts AI output with ordered true and false", () => {
    for (const ordered of [true, false]) {
      const original = makeDoc();
      const aiOutput = { ...original, blocks: [makeBlock({ id: "l1", type: "list", content: ["a"], ordered })] };

      const result = finalizeEditedDocument(original, aiOutput, NOW);
      expect(result.blocks[0].ordered).toBe(ordered);
    }
  });

  it("rejects AI output with level outside 1-3", () => {
    const original = makeDoc();
    const aiOutput = { ...original, blocks: [makeBlock({ id: "h1", type: "heading", content: "T", level: 7 })] };

    expect(() => finalizeEditedDocument(original, aiOutput, NOW)).toThrow();
  });

  it("rejects AI output missing required document fields", () => {
    const original = makeDoc();
    expect(() => finalizeEditedDocument(original, { title: "incomplete" }, NOW)).toThrow();
  });

  it("rejects non-object AI output", () => {
    const original = makeDoc();
    expect(() => finalizeEditedDocument(original, "not an object", NOW)).toThrow();
    expect(() => finalizeEditedDocument(original, null, NOW)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Canonical schema — level and ordered validation
// ---------------------------------------------------------------------------
describe("canonical schema — level and ordered validation", () => {
  it("accepts level 1, 2, and 3 on heading blocks", () => {
    for (const level of [1, 2, 3]) {
      expect(() =>
        OmniDocumentSchema.parse(
          makeDoc({
            blocks: [makeBlock({ id: "h1", type: "heading", content: "T", level })],
          })
        )
      ).not.toThrow();
    }
  });

  it("rejects level 0", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [makeBlock({ id: "h1", type: "heading", content: "T", level: 0 })],
        })
      )
    ).toThrow();
  });

  it("rejects level 4", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [makeBlock({ id: "h1", type: "heading", content: "T", level: 4 })],
        })
      )
    ).toThrow();
  });

  it("accepts ordered true and false on list blocks", () => {
    for (const ordered of [true, false]) {
      expect(() =>
        OmniDocumentSchema.parse(
          makeDoc({
            blocks: [makeBlock({ id: "l1", type: "list", content: ["a"], ordered })],
          })
        )
      ).not.toThrow();
    }
  });

  it("accepts heading without level (backward compatible — defaults to 1 in the editor)", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [makeBlock({ id: "h1", type: "heading", content: "T" })],
        })
      )
    ).not.toThrow();
  });

  it("accepts list without ordered (backward compatible — defaults to bulleted)", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [makeBlock({ id: "l1", type: "list", content: ["a"] })],
        })
      )
    ).not.toThrow();
  });

  it("accepts level and ordered coexisting on the same document", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [
            makeBlock({ id: "h1", type: "heading", content: "T", level: 3 }),
            makeBlock({ id: "l1", type: "list", content: ["a", "b"], ordered: true }),
          ],
        })
      )
    ).not.toThrow();
  });

  it("rejects non-integer schemaVersion", () => {
    expect(() => OmniDocumentSchema.parse(makeDoc({ schemaVersion: 1.5 }))).toThrow();
  });

  it("rejects empty block id", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [makeBlock({ id: "", type: "paragraph", content: "T" })],
        })
      )
    ).toThrow();
  });

  it("accepts structurally valid relationships", () => {
    const rel: Relationship = {
      id: "r1",
      sourceBlockId: "h1",
      targetBlockId: "p1",
      type: "parent-child",
    };
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [
            makeBlock({ id: "h1", type: "heading", content: "T", level: 1 }),
            makeBlock({ id: "p1", type: "paragraph", content: "B" }),
          ],
          relationships: [rel],
        })
      )
    ).not.toThrow();
  });

  it("rejects invalid relationship type", () => {
    expect(() =>
      OmniDocumentSchema.parse(
        makeDoc({
          blocks: [
            makeBlock({ id: "h1", type: "heading", content: "T", level: 1 }),
            makeBlock({ id: "p1", type: "paragraph", content: "B" }),
          ],
          relationships: [
            {
              id: "r1",
              sourceBlockId: "h1",
              targetBlockId: "p1",
              type: "invalid-type" as Relationship["type"],
            },
          ],
        })
      )
    ).toThrow();
  });
});

// ===========================================================================
// TESTS REQUIRING A REAL GEMINI API REQUEST — not executed
// ===========================================================================
//
// The following behaviours can only be verified with a real Gemini API call
// (a valid GEMINI_API_KEY in server/.env and the server running):
//
// 1. Gemini actually produces level/ordered in generated documents.
// 2. Gemini actually preserves level/ordered during editing.
// 3. Gemini respects the "Do not add" instruction for non-applicable types.
// 4. Gemini returns valid JSON matching the schema.
// 5. The model name "gemini-3.5-flash-lite" is valid.
// 6. Error handling for API key rejection, rate limits, and network errors.
//
// These are NOT claimed as verified.  The deterministic tests above verify
// that the prompts contain the correct instructions and that the
// post-processing logic correctly handles AI output that includes or
// omits level/ordered.
