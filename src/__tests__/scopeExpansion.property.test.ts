/**
 * Property 20: An operation outside the selection without a valid scopeExpansion is always rejected.
 * Property 22: The expansion quote check is deterministic and message-bound.
 *
 * Validates: Requirements 2.7, 4.3, 4.14, 4.17, 5.7
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import type { OmniDocument, ContentBlock } from "@shared/document";
import type { ChangeSet, ChatRequest, ScopeExpansion } from "@shared/assistant/changeSet";
import { checkExpansionQuote } from "@shared/assistant/scope";
import { blockTexts } from "@shared/assistant/coverage";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { withApproval } from "./helpers/approval";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { arbDocument, documentsEqualIgnoringTimestamps } from "./helpers/assistantArb";

const store = () => withApproval(useDocumentStore.getState());
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

beforeEach(() => {
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
});

// ---------------------------------------------------------------------------
// Property 20 generators
// ---------------------------------------------------------------------------

// Message tokens start with "ö", which never occurs in generated Block text, ids or titles.
const arbToken = fc.stringMatching(/^[a-z0-9]{2,6}$/).map((w) => `ö${w}`);

const VARIANTS = [
  "valid",
  "valid",
  "absent",
  "unknown-target",
  "duplicate-target",
  "too-short",
  "no-alnum",
  "absent-from-message",
  "block-quote",
  "selection-only",
  "different-message",
  "not-covering",
] as const;
type Variant = (typeof VARIANTS)[number];

type Case = {
  doc: OmniDocument;
  selected: string[];
  touched: string[];
  inSelection: boolean;
  variant: Variant;
  message: string; // the current message sent
  quote: string | undefined;
  targets: string[];
  validQuote: string;
  /** The message the quote was taken from, when it differs from `message`. */
};

const arbCase: fc.Arbitrary<Case> = arbDocument
  .filter((d) => d.blocks.length >= 2)
  .chain((doc) => {
    const ids = doc.blocks.map((b) => b.id);
    return fc
      .subarray(ids, { minLength: 1, maxLength: ids.length - 1 })
      .chain((selected) => {
        const unselected = ids.filter((id) => !selected.includes(id));
        return fc.record({
          doc: fc.constant(doc),
          selected: fc.constant(selected),
          touched: fc.subarray(unselected, { minLength: 1 }),
          inSelection: fc.boolean(),
          variant: fc.constantFrom<Variant>(...VARIANTS),
          tokens: fc.array(arbToken, { minLength: 2, maxLength: 4 }),
          wholeMessageQuote: fc.boolean(),
          pick: fc.nat(),
        });
      });
  })
  .map((g): Case => {
    const { doc, selected, touched, variant, tokens } = g;
    const byId = new Map(doc.blocks.map((b) => [b.id, b]));
    const unselected = doc.blocks.map((b) => b.id).filter((id) => !selected.includes(id));
    const validQuote = g.wholeMessageQuote ? tokens.join(" ") : tokens[0];
    let message = tokens.join(" ");
    let quote: string | undefined = validQuote;
    let targets = [...touched];

    switch (variant) {
      case "valid":
        break;
      case "absent":
        quote = undefined;
        break;
      case "unknown-target":
        targets = [...touched, "no-such-block"];
        break;
      case "duplicate-target":
        targets = [...touched, touched[0]];
        break;
      case "too-short":
        quote = tokens[0].slice(0, 2);
        break;
      case "no-alnum":
        quote = "?!?!";
        message = `${message} ?!?!`;
        break;
      case "absent-from-message":
        quote = `ü${tokens[0]}`;
        break;
      case "block-quote": {
        const block = byId.get(touched[g.pick % touched.length])!;
        quote = blockTexts(block)[0] ?? "zzz";
        break;
      }
      case "selection-only": {
        const block = byId.get(selected[g.pick % selected.length])!;
        quote = blockTexts(block)[0] ?? "zzz";
        message = `${message} ${quote}`;
        break;
      }
      case "different-message":
        quote = tokens.join(" ");
        message = tokens.map((t) => `${t}x`).join(" ");
        break;
      case "not-covering":
        targets = [...unselected.filter((id) => !touched.includes(id)), ...touched.slice(1)];
        break;
    }
    return {
      doc,
      selected,
      touched,
      inSelection: g.inSelection,
      variant,
      message,
      quote,
      targets,
      validQuote,
    };
  });

function snapshotOf(block: ContentBlock) {
  return {
    type: block.type,
    content: block.content,
    ...(block.level !== undefined ? { level: block.level } : {}),
    ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
  };
}

function editedContent(block: ContentBlock): ContentBlock["content"] {
  if (block.type === "list") return ["edited!"];
  if (block.type === "table") return { columns: ["edited!"], rows: [["edited!"]] };
  return "edited!";
}

function editedIds(c: Case): string[] {
  return [...c.touched, ...(c.inSelection ? [c.selected[0]] : [])];
}

