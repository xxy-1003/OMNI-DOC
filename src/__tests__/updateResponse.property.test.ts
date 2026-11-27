// T6.17, P17: update intent is bounded. Design 17 P17.
// **Validates: Requirements NR6.16**
// For any `update` response, validation (server `validateUpdateResponse`, client `checkUpdateResponse`)
// accepts only `updateBlock` on a listed `updateBlockIds` entry that changes only `content` and the
// origin bookkeeping. Pure: no network, no provider.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant/changeSet";
import type { OmniDocument } from "@shared/document";
import { hashValue } from "../core/document/hash";
import { checkUpdateResponse } from "../core/views/aiUpdate";
import { contentHash } from "../core/views/linkStatus";
import { prepareUpdate, validateUpdateResponse } from "../../server/src/services/extractionValidators";

const ITEM_MFA = "Enable multi-factor authentication on every account";
const ITEM_PM = "Use a password manager to store unique passwords";

const item = (text: string) => ({ kind: "item" as const, blockId: "l1", text, aligned: text, occurrence: 0 });

const doc = {
  id: "doc-1",
  title: "Account Security",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Account Security", level: 1 },
    { id: "l1", type: "list", content: [ITEM_MFA, ITEM_PM], ordered: false },
    { id: "c1", type: "concept", content: "Password manager (my edit)", origin: { method: "ai", refs: [item(ITEM_PM)], generatedHash: hashValue("Password manager") } },
    { id: "c4", type: "concept", content: "MFA (my edit)", origin: { method: "ai", refs: [item(ITEM_MFA)], generatedHash: hashValue("MFA") } },
    { id: "c2", type: "concept", content: "Multi-factor", origin: { method: "rule", refs: [item(ITEM_MFA)], generatedHash: hashValue("Multi-factor") } },
    { id: "c3", type: "concept", content: "Free idea", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [],
  views: {},
} as unknown as OmniDocument;

const ALL_IDS = ["c1", "c4", "c2", "c3", "h1", "l1", "nope"];
const AI_IDS = ["c1", "c4"];

type Op = Record<string, unknown> & { op: string };

const validContent = fc.constantFrom("Use a password manager", "Password manager", "Enable multi-factor authentication");
const anyContent = fc.oneof(
  validContent,
  fc.constant("Quantum blockchain synergy leverages decentralised cloud"),
  fc.constant(["a", "b"]),
  fc.constant(undefined),
);

const otherOps: fc.Arbitrary<Op> = fc.constantFrom<Op>(
  { op: "addBlock", block: { id: "new-1", type: "concept", content: "Extra" } },
  { op: "deleteBlock", id: "c1" },
  { op: "moveBlock", id: "c1", toIndex: 0 },
  { op: "setTitle", title: "New title" },
  { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "c1", targetBlockId: "c4", type: "related" } },
);

const serverChanges = fc.record(
  {
    content: anyContent,
    type: fc.constantFrom("concept", "process"),
    level: fc.constantFrom(1, 2),
    ordered: fc.boolean(),
  },
  { requiredKeys: [] },
);
const updateOpServer: fc.Arbitrary<Op> = fc.record({
  op: fc.constant("updateBlock"),
  id: fc.constantFrom(...ALL_IDS),
  changes: serverChanges,
});
const opsServer = fc.array(fc.oneof({ weight: 4, arbitrary: updateOpServer }, { weight: 1, arbitrary: otherOps }), { maxLength: 4 });
const listedIds = fc.subarray(AI_IDS, { minLength: 1 });

const originArb = fc.record(
  {
    method: fc.constantFrom("ai", "rule"),
    refs: fc.constant([item(ITEM_PM)]),
    generatedHash: fc.oneof(fc.constant(undefined), fc.constant("wrong-hash")),
    detached: fc.boolean(),
  },
  { requiredKeys: ["method", "refs"] },
);

describe("P17 (server): validateUpdateResponse accepts only bounded updates", () => {
  it("an accepted response holds only updateBlock on a listed id, once each, changing only content", () => {
    fc.assert(
      fc.property(listedIds, opsServer, (ids, ops) => {
        const prepared = prepareUpdate(doc, ids);
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        const result = validateUpdateResponse({ operations: ops as never, document: doc, plans: prepared.plans });
        if (!result.ok) return;

        const seen = new Set<string>();
        for (const op of ops) {
          expect(op.op).toBe("updateBlock");
          const id = op.id as string;
          expect(ids).toContain(id);
          expect(seen.has(id)).toBe(false);
          seen.add(id);
          const before = doc.blocks.find((b) => b.id === id) as unknown as Record<string, unknown>;
          const changes = op.changes as Record<string, unknown>;
          for (const [k, v] of Object.entries(changes)) {
            if (k !== "content" && v !== undefined) expect(JSON.stringify(v)).toBe(JSON.stringify(before[k]));
          }
          expect(changes.content).toBeDefined();
        }
        // What the server returns carries only content and the origin it computed itself.
        expect(result.operations).toHaveLength(ops.length);
        for (const out of result.operations) {
          expect(out.op).toBe("updateBlock");
          if (out.op !== "updateBlock") continue;
          expect(ids).toContain(out.id);
          expect(Object.keys(out.changes).sort()).toEqual(["content", "origin"]);
          const origin = out.changes.origin as { generatedHash?: string; method?: string };
          expect(origin.method).toBe("ai");
          expect(origin.generatedHash).toBe(contentHash(out.changes.content as string));
        }
        // The client accepts everything the server accepts.
        expect(checkUpdateResponse({ operations: result.operations } as unknown as ChangeSet, ids)).toEqual({ ok: true });
      }),
      { numRuns: 300 },
    );
  });

  it("a response that breaks the bound is rejected: another operation, an unlisted id, a changed field, a duplicate, no content", () => {
    fc.assert(
      fc.property(
        listedIds,
        fc.array(validContent, { minLength: 1, maxLength: 2 }),
        fc.oneof(
          otherOps,
          fc.constantFrom(...ALL_IDS.filter((i) => !AI_IDS.includes(i))).map((id): Op => ({ op: "updateBlock", id, changes: { content: "Password manager" } })),
          fc.constant<Op>({ op: "updateBlock", id: "c1", changes: { content: "Password manager", type: "process" } }),
          fc.constant<Op>({ op: "updateBlock", id: "c1", changes: {} }),
        ),
        (ids, contents, bad) => {
          const prepared = prepareUpdate(doc, ids);
          if (!prepared.ok) return;
          const good = ids.map((id, i): Op => ({ op: "updateBlock", id, changes: { content: contents[i % contents.length] } }));
          const dup: Op[] = ids.length > 0 ? [good[0], { ...good[0] }] : [];
          for (const ops of [[...good, bad], dup]) {
            const result = validateUpdateResponse({ operations: ops as never, document: doc, plans: prepared.plans });
            // `bad` may still be fine when it names a listed block and changes only content, which these cases never do,
            // except an unlisted id that happens to be listed (not possible: unlisted ids are drawn from outside AI_IDS).
            expect(result.ok).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("a clean response (one updateBlock per listed id, content only) is accepted", () => {
    fc.assert(
      fc.property(listedIds, (ids) => {
        const prepared = prepareUpdate(doc, ids);
        if (!prepared.ok) return;
        const ops = ids.map((id): Op => ({ op: "updateBlock", id, changes: { content: id === "c1" ? "Password manager" : "Multi-factor authentication" } }));
        const result = validateUpdateResponse({ operations: ops as never, document: doc, plans: prepared.plans });
        expect(result.ok).toBe(true);
      }),
      { numRuns: 10 },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Client check
// ---------------------------------------------------------------------------------------------

const clientChanges = fc.record(
  {
    content: fc.oneof(fc.constantFrom("Use a password manager", "Password manager"), fc.constant(undefined)),
    origin: fc.oneof(fc.constant(undefined), originArb),
    type: fc.constantFrom("concept", "process"),
    level: fc.constantFrom(1, 2),
  },
  { requiredKeys: [] },
);
const updateOpClient: fc.Arbitrary<Op> = fc.record({
  op: fc.constant("updateBlock"),
  id: fc.constantFrom(...ALL_IDS),
  changes: clientChanges,
});
const opsClient = fc.array(fc.oneof({ weight: 4, arbitrary: updateOpClient }, { weight: 1, arbitrary: otherOps }), { maxLength: 4 });

/** Independent statement of the bound. */
function conforms(op: Op, ids: readonly string[]): boolean {
  if (op.op !== "updateBlock" || !ids.includes(op.id as string)) return false;
  const changes = op.changes as { content?: unknown; origin?: { generatedHash?: string } };
  if (Object.keys(changes).some((k) => k !== "content" && k !== "origin")) return false;
  if (changes.content === undefined) return false;
  const h = changes.origin?.generatedHash;
  return h === undefined || h === contentHash(changes.content as string);
}

describe("P17 (client): checkUpdateResponse accepts only bounded updates", () => {
  it("accepts exactly the responses whose every operation is a bounded updateBlock on a listed id", () => {
    fc.assert(
      fc.property(listedIds, opsClient, (ids, ops) => {
        const verdict = checkUpdateResponse({ operations: ops } as unknown as ChangeSet, ids);
        expect(verdict.ok).toBe(ops.every((op) => conforms(op, ids)));
        if (!verdict.ok) expect(verdict.reason.length).toBeGreaterThan(0);
      }),
      { numRuns: 500 },
    );
  });

  it("an empty response is accepted (nothing to change)", () => {
    expect(checkUpdateResponse({ operations: [] }, ["c1"])).toEqual({ ok: true });
  });
});
