import { z } from "zod";
// Import the schema file directly: a stray compiled shared/document/index.js exists and
// could shadow index.ts in some resolvers.
import { ExpectedOriginSchema, OmniDocumentSchema, OriginSchema } from "../document/schema";
import { MAX_HISTORY, MAX_MESSAGE_LENGTH } from "./messageRules";

export const ViewIdSchema = z.enum(["text", "grid", "mindmap", "flowchart"]);
export type ViewId = z.infer<typeof ViewIdSchema>;

// Reuse the existing block and relationship enums (not exported by shared/document).
const BlockSchemaShape = OmniDocumentSchema.shape.blocks.element.shape;
const RelationshipSchemaShape = OmniDocumentSchema.shape.relationships.element.shape;
const BlockTypeSchema = BlockSchemaShape.type;
const RelationshipTypeSchema = RelationshipSchemaShape.type;

// What a block is made of, as the model may write it. The model never writes provenance: unknown
// keys such as `origin` are dropped when its output is parsed.
const ModelBlockFields = {
  type: BlockTypeSchema,
  content: BlockSchemaShape.content,
  level: BlockSchemaShape.level,
  ordered: BlockSchemaShape.ordered,
};
// Change_Sets (and the snapshots in them) also carry provenance, so applying and undoing never lose it.
const BlockFields = { ...ModelBlockFields, origin: OriginSchema.optional() };

export const BlockSnapshotSchema = z.object(BlockFields);
// `expected` of updateBlock only: may describe a rule block whose baseline is unknown (no generatedHash).
const UpdateExpectedSchema = z.object({ ...BlockFields, origin: ExpectedOriginSchema.optional() });
export const RelationshipSnapshotSchema = z.object({
  sourceBlockId: z.string().min(1),
  targetBlockId: z.string().min(1),
  type: RelationshipTypeSchema,
  label: z.string().optional(),
});

const BlockChangesSchema = z.object(BlockFields).partial();
const ModelBlockChangesSchema = z.object(ModelBlockFields).partial();
const RelationshipChangesSchema = z
  .object({ type: RelationshipTypeSchema, label: z.string() })
  .partial();
const NewBlockSchema = z.object({ id: z.string().min(1), ...BlockFields });
// Where an added view block comes from, as the model states it. The server turns this into
// `origin` (validators V4 and V5) and fills every text field from the document, so any text the
// model gives here is only used to find the cited place and is never stored. Give `blockId` for a
// source block, or `title: true` for the document title. The upper bound is deliberately above
// MAX_ORIGIN_REFS so that V4 can answer too many sources with a clear message.
const ModelSourceSchema = z.object({
  blockId: z.string().min(1).optional(),
  title: z.boolean().optional(),
  itemText: z.string().optional(),
  spanText: z.string().optional(),
});
export type ModelSource = z.infer<typeof ModelSourceSchema>;
export const MAX_MODEL_SOURCES = 64;
const ModelNewBlockSchema = z.object({
  id: z.string().min(1),
  ...ModelBlockFields,
  sources: z.array(ModelSourceSchema).max(MAX_MODEL_SOURCES).optional(),
});
const NewRelationshipSchema = RelationshipSnapshotSchema.extend({ id: z.string().min(1) });

export const OperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("addBlock"),
    block: NewBlockSchema,
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal("updateBlock"),
    id: z.string().min(1),
    expected: UpdateExpectedSchema,
    changes: BlockChangesSchema,
  }),
  z.object({
    op: z.literal("deleteBlock"),
    id: z.string().min(1),
    expected: BlockSnapshotSchema,
  }),
  z.object({
    op: z.literal("moveBlock"),
    id: z.string().min(1),
    toIndex: z.number().int().nonnegative(),
  }),
  z.object({ op: z.literal("addRelationship"), relationship: NewRelationshipSchema }),
  z.object({
    op: z.literal("updateRelationship"),
    id: z.string().min(1),
    expected: RelationshipSnapshotSchema,
    changes: RelationshipChangesSchema,
  }),
  z.object({
    op: z.literal("deleteRelationship"),
    id: z.string().min(1),
    expected: RelationshipSnapshotSchema,
  }),
  z.object({
    op: z.literal("setTitle"),
    title: z.string().min(1),
    expectedTitle: z.string(),
  }),
]);
export type Operation = z.infer<typeof OperationSchema>;

export const MAX_OPERATIONS = 500;
export const ChangeSetSchema = z.object({
  operations: z.array(OperationSchema).max(MAX_OPERATIONS),
});
export type ChangeSet = z.infer<typeof ChangeSetSchema>;