/** Store-level Change_Set (with `expected`). */
function storeChangeSet(c: Case): ChangeSet {
  const byId = new Map(c.doc.blocks.map((b) => [b.id, b]));
  return {
    operations: editedIds(c).map((id) => {
      const block = byId.get(id)!;
      return {
        op: "updateBlock" as const,
        id,
        expected: snapshotOf(block),
        changes: { content: editedContent(block) },
      };
    }),
  };
}

function expansionOf(c: Case): ScopeExpansion | undefined {
  return c.quote === undefined ? undefined : { targets: c.targets, userRequestQuote: c.quote };
}

function resetStore(doc: OmniDocument) {
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
}

// ---------------------------------------------------------------------------
// Property 20
// ---------------------------------------------------------------------------

describe("Property 20 (store): out-of-selection operations need a valid covering expansion", () => {
  it("rejects every invalid expansion atomically and accepts a valid one with one undoable record", async () => {
    // Feature: omni-ai-assistant, Property 20: An operation outside the selection without a valid scopeExpansion is always rejected
    /** **Validates: Requirements 2.7, 4.14, 4.17, 5.7** */
    let accepted = 0;
    let rejected = 0;
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        resetStore(c.doc);
        mockSave.mockClear();
        const before = clone(c.doc);
        const docRef = store().document;
        const changeSet = storeChangeSet(c);
        const result = await store().applyAssistantChangeSet(c.doc.id, changeSet, {
          selectedBlockIds: c.selected,
          sentMessage: c.message,
          scopeExpansion: expansionOf(c),
        });

        if (c.variant === "valid") {
          accepted++;
          expect(result.ok).toBe(true);
          expect(store().undoLog).toHaveLength(1);
          expect(store().document).not.toEqual(before);
          const undone = await store().undoAssistantChange();
          expect(undone.ok).toBe(true);
          expect(documentsEqualIgnoringTimestamps(store().document, before)).toBe(true);
        } else {
          rejected++;
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.error.kind).toBe("out-of-scope");
          expect(store().document).toBe(docRef);
          expect(store().document).toEqual(before);
          expect(store().undoLog).toEqual([]);
          expect(mockSave).not.toHaveBeenCalled();
        }
      }),
      { numRuns: 300 },
    );
    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  });

  it("still rejects a stale Change_Set when a valid covering expansion is supplied", async () => {
    // Feature: omni-ai-assistant, Property 20: An operation outside the selection without a valid scopeExpansion is always rejected
    /** **Validates: Requirements 4.14, 5.7** */
    await fc.assert(
      fc.asyncProperty(
        arbCase.map((c) => ({ ...c, variant: "valid" as const, quote: c.validQuote, targets: c.touched, message: c.validQuote })),
        async (c) => {
          resetStore(c.doc);
          const before = clone(c.doc);
          const changeSet = storeChangeSet(c);
          // Make the first out-of-selection `expected` disagree with the current Block.
          const first = changeSet.operations[0];
          if (first.op !== "updateBlock") throw new Error("unexpected op");
          const stale: ChangeSet = {
            operations: [
              { ...first, expected: { type: first.expected!.type, content: "ö stale content" } },
              ...changeSet.operations.slice(1),
            ],
          };
          const result = await store().applyAssistantChangeSet(c.doc.id, stale, {
            selectedBlockIds: c.selected,
            sentMessage: c.message,
            scopeExpansion: { targets: c.targets, userRequestQuote: c.quote },
          });
          expect(result.ok).toBe(false);
          expect(store().document).toEqual(before);
          expect(store().undoLog).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("Property 20 (pipeline): invalid expansions yield no Change_Set (one retry, then 502)", () => {
  it("returns a Change_Set only for a valid covering expansion", async () => {
    // Feature: omni-ai-assistant, Property 20: An operation outside the selection without a valid scopeExpansion is always rejected
    /** **Validates: Requirements 2.7, 4.3, 4.14, 4.17 */
    let returned = 0;
    let failed = 0;
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const byId = new Map(c.doc.blocks.map((b) => [b.id, b]));
        const output = JSON.stringify({
          reply: "Done.",
          operations: editedIds(c).map((id) => ({
            op: "updateBlock",
            id,
            changes: { content: editedContent(byId.get(id)!) },
          })),
          ...(c.quote !== undefined
            ? { scopeExpansion: { targets: c.targets, userRequestQuote: c.quote } }
            : {}),
        });
        let calls = 0;
        const provider: AIProvider = {
          async generateJson() {
            calls++;
            return output;
          },
        };
        const request: ChatRequest = {
          message: c.message,
          document: c.doc,
          view: "text",
          history: c.quote ? [{ role: "user", text: c.quote }] : [],
          selectedContext: { blockIds: c.selected },
        };
        const result = await runAssistant({ request, provider });

        if (c.variant === "valid") {
          returned++;
          expect(result.ok).toBe(true);
          expect(calls).toBe(1);
          if (result.ok) expect(result.scopeExpansion).toBeDefined();
        } else {
          failed++;
          expect(result.ok).toBe(false);
          expect(calls).toBe(2);
          if (!result.ok) expect(result.status).toBe(502);
          expect("changeSet" in result).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
    expect(returned).toBeGreaterThan(0);
    expect(failed).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Property 22
// ---------------------------------------------------------------------------

/** Independent oracle for the normalization rule: NFKC, lower case, collapsed whitespace, trimmed. */
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

type SelBlock = { id: string; texts: string[] };

function oracle(quote: string, message: string, blocks: SelBlock[]): boolean {
  const q = norm(quote);
  if ([...q].length < 3) return false;
  if (!/[\p{L}\p{N}]/u.test(q)) return false;
  if (!norm(message).includes(q)) return false;
  for (const b of blocks) {
    if (q === norm(b.id)) return false;
    for (const t of b.texts) if (norm(t).includes(q)) return false;
  }
  return true;
}

const arbChunk = fc.stringMatching(/^[a-zA-Z0-9!?.,-]{1,7}$/);
const arbPhrase = fc.array(arbChunk, { minLength: 1, maxLength: 6 }).map((w) => w.join(" "));

const arbQuoteCase = fc
  .record({
    message: arbPhrase,
    blocks: fc.array(
      fc.record({
        id: fc.stringMatching(/^b[0-9]{1,3}$/),
        texts: fc.array(arbPhrase, { maxLength: 3 }),
      }),
      { maxLength: 3 },
    ),
    from: fc.nat(),
    len: fc.nat({ max: 12 }),
    kind: fc.constantFrom("slice", "slice", "slice", "random", "short", "punct", "embed", "id"),
    random: arbPhrase,
    embedInto: fc.nat(),
  })
  .map(({ message, blocks, from, len, kind, random, embedInto }) => {
    const start = from % Math.max(1, message.length);
    let quote = message.slice(start, start + len);
    if (kind === "random") quote = random;
    if (kind === "short") quote = message.slice(start, start + 2);
    if (kind === "punct") quote = "?!.-";
    const sel = blocks.map((b) => ({ ...b, texts: [...b.texts] }));
    if (kind === "embed" && sel.length > 0) {
      const target = sel[embedInto % sel.length];
      target.texts.push(`x ${quote} y`);
    }
    if (kind === "id" && sel.length > 0) quote = sel[embedInto % sel.length].id;
    return { message: kind === "id" && sel.length > 0 ? `${message} ${quote}` : message, quote, blocks: sel };
  });

/** Changes only case and whitespace: upper-cases letters and widens or adds surrounding whitespace. */
const arbWhitespace = fc.constantFrom(" ", "  ", "\t", " \n ", "   ");
function perturb(text: string, upper: boolean, ws: string, outer: string): string {
  const cased = upper ? text.toUpperCase() : text;
  return `${outer}${cased.replace(/ /g, ws)}${outer}`;
}

describe("Property 22: the expansion quote check is deterministic and message-bound", () => {
  it("is ok exactly when the documented conditions hold, and is deterministic", () => {
    // Feature: omni-ai-assistant, Property 22: The expansion quote check is deterministic and message-bound
    /** **Validates: Requirements 4.3, 4.17** */
    let okSeen = 0;
    let notOkSeen = 0;
    fc.assert(
      fc.property(arbQuoteCase, ({ message, quote, blocks }) => {
        const first = checkExpansionQuote(quote, message, blocks);
        const second = checkExpansionQuote(quote, message, blocks);
        expect(second).toEqual(first);
        const expected = oracle(quote, message, blocks);
        expect(first.ok).toBe(expected);
        if (expected) okSeen++;
        else notOkSeen++;
      }),
      { numRuns: 500 },
    );
    expect(okSeen).toBeGreaterThan(0);
    expect(notOkSeen).toBeGreaterThan(0);
  });

  it("is unchanged when only the case or whitespace of the quote or the message changes", () => {
    // Feature: omni-ai-assistant, Property 22: The expansion quote check is deterministic and message-bound
    /** **Validates: Requirements 4.17** */
    fc.assert(
      fc.property(
        arbQuoteCase,
        fc.boolean(),
        arbWhitespace,
        arbWhitespace,
        fc.boolean(),
        arbWhitespace,
        arbWhitespace,
        ({ message, quote, blocks }, qUpper, qWs, qOuter, mUpper, mWs, mOuter) => {
          const base = checkExpansionQuote(quote, message, blocks);
          const changed = checkExpansionQuote(
            perturb(quote, qUpper, qWs, qOuter),
            perturb(message, mUpper, mWs, mOuter),
            blocks,
          );
          expect(changed.ok).toBe(base.ok);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("rejects a quote that is absent from a different message", () => {
    // Feature: omni-ai-assistant, Property 22: The expansion quote check is deterministic and message-bound
    /** **Validates: Requirements 4.3, 4.17** */
    fc.assert(
      fc.property(arbToken, arbToken, (a, b) => {
        const quote = `${a} ${b}`;
        expect(checkExpansionQuote(quote, quote, []).ok).toBe(true);
        const other = checkExpansionQuote(quote, `${a}x ${b}x`, []);
        expect(other).toEqual({ ok: false, reason: "not-in-message" });
      }),
      { numRuns: 100 },
    );
  });
});
