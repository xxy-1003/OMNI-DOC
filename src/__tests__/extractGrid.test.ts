// Grid extractor (T5.4). Design section 7; requirements NR6.4, NR3.5.
// **Validates: Requirements NR6.4, NR3.5**
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { validateModeConformance } from "@shared/assistant/conformance";
import { checkCell, checkHeader } from "@shared/assistant/limits";
import { toPlainText } from "@shared/assistant/extractHelpers";
import { applyChangeSet } from "../core/document/changeSet";
import { alignedRowKeys } from "../core/document/tableUtils";
import type { ContentBlock, OmniDocument } from "../core/document/types";
import { extractGrid } from "../core/views/extract/grid";
import { linkStatus, rowLinkStatuses } from "../core/views/linkStatus";

const dir = path.resolve(__dirname, "..", "..", "fixtures", "sandbox");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8")) as OmniDocument;

const docWith = (blocks: ContentBlock[]): OmniDocument =>
  ({ id: "d", title: "T", schemaVersion: 1, createdAt: "x", updatedAt: "x", blocks, relationships: [], views: {} }) as OmniDocument;
const list = (items: string[], id = "L"): ContentBlock => ({ id, type: "list", content: items }) as ContentBlock;

type Table = { title?: string; columns: string[]; rows: string[][]; rowKeys: string[] };
const tablesOf = (r: ReturnType<typeof extractGrid>) =>
  r.changeSet.operations.flatMap((op) => (op.op === "addBlock" ? [op.block] : []));

const apply = (doc: OmniDocument, cs: ReturnType<typeof extractGrid>["changeSet"]) => {
  const res = applyChangeSet(doc, cs);
  if (!res.ok) throw new Error(JSON.stringify(res.error));
  return res.document;
};

describe("extractGrid on fixtures", () => {
  it("ai-education: block-4 becomes a Term/Description table", () => {
    const doc = fixture("ai-education.json");
    const r = extractGrid(doc);
    expect(r.empty).toBeUndefined();
    const [block] = tablesOf(r);
    const t = block.content as Table;
    expect(t.title).toBe("Key Benefits of AI in Education");
    expect(t.columns).toEqual(["Term", "Description"]);
    expect(t.rows).toHaveLength(4);
    expect(t.rows[0][0]).toBe("Personalized Learning");
    expect(r.stats).toEqual({ sourcesUsed: 1, blocksAdded: 1, relationshipsAdded: 0, dropped: 0 });
    expect(r.changeSet.operations.every((o) => o.op === "addBlock")).toBe(true);
    // placed right after its list
    const op = r.changeSet.operations[0];
    expect(op.op === "addBlock" && op.index).toBe(doc.blocks.findIndex((b) => b.id === "block-4") + 1);
  });

  it("cybersecurity: only the term/description list is tabulated", () => {
    const doc = fixture("cybersecurity.json");
    const r = extractGrid(doc);
    const blocks = tablesOf(r);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].origin?.refs[0]).toMatchObject({ kind: "block", blockId: "block-4" });
    expect((blocks[0].content as Table).title).toBe("Key Cybersecurity Risks and Examples");
  });

  it("a fixture without term/description lists gives an empty result with a reason", () => {
    const r = extractGrid(fixture("legacy-list-string.json"));
    expect(r.changeSet.operations).toEqual([]);
    expect(r.empty?.reason).toMatch(/term and a description/);
    expect(r.stats.blocksAdded).toBe(0);
    expect(extractGrid(fixture("empty.json")).empty?.reason).toMatch(/no lists/i);
  });

  it.each(["ai-education.json", "cybersecurity.json"])("%s: full pipeline checks", (name) => {
    const doc = fixture(name);
    const r = extractGrid(doc);
    const before = JSON.stringify(doc);
    const after = apply(doc, r.changeSet);
    expect(JSON.stringify(doc)).toBe(before); // input untouched
    // sources unchanged and no relationships added
    for (const b of doc.blocks) expect(after.blocks.find((x) => x.id === b.id)).toEqual(b);
    expect(after.relationships).toEqual(doc.relationships);
    expect(validateModeConformance(r.changeSet, "grid", after, { tabular: true })).toEqual({ ok: true });

    for (const block of tablesOf(r)) {
      const t = block.content as Table;
      const srcId = (block.origin!.refs[0] as { blockId: string }).blockId;
      const src = doc.blocks.find((b) => b.id === srcId)!;
      const items = src.content as string[];
      t.columns.forEach((c) => expect(checkHeader(c).status).not.toBe("reject"));
      t.rows.flat().forEach((c) => expect(checkCell(c).status).not.toBe("reject"));
      expect(alignedRowKeys(t)).toEqual(t.rowKeys);
      expect(block.origin!.method).toBe("rule");
      expect(block.origin!.shape).toEqual({ columns: 2 });
      // every row traces to its list item
      t.rowKeys.forEach((key, i) => {
        const ref = block.origin!.rowRefs![key];
        expect(items).toContain(ref.text);
        expect(ref.aligned).toBe(ref.text);
        const plain = toPlainText(ref.text);
        expect(plain.startsWith(t.rows[i][0])).toBe(true);
        expect(plain).toContain(t.rows[i][1]);
      });
      // statuses
      const stored = after.blocks.find((b) => b.id === block.id)!;
      expect(linkStatus(stored, after)).toBe("in-sync");
      const statuses = rowLinkStatuses(stored, after)!;
      expect(Object.keys(statuses)).toEqual(t.rowKeys);
      expect(Object.values(statuses).every((s) => s === "in-sync")).toBe(true);
    }
  });

  it("re-run with the derived table present adds nothing", () => {
    const doc = fixture("cybersecurity.json");
    const once = apply(doc, extractGrid(doc).changeSet);
    const again = extractGrid(once);
    expect(again.changeSet.operations).toEqual([]);
    expect(again.empty?.reason).toMatch(/already/);
  });

  it("a second list gets a table on re-run without duplicating the first", () => {
    const doc = docWith([list(["A: one", "B: two"], "L1")]);
    const once = apply(doc, extractGrid(doc).changeSet);
    const more = { ...once, blocks: [...once.blocks, list(["C: three", "D: four"], "L2")] };
    const r = extractGrid(more);
    const added = tablesOf(r);
    expect(added).toHaveLength(1);
    expect((added[0].origin!.refs[0] as { blockId: string }).blockId).toBe("L2");
  });
});

describe("extractGrid rules", () => {
  const run = (items: string[]) => extractGrid(docWith([list(items)]));

  it("60 percent boundary: 3 of 5 qualifies, 2 of 5 does not", () => {
    expect(run(["a: 1", "b: 2", "c: 3", "plain x", "plain y"]).empty).toBeUndefined();
    expect(run(["a: 1", "b: 2", "plain x", "plain y", "plain z"]).empty).toBeDefined();
  });

  it("needs at least 2 items", () => {
    expect(run(["a: 1"]).empty).toBeDefined();
    expect(run(["a: 1", "b: 2"]).empty).toBeUndefined();
  });

  it("items without a delimiter keep the term and leave the description empty", () => {
    const r = run(["Alpha: first", "Beta: second", "Gamma only"]);
    const t = tablesOf(r)[0].content as Table;
    expect(t.rows).toEqual([["Alpha", "first"], ["Beta", "second"], ["Gamma only", ""]]);
  });

  it("omits the title when no heading precedes the list", () => {
    const t = tablesOf(run(["a: 1", "b: 2"]))[0].content as Table;
    expect("title" in t).toBe(false);
  });

  it("caps rows at 100 and reports the rest as dropped", () => {
    const items = Array.from({ length: 130 }, (_, i) => `Term ${i}: desc ${i}`);
    const r = run(items);
    const t = tablesOf(r)[0].content as Table;
    expect(t.rows).toHaveLength(100);
    expect(new Set(t.rowKeys).size).toBe(100);
    expect(r.stats.dropped).toBe(30);
    expect(r.warnings.join(" ")).toMatch(/first 100/);
  });

  it("shortens an over-long description with deriveLabel and warns", () => {
    const long = `Term: ${"word ".repeat(80).trim()}. Second sentence here.`;
    const r = run([long, "B: two"]);
    const t = tablesOf(r)[0].content as Table;
    t.rows.flat().forEach((c) => expect(checkCell(c).status).not.toBe("reject"));
    expect(r.warnings.join(" ")).toMatch(/shortened/);
  });

  it("drops a row whose cell cannot be made to fit, and counts it", () => {
    const huge = `${"x".repeat(300)}`; // one word, no delimiter, cannot shorten by words
    const r = run(["A: one", "B: two", huge]);
    const t = tablesOf(r)[0].content as Table;
    t.rows.flat().forEach((c) => expect(checkCell(c).status).not.toBe("reject"));
    expect(t.rows.length + r.stats.dropped).toBe(3);
  });

  it("repeated identical items get distinct row keys and occurrence numbers", () => {
    const r = run(["Same: x", "Same: x", "Other: y"]);
    const b = tablesOf(r)[0];
    const refs = b.origin!.rowRefs!;
    const keys = (b.content as Table).rowKeys;
    expect(keys.map((k) => refs[k].occurrence)).toEqual([0, 1, 0]);
  });

  it("property: every row traces to its item and passes the cell limit", () => {
    const itemArb = fc.oneof(
      fc.tuple(fc.stringMatching(/^[A-Za-z]{1,12}$/), fc.stringMatching(/^[A-Za-z ]{1,60}$/)).map(([a, b]) => `${a}: ${b.trim() || "x"}`),
      fc.stringMatching(/^[A-Za-z]{1,20}$/),
    );
    fc.assert(
      fc.property(fc.array(itemArb, { minLength: 0, maxLength: 12 }), (items) => {
        const r = run(items);
        for (const b of tablesOf(r)) {
          const t = b.content as Table;
          expect(t.rows.length).toBeLessThanOrEqual(100);
          t.rowKeys.forEach((k, i) => {
            expect(items).toContain(b.origin!.rowRefs![k].text);
            expect(toPlainText(b.origin!.rowRefs![k].text).startsWith(t.rows[i][0])).toBe(true);
            t.rows[i].forEach((c) => expect(checkCell(c).status).not.toBe("reject"));
          });
        }
        if (r.empty) expect(r.changeSet.operations).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