// What the model returns: the same operations without `expected` / `expectedTitle`.
// The server fills those in from the request Document.
export const ModelOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("addBlock"),
    block: ModelNewBlockSchema,
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({ op: z.literal("updateBlock"), id: z.string().min(1), changes: ModelBlockChangesSchema }),
  z.object({ op: z.literal("deleteBlock"), id: z.string().min(1) }),
  z.object({
    op: z.literal("moveBlock"),
    id: z.string().min(1),
    toIndex: z.number().int().nonnegative(),
  }),
  z.object({ op: z.literal("addRelationship"), relationship: NewRelationshipSchema }),
  z.object({
    op: z.literal("updateRelationship"),
    id: z.string().min(1),
    changes: RelationshipChangesSchema,
  }),
  z.object({ op: z.literal("deleteRelationship"), id: z.string().min(1) }),
  z.object({ op: z.literal("setTitle"), title: z.string().min(1) }),
]);
export type ModelOperation = z.infer<typeof ModelOperationSchema>;

export const MIN_EXPANSION_QUOTE_LENGTH = 3;

function normalizedQuoteLength(text: string): number {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim().length;
}

// Claim that the user explicitly asked to change additional Blocks. Not part of a Change_Set;
// the server verifies the quote against the current user message.
export const ScopeExpansionSchema = z.object({
  targets: z.array(z.string().min(1)).min(1).max(MAX_OPERATIONS),
  userRequestQuote: z
    .string()
    .refine((q) => normalizedQuoteLength(q) >= MIN_EXPANSION_QUOTE_LENGTH, {
      message: `userRequestQuote must have at least ${MIN_EXPANSION_QUOTE_LENGTH} characters`,
    }),
});
export type ScopeExpansion = z.infer<typeof ScopeExpansionSchema>;

// "update" is accepted only for a request that carries `intent: "update"` and `updateBlockIds`
// (design 6.6). The model never picks it on its own.
export const IntentSchema = z.enum(["generate", "edit", "explain", "convert", "extract", "update"]);
export type Intent = z.infer<typeof IntentSchema>;

export const ModelResponseSchema = z.object({
  intent: IntentSchema.optional(),
  // The view the response is for. The server accepts it only if the request allows that view.
  targetView: ViewIdSchema.optional(),
  tabular: z.boolean().optional(),
  reply: z.string().min(1).max(4000),
  operations: z.array(ModelOperationSchema).max(MAX_OPERATIONS),
  scopeExpansion: ScopeExpansionSchema.optional(),
});
export type ModelResponse = z.infer<typeof ModelResponseSchema>;

export const ChatMessageWireSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().max(MAX_MESSAGE_LENGTH),
});
export type ChatMessageWire = z.infer<typeof ChatMessageWireSchema>;

export const ChatRequestSchema = z
  .object({
    message: z.string().max(MAX_MESSAGE_LENGTH),
    document: OmniDocumentSchema,
    view: ViewIdSchema,
    history: z.array(ChatMessageWireSchema).max(MAX_HISTORY),
    selectedContext: z
      .object({ blockIds: z.array(z.string().min(1)).max(MAX_OPERATIONS) })
      .optional(),
    // Only an explicit user action sends these (design 6.6). A chat message never does.
    intent: z.literal("update").optional(),
    updateBlockIds: z.array(z.string().min(1)).max(MAX_OPERATIONS).optional(),
  })
  .superRefine((req, ctx) => {
    const update = req.updateBlockIds;
    if (req.intent === "update" || update !== undefined) {
      const existing = new Set(req.document.blocks.map((b) => b.id));
      const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["updateBlockIds"], message });
      if (req.intent !== "update") issue("updateBlockIds is only allowed with intent update");
      else if (!update || update.length === 0) issue("an update request needs at least one id in updateBlockIds");
      else if (new Set(update).size !== update.length || !update.every((id) => existing.has(id))) {
        issue("updateBlockIds must be unique Block ids of the document");
      }
    }
    const ids = req.selectedContext?.blockIds;
    if (!ids) return;
    const existing = new Set(req.document.blocks.map((b) => b.id));
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id) || !existing.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["selectedContext"],
          message: "selectedContext.blockIds must be unique Block ids of the document",
        });
        return;
      }
      seen.add(id);
    }
  });
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const AssistantResponseSchema = z.object({
  documentId: z.string().min(1),
  reply: z.string().min(1),
  changeSet: ChangeSetSchema,
  scopeExpansion: ScopeExpansionSchema.optional(),
  // What the server decided about the response. Optional, so older servers still validate.
  intent: IntentSchema.optional(),
  targetView: ViewIdSchema.optional(),
  /** For an update response: the blocks the user asked to update (echo of the request). */
  updateBlockIds: z.array(z.string().min(1)).max(MAX_OPERATIONS).optional(),
  /** Plain-language notes about original content the change would touch. */
  warnings: z.array(z.string().max(500)).max(50).optional(),
});
export type AssistantResponse = z.infer<typeof AssistantResponseSchema>;
