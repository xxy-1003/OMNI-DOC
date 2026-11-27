/**
 * Property 19: Applied Change_Sets touch only the selection plus validly expanded Blocks.
 *
 * Pipeline level: model outputs run through `runAssistant` with a mocked provider.
 * Store level: Change_Sets applied through `applyAssistantChangeSet`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import type { OmniDocument, ContentBlock } from "@shared/document";
import type {
  ChangeSet,
  ChatRequest,
  ModelOperation,
  ModelResponse,
  ScopeExpansion,
} from "@shared/assistant/changeSet";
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
import { applyChangeSet } from "../core/document/changeSet";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { arbDocument, arbValidChangeSet } from "./helpers/assistantArb";

const store = () => withApproval(useDocumentStore.getState());
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

beforeEach(() => {
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
});

// ---------------------------------------------------------------------------
// Independent oracle for the conditions of Property 19
// ---------------------------------------------------------------------------

function selectedBlocksOf(doc: OmniDocument, selected: readonly string[]) {
  const set = new Set(selected);
  return doc.blocks.filter((b) => set.has(b.id)).map((b) => ({ id: b.id, texts: blockTexts(b) }));
}

/** True when every condition holds for the union `union` (an array of Block ids). */
function withinUnion(
  changeSet: ChangeSet,
  before: OmniDocument,
  after: OmniDocument,
  union: readonly string[],
): boolean {
  const u = new Set(union);
  const relById = new Map(before.relationships.map((r) => [r.id, r]));
  const added = new Set<string>();
  for (const op of changeSet.operations) if (op.op === "addBlock") added.add(op.block.id);

  for (const op of changeSet.operations) {
    if (op.op === "setTitle") return false;
    if ((op.op === "updateBlock" || op.op === "deleteBlock" || op.op === "moveBlock") && !u.has(op.id)) {
      return false;
    }
    if (op.op === "updateRelationship" || op.op === "deleteRelationship") {
      const rel = relById.get(op.id);
      if (!rel || !(u.has(rel.sourceBlockId) || u.has(rel.targetBlockId))) return false;
    }
  }

  // Every added Block is linked to the union by an added relationship chain or adjacency.
  const adj = new Map<string, string[]>();
  for (const op of changeSet.operations) {
    if (op.op !== "addRelationship") continue;
    const { sourceBlockId: s, targetBlockId: t } = op.relationship;
    adj.set(s, [...(adj.get(s) ?? []), t]);
    adj.set(t, [...(adj.get(t) ?? []), s]);
  }
  const anchored = new Set(union);
  const order = after.blocks.map((b) => b.id);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of added) {
      if (anchored.has(id)) continue;
      const i = order.indexOf(id);
      const near = [...(adj.get(id) ?? []), ...(i > 0 ? [order[i - 1]] : []), ...(i >= 0 && i < order.length - 1 ? [order[i + 1]] : [])];
      if (near.some((n) => anchored.has(n))) {
        anchored.add(id);
        grew = true;
      }
    }
  }
  for (const id of added) if (!anchored.has(id)) return false;

  // Blocks outside the union keep their prior value.
  for (const block of before.blocks) {
    if (u.has(block.id)) continue;
    const now = after.blocks.find((b) => b.id === block.id);
    if (!now || JSON.stringify(now) !== JSON.stringify(block)) return false;
  }
  return true;
}

/** Full condition check for an applied or returned Change_Set. */
function conformsToScope(args: {
  changeSet: ChangeSet;
  before: OmniDocument;
  selected: readonly string[];
  message: string;
  expansion: ScopeExpansion | undefined;
}): boolean {
  const { changeSet, before, selected, message, expansion } = args;
  const applied = applyChangeSet(before, changeSet);
  if (!applied.ok) return false;
  if (withinUnion(changeSet, before, applied.document, selected)) return true;
  if (!expansion) return false;
  const known = new Set(before.blocks.map((b) => b.id));
  if (!expansion.targets.every((t) => known.has(t))) return false;
  const quote = checkExpansionQuote(expansion.userRequestQuote, message, selectedBlocksOf(before, selected));
  if (!quote.ok) return false;
  const union = [...new Set([...selected, ...expansion.targets])];
  return withinUnion(changeSet, before, applied.document, union);
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const arbWord = fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/);

type Scenario = {
  doc: OmniDocument;
  selected: string[];
  message: string;
  output: ModelResponse;
};

const arbDocWithBlocks = arbDocument.filter((d) => d.blocks.length >= 1);

function newContent(block: ContentBlock, word: string): ContentBlock["content"] {
  if (block.type === "list") return [word];
  if (block.type === "table") return { columns: ["c"], rows: [[word]] };
  return word;
}

