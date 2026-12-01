import { z } from "zod";
import { isSourceType } from "./ownership";

// Unknown fields are kept, never silently discarded (design O11, NR1.8, NR14.5). Zod objects strip
// unknown keys by default, so every object schema is made loose. The cast keeps the inferred
// TypeScript types exactly as declared: a loose object would otherwise add an index signature to
// every document type. Only the runtime behaviour changes: parse returns unknown keys unchanged.
const keep = <T extends z.ZodObject>(schema: T): T => z.looseObject(schema.shape) as unknown as T;

// Supported content types
const BlockTypeSchema = z.enum([
  "heading",
  "paragraph",
  "list",
  "table",
  "concept",
  "process",
  "decision",
]);

// Provenance: where a derived block (one that a view other than Text owns) comes from.
// `text` and `aligned` are the source text the derived content was last aligned to (the previous
// version, used to match a changed source). The current source is read from the document, never stored
// here. `origin.generatedHash` is the generated-content baseline for rule and ai blocks.
// All of it is optional on a block, so documents created before it existed stay valid.
const refText = { text: z.string(), aligned: z.string() };
export const SourceRefSchema = z.discriminatedUnion("kind", [
  keep(z.object({ kind: z.literal("title"), ...refText })),
  keep(z.object({ kind: z.literal("block"), blockId: z.string().min(1), ...refText })),
  keep(z.object({
    kind: z.literal("item"),
    blockId: z.string().min(1),
    ...refText,
    occurrence: z.number().int().nonnegative().optional(),
  })),
  keep(z.object({
    kind: z.literal("span"),
    blockId: z.string().min(1),
    ...refText,
    occurrence: z.number().int().nonnegative().optional(),
  })),
]);

export const MAX_ORIGIN_REFS = 8;

const OriginObjectSchema = keep(
  z.object({
    method: z.enum(["rule", "ai", "ai-new"]),
    // rule and ai: 1 to 8 sources. ai-new (written by the AI, no source): none.
    refs: z.array(SourceRefSchema).max(MAX_ORIGIN_REFS),
    // rule and ai: generated-content baseline, the hash of the derived content as generated or last
    // successfully regenerated. Missing means "baseline unknown" (older data). The server pipeline sets
    // it for ai blocks; a manual edit is found by comparing the current content hash with it.
    generatedHash: z.string().min(1).optional(),
    delimiter: z.string().optional(),
    // derived tables: the column count the mapping assumes
    shape: keep(z.object({ columns: z.number().int().positive() })).optional(),
    rowRefs: z
      .record(
        z.string(),
        keep(z.object({
          text: z.string(),
          aligned: z.string(),
          occurrence: z.number().int().nonnegative().optional(),
          generatedHash: z.string().min(1),
        })),
      )
      .optional(),
    // AI-built tables: per row key, the one source block the row was validated against when the
    // table was made (kiroween R21). `text` is that block's text then; `generatedHash` the row's hash.
    // Keyed by row key (content.rowKeys), so links follow rows through save, reopen and reorder.
    rowSources: z
      .record(
        z.string(),
        keep(z.object({
          blockId: z.string().min(1),
          text: z.string(),
          generatedHash: z.string().min(1),
        })),
      )
      .optional(),
    detached: z.boolean().optional(),
  }),
);

function checkOrigin(
  origin: z.infer<typeof OriginObjectSchema>,
  ctx: z.RefinementCtx,
  allowUnknownBaseline: boolean,
): void {
  if (origin.method === "ai-new") {
    if (origin.refs.length > 0) {
      ctx.addIssue({ code: "custom", path: ["refs"], message: "AI-written content with no source must not list sources" });
    }
    return;
  }
  if (origin.refs.length < 1) {
    ctx.addIssue({ code: "custom", path: ["refs"], message: "A derived block needs at least one source" });
  }
  if (!allowUnknownBaseline && origin.method === "rule" && !origin.generatedHash) {
    ctx.addIssue({ code: "custom", path: ["generatedHash"], message: "A rule-derived block needs generatedHash" });
  }
}

export const OriginSchema = OriginObjectSchema.superRefine((origin, ctx) => checkOrigin(origin, ctx, false));

/**
 * The origin of a STORED block and in the `expected` snapshot of an `updateBlock` operation. It is the
 * same as `OriginSchema` except that a rule block may lack `generatedHash` (baseline unknown, older
 * data). Everything else is still checked. New blocks, `changes` and generated documents keep the
 * strict `OriginSchema`.
 */
export const ExpectedOriginSchema = OriginObjectSchema.superRefine((origin, ctx) => checkOrigin(origin, ctx, true));

// Individual content block. The stored-document schema uses the lenient origin, so a saved document
// with a hash-less rule block (older data, baseline unknown) still loads. New blocks are checked with
// the strict `OriginSchema` where they are created (Change_Set schemas, `StrictOmniDocumentSchema`).
const makeContentBlockSchema = (originSchema: typeof OriginSchema) => keep(z.object({
  id: z.string().min(1),
  type: BlockTypeSchema,
  content: z.union([
    z.string(),
    z.array(z.string()),
    z.record(z.string(), z.unknown()),
  ]),

  // Optional presentation hints (Person 2 — Text editor). Both are optional,
  // so documents created before these fields existed remain valid.
  // heading: 1 | 2 | 3 (absent = 1). list: true = numbered (absent = bulleted).
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  ordered: z.boolean().optional(),

  // Provenance. Only blocks that another view owns can have it: original text has no source.
  origin: originSchema.optional(),
})).superRefine((block, ctx) => {
  if (block.origin && isSourceType(block.type)) {
    ctx.addIssue({
      code: "custom",
      path: ["origin"],
      message: "origin is not allowed on original text blocks (heading, paragraph, list)",
    });
  }
  if (block.origin?.rowRefs && block.type !== "table") {
    ctx.addIssue({ code: "custom", path: ["origin", "rowRefs"], message: "rowRefs is only for tables" });
  }
  if (block.origin?.rowSources && block.type !== "table") {
    ctx.addIssue({ code: "custom", path: ["origin", "rowSources"], message: "rowSources is only for tables" });
  }
});

// Relationship between content blocks
const RelationshipSchema = keep(z.object({
  id: z.string().min(1),
  sourceBlockId: z.string().min(1),
  targetBlockId: z.string().min(1),

  type: z.enum([
    "parent-child",
    "related",
    "next",
    "branch",
  ]),

  label: z.string().optional(),
}));

// Node position
const NodePositionSchema = keep(z.object({
  x: z.number(),
  y: z.number(),
}));

// View settings
const ViewSettingsSchema = keep(z.object({
  mindMap: keep(z.object({
    nodePositions: z.record(z.string(), NodePositionSchema),
  })).optional(),

  flowchart: keep(z.object({
    nodePositions: z.record(z.string(), NodePositionSchema),
  })).optional(),
}));

const makeDocumentSchema = (originSchema: typeof OriginSchema) => keep(z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  schemaVersion: z.number().int().positive(),

  createdAt: z.string(),
  updatedAt: z.string(),

  blocks: z.array(makeContentBlockSchema(originSchema)),
  relationships: z.array(RelationshipSchema),

  views: ViewSettingsSchema,
}));

// Main OMNI document (stored documents): a rule block may lack `generatedHash` (baseline unknown).
export const OmniDocumentSchema = makeDocumentSchema(ExpectedOriginSchema);

// A newly created or AI-generated document: every origin is checked strictly.
export const StrictOmniDocumentSchema = makeDocumentSchema(OriginSchema);