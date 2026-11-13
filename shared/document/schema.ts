import { z } from "zod";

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

// Individual content block
const ContentBlockSchema = z.object({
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
});

// Relationship between content blocks
const RelationshipSchema = z.object({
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
});

// Node position
const NodePositionSchema = z.object({
  x: z.number(),
  y: z.number(),
});

// View settings
const ViewSettingsSchema = z.object({
  mindMap: z.object({
    nodePositions: z.record(z.string(), NodePositionSchema),
  }).optional(),

  flowchart: z.object({
    nodePositions: z.record(z.string(), NodePositionSchema),
  }).optional(),
});

// Main OMNI document
export const OmniDocumentSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  schemaVersion: z.number().int().positive(),

  createdAt: z.string(),
  updatedAt: z.string(),

  blocks: z.array(ContentBlockSchema),
  relationships: z.array(RelationshipSchema),

  views: ViewSettingsSchema,
});