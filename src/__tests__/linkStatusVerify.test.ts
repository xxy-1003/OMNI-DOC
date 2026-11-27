import { describe, expect, it } from "vitest";
import { contentHash, hasUnknownBaseline, isContentEdited, linkStatus, rowLinkStatuses } from "../core/views/linkStatus";
import { OmniDocumentSchema } from "../../shared/document/schema";
import { hashValue } from "../core/document/hash";
import type { ContentBlock } from "../core/document/types";

// T4.4 verify-only: gaps not covered by linkStatus.test.ts. Design §3.3.

const doc = (blocks: unknown[], title = "T") => ({ title, blocks: blocks as ContentBlock[] });
const src = { id: "src", type: "list", content: ["Alpha", "Beta"] };
const derived = (over: Record<string, unknown> = {}, origin: Record<string, unknown> = {}) =>
  ({
    id: "d",
    type: "concept",
    content: "Alpha",
    origin: {
      method: "rule",
      refs: [{ kind: "item", blockId: "src", text: "Alpha", aligned: "Alpha" }],
      generatedHash: contentHash("Alpha"),
      ...origin,
    },
    ...over,
  }) as unknown as ContentBlock;

describe("linkStatus verify (design §3.3)", () => {
  it("missing takes priority over changed and edited", () => {
    const d = derived({ content: "Edited" }, {
      refs: [
        { kind: "item", blockId: "src", text: "Gone", aligned: "Alpha" },
        { kind: "item", blockId: "nope", text: "x", aligned: "x" },
      ],
    });
    expect(linkStatus(d, doc([src, d]))).toBe("missing");
  });

  it("without generatedHash the block is never reported as edited", () => {
    const d = derived({ content: "Anything" }, { method: "ai", generatedHash: undefined });
    expect(isContentEdited(d)).toBe(false);
    expect(linkStatus(d, doc([src, d]))).toBe("in-sync");
    expect(hasUnknownBaseline(d)).toBe(true);
    expect(hasUnknownBaseline(derived({ content: "Alpha" }))).toBe(false);
  });

  it("recomputes after each document change and after undo (pure function of the document)", () => {
    const d = derived();
    const before = doc([src, d]);
    const changed = doc([{ ...src, content: ["Alpha!", "Beta"] }, d]);
    expect(linkStatus(d, before)).toBe("in-sync");
    expect(linkStatus(d, changed)).toBe("source-changed");
    expect(linkStatus(d, before)).toBe("in-sync"); // "undo": same document gives the same status
  });

  it("a deleted source is missing, and restoring it clears the status", () => {
    const d = derived();
    expect(linkStatus(d, doc([d]))).toBe("missing");
    expect(linkStatus(d, doc([src, d]))).toBe("in-sync");
  });

  it("does not report 'unresolved' without candidates (see linkStatusMatching.test.ts)", () => {
    const cases = [
      derived(),
      derived({ content: "x" }),
      derived({}, { refs: [{ kind: "item", blockId: "nope", text: "q", aligned: "q" }] }),
      derived({}, { refs: [{ kind: "item", blockId: "src", text: "q", aligned: "Alpha" }] }),
    ];
    for (const c of cases) expect(linkStatus(c, doc([src, c]))).not.toBe("unresolved");
  });

  it("status is not part of the stored schema: a stored 'linkStatus' key is not kept", () => {
    const parsed = OmniDocumentSchema.safeParse({
      title: "T",
      blocks: [{ id: "b", type: "paragraph", content: "x", linkStatus: "edited" }],
    });
    if (parsed.success) {
      expect(JSON.stringify(parsed.data)).not.toContain("linkStatus");
    }
    // linkStatus() must not write to the block or document either
    const d = derived();
    const document = doc([src, d]);
    const snapshot = JSON.stringify(document);
    linkStatus(d, document);
    expect(JSON.stringify(document)).toBe(snapshot);
    expect(Object.keys(d)).not.toContain("linkStatus");
  });
});

describe("rowLinkStatuses verify", () => {
  const row = (a: string) => [a, "x"];
  const ref = (text: string, r: string[]) => ({ text, aligned: text, generatedHash: hashValue(r) });
  const table = (rows: string[][], rowKeys: string[], rowRefs: Record<string, unknown> | undefined, origin: Record<string, unknown> = {}) =>
    ({
      id: "t",
      type: "table",
      content: { columns: ["A", "B"], rows, rowKeys },
      origin: {
        method: "rule",
        generatedHash: "g",
        refs: [{ kind: "block", blockId: "src", text: hashValue(src.content), aligned: hashValue(src.content) }],
        ...(rowRefs ? { rowRefs } : {}),
        ...origin,
      },
    }) as unknown as ContentBlock;

  it("rows are missing when every source block is gone", () => {
    const rows = [row("Alpha")];
    const t = table(rows, ["r1"], { r1: ref("Alpha", rows[0]) });
    expect(rowLinkStatuses(t, doc([t]))).toEqual({ r1: "missing" });
  });

  it("edited-and-source-changed per row", () => {
    const rows = [["Alpha edited", "x"]];
    const t = table(rows, ["r1"], { r1: ref("Gone", row("Gone")) });
    expect(rowLinkStatuses(t, doc([src, t]))).toEqual({ r1: "missing" }); // "Gone" resembles no source text: no candidates (T6.10)
  });

  it("returns null for a table without rowRefs and for a detached table", () => {
    const rows = [row("Alpha")];
    expect(rowLinkStatuses(table(rows, ["r1"], undefined), doc([src]))).toBeNull();
    const detached = table(rows, ["r1"], { r1: ref("Alpha", rows[0]) }, { detached: true });
    expect(rowLinkStatuses(detached, doc([src, detached]))).toBeNull();
  });

  it("a row key without a rowRef gets no status (nothing guessed)", () => {
    const rows = [row("Alpha"), row("Beta")];
    const t = table(rows, ["r1", "r2"], { r1: ref("Alpha", rows[0]) });
    expect(rowLinkStatuses(t, doc([src, t]))).toEqual({ r1: "in-sync" });
  });

  it("does not mutate the document", () => {
    const rows = [row("Alpha")];
    const t = table(rows, ["r1"], { r1: ref("Alpha", rows[0]) });
    const d = doc([src, t]);
    const snap = JSON.stringify(d);
    rowLinkStatuses(t, d);
    expect(JSON.stringify(d)).toBe(snap);
  });
});
