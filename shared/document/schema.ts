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