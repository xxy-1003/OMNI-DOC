/**
 * Phase 0 (T0.4): the hand-written sandbox fixtures.
 * They must be valid documents and must not reuse the protected document ids.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OmniDocumentSchema } from "@shared/document";
import { isCanonicalTable } from "../core/document/tableUtils";
import { PROTECTED_IDS, containsProtectedId } from "../../scripts/sandbox.mjs";

const dir = path.resolve(__dirname, "..", "..", "fixtures", "sandbox");
const names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
const load = (name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8")) as unknown;

describe("sandbox fixtures", () => {
  it("has the six planned fixtures and the unknown-fields fixture (T4.11)", () => {
    expect(names).toEqual([
      "ai-education.json",
      "cybersecurity.json",
      "damaged-conversion.json",
      "empty.json",
      "legacy-list-string.json",
      "unknown-fields.json",
      "with-table.json",
    ]);
  });

  it.each(names)("%s is a valid Omni document", (name) => {
    const result = OmniDocumentSchema.safeParse(load(name));
    expect(result.success).toBe(true);
  });

  it("uses unique placeholder ids and never a protected id", () => {
    const ids = names.map((n) => (load(n) as { id: string }).id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const name of names) {
      expect(containsProtectedId(readFileSync(path.join(dir, name), "utf8"))).toBeNull();
    }
    expect(PROTECTED_IDS).toHaveLength(2);
  });

  it("keeps referential integrity of relationships and positions", () => {
    for (const name of names) {
      const doc = OmniDocumentSchema.parse(load(name));
      const blockIds = new Set(doc.blocks.map((b) => b.id));
      expect(blockIds.size).toBe(doc.blocks.length);
      for (const r of doc.relationships) {
        expect(blockIds.has(r.sourceBlockId)).toBe(true);
        expect(blockIds.has(r.targetBlockId)).toBe(true);
      }
      for (const view of [doc.views.mindMap, doc.views.flowchart]) {
        for (const id of Object.keys(view?.nodePositions ?? {})) expect(blockIds.has(id)).toBe(true);
      }
    }
  });

  it("covers the shapes the later phases need", () => {
    const byName = (n: string) => OmniDocumentSchema.parse(load(n));

    const education = byName("ai-education.json");
    expect(education.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "heading", "list", "heading", "paragraph"]);

    const cyber = byName("cybersecurity.json");
    expect(cyber.blocks.filter((b) => b.type === "list")).toHaveLength(3);
    expect(cyber.blocks.some((b) => b.content === "What to Do If Your Account Is Hacked")).toBe(true);

    // The damaged shape: one heading plus concept blocks, no paragraphs or lists.
    const damaged = byName("damaged-conversion.json");
    expect(damaged.blocks.filter((b) => b.type === "concept")).toHaveLength(5);
    expect(damaged.blocks.filter((b) => b.type === "heading")).toHaveLength(1);
    expect(damaged.blocks.some((b) => b.type === "paragraph" || b.type === "list")).toBe(false);

    const table = byName("with-table.json").blocks.find((b) => b.type === "table");
    expect(table && isCanonicalTable(table.content)).toBe(true);

    expect(byName("empty.json").blocks).toEqual([]);

    // A list whose content is a string: the legacy shape the editors treat as read-only.
    expect(typeof byName("legacy-list-string.json").blocks.find((b) => b.type === "list")?.content).toBe("string");
  });
});