const arbScenario: fc.Arbitrary<Scenario> = arbDocWithBlocks.chain((doc) => {
  const ids = doc.blocks.map((b) => b.id);
  return fc
    .record({
      doc: fc.constant(doc),
      selected: fc.subarray(ids, { minLength: 1 }),
      steps: fc.array(
        fc.record({
          kind: fc.constantFrom(
            "update", "update", "delete", "move", "relUpdate", "relDelete",
            "addAdjacent", "addLinked", "title",
          ),
          a: fc.nat(),
          word: arbWord,
        }),
        { minLength: 1, maxLength: 3 },
      ),
      messageWords: fc.array(arbWord, { minLength: 2, maxLength: 5 }),
      messageBlock: fc.option(fc.nat(), { nil: undefined }),
      withExpansion: fc.constantFrom("none", "cover", "cover", "random", "quote-of-block"),
      quoteKind: fc.constantFrom("message", "message", "short", "other"),
      quoteFrom: fc.nat(),
      extraTargets: fc.array(fc.nat(), { maxLength: 2 }),
    })
    .map((g): Scenario => {
      const { doc: d, selected } = g;
      const n = d.blocks.length;
      const operations: ModelOperation[] = [];
      const used = new Set<string>();
      const touched = new Set<string>();
      let tmp = 0;
      for (const step of g.steps) {
        const block = d.blocks[step.a % n];
        const rel = d.relationships.length > 0 ? d.relationships[step.a % d.relationships.length] : undefined;
        switch (step.kind) {
          case "update":
          case "delete":
          case "move": {
            if (used.has(`b:${block.id}`)) break;
            used.add(`b:${block.id}`);
            touched.add(block.id);
            operations.push(
              step.kind === "update"
                ? { op: "updateBlock", id: block.id, changes: { content: newContent(block, `${step.word}x`) } }
                : step.kind === "delete"
                  ? { op: "deleteBlock", id: block.id }
                  : { op: "moveBlock", id: block.id, toIndex: step.a % (n + 1) },
            );
            break;
          }
          case "relUpdate":
          case "relDelete": {
            if (!rel || used.has(`r:${rel.id}`)) break;
            used.add(`r:${rel.id}`);
            touched.add(rel.sourceBlockId);
            touched.add(rel.targetBlockId);
            operations.push(
              step.kind === "relUpdate"
                ? { op: "updateRelationship", id: rel.id, changes: { label: `${step.word}l` } }
                : { op: "deleteRelationship", id: rel.id },
            );
            break;
          }
          case "addAdjacent": {
            operations.push({
              op: "addBlock",
              block: { id: `tmp-b${tmp++}`, type: "paragraph", content: step.word },
              index: step.a % (n + 1),
            });
            break;
          }
          case "addLinked": {
            const id = `tmp-b${tmp++}`;
            touched.add(block.id);
            operations.push({ op: "addBlock", block: { id, type: "paragraph", content: step.word } });
            operations.push({
              op: "addRelationship",
              relationship: { id: `tmp-r${tmp}`, sourceBlockId: block.id, targetBlockId: id, type: "related" },
            });
            break;
          }
          case "title":
            operations.push({ op: "setTitle", title: `${step.word} title` });
            break;
        }
      }

      const blockForMessage = g.messageBlock !== undefined ? d.blocks[g.messageBlock % n] : undefined;
      const message = [
        ...g.messageWords,
        ...(blockForMessage ? blockTexts(blockForMessage).slice(0, 1) : []),
      ].join(" ");

      let scopeExpansion: ScopeExpansion | undefined;
      if (g.withExpansion !== "none") {
        const unselected = ids.filter((id) => !selected.includes(id));
        const targets =
          g.withExpansion === "cover"
            ? [...new Set([...touched, ...g.extraTargets.map((x) => ids[x % n])])].filter(
                (id) => !selected.includes(id),
              )
            : g.withExpansion === "random"
              ? [...new Set(g.extraTargets.map((x) => ids[x % n]))]
              : unselected.slice(0, 1);
        const messageQuote = message.slice(g.quoteFrom % 3, (g.quoteFrom % 3) + 3 + (g.quoteFrom % 8));
        const quote =
          g.withExpansion === "quote-of-block"
            ? (blockTexts(d.blocks[g.quoteFrom % n])[0] ?? "zz zz")
            : g.quoteKind === "message"
              ? messageQuote
              : g.quoteKind === "short"
                ? "a"
                : "zzzz qqqq";
        if (targets.length > 0) scopeExpansion = { targets, userRequestQuote: quote };
      }

      return {
        doc: d,
        selected,
        message,
        output: {
          reply: "ok",
          operations,
          ...(scopeExpansion ? { scopeExpansion } : {}),
        },
      };
    });
});

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

describe("Property 19 (pipeline): returned Change_Sets stay within the selection plus valid expansion", () => {
  it("returns only conforming Change_Sets; everything else is a 502 after exactly one retry", async () => {
    // Feature: omni-ai-assistant, Property 19: Applied Change_Sets touch only the selection plus validly expanded Blocks
    /** **Validates: Requirements 2.7** */
    let returned = 0;
    let withExpansionReturned = 0;
    await fc.assert(
      fc.asyncProperty(arbScenario, async ({ doc, selected, message, output }) => {
        const calls = { n: 0 };
        const provider: AIProvider = {
          async generateJson() {
            calls.n++;
            return JSON.stringify(output);
          },
        };
        const request: ChatRequest = {
          message,
          document: doc,
          view: "text",
          history: [],
          selectedContext: { blockIds: selected },
        };
        const before = clone(doc);
        const result = await runAssistant({ request, provider });
        expect(request.document).toEqual(before);

        if (result.ok) {
          returned++;
          if (result.scopeExpansion) withExpansionReturned++;
          expect(calls.n).toBeLessThanOrEqual(2);
          expect(
            conformsToScope({
              changeSet: result.changeSet,
              before: doc,
              selected,
              message,
              expansion: result.scopeExpansion,
            }),
          ).toBe(true);
        } else {
          expect(result.status).toBe(502);
          expect(calls.n).toBe(2);
          expect("changeSet" in result).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
    expect(returned).toBeGreaterThan(0);
    expect(withExpansionReturned).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

describe("Property 19 (store): applied Change_Sets stay within the selection plus valid expansion", () => {
  const arbStoreCase = arbDocWithBlocks.chain((doc) =>
    fc.record({
      doc: fc.constant(doc),
      selected: fc.subarray(
        doc.blocks.map((b) => b.id),
        { minLength: 1 },
      ),
      changeSet: arbValidChangeSet(doc),
      restrict: fc.boolean(),
      message: fc.array(arbWord, { minLength: 2, maxLength: 4 }).map((w) => w.join(" ")),
      expand: fc.constantFrom("none", "cover", "cover-badquote"),
    }),
  );

  it("applies only conforming Change_Sets and leaves the Document unchanged otherwise", async () => {
    // Feature: omni-ai-assistant, Property 19: Applied Change_Sets touch only the selection plus validly expanded Blocks
    /** **Validates: Requirements 2.7** */
    let applied = 0;
    let rejectedOutOfScope = 0;
    await fc.assert(
      fc.asyncProperty(arbStoreCase, async ({ doc, selected, changeSet, restrict, message, expand }) => {
        const sel = new Set(selected);
        const cs: ChangeSet = restrict
          ? {
              operations: changeSet.operations.filter((op) => {
                if (op.op === "updateBlock" || op.op === "deleteBlock" || op.op === "moveBlock") {
                  return sel.has(op.id);
                }
                if (op.op === "updateRelationship" || op.op === "deleteRelationship") {
                  return sel.has(op.expected.sourceBlockId) || sel.has(op.expected.targetBlockId);
                }
                return false;
              }),
            }
          : changeSet;

        // Targets: every Block id the Change_Set names that is outside the selection.
        const named = new Set<string>();
        for (const op of cs.operations) {
          if (op.op === "updateBlock" || op.op === "deleteBlock" || op.op === "moveBlock") named.add(op.id);
          if ("expected" in op && "sourceBlockId" in op.expected) {
            named.add(op.expected.sourceBlockId);
            named.add(op.expected.targetBlockId);
          }
        }
        const targets = [...named].filter((id) => !sel.has(id));
        const expansion: ScopeExpansion | undefined =
          expand === "none" || targets.length === 0
            ? undefined
            : { targets, userRequestQuote: expand === "cover" ? message : "zzzz qqqq" };

        useDocumentStore.setState({
          document: doc,
          documents: [doc],
          isLoading: false,
          isSaving: false,
          error: null,
          undoLog: [],
        });
        const docRef = store().document;
        const result = await store().applyAssistantChangeSet(doc.id, cs, {
          selectedBlockIds: selected,
          sentMessage: message,
          scopeExpansion: expansion,
        });

        if (result.ok) {
          if (cs.operations.length > 0) applied++;
          expect(
            conformsToScope({ changeSet: cs, before: doc, selected, message, expansion }),
          ).toBe(true);
        } else {
          if (result.error.kind === "out-of-scope") rejectedOutOfScope++;
          expect(result.error.kind).toBe("out-of-scope");
          expect(store().document).toBe(docRef);
          expect(store().undoLog).toEqual([]);
        }
      }),
      { numRuns: 200 },
    );
    expect(applied).toBeGreaterThan(0);
    expect(rejectedOutOfScope).toBeGreaterThan(0);
  });
});
