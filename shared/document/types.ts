import { z } from "zod";
import { OmniDocumentSchema } from "./schema";

// Main OMNI document type
export type OmniDocument = z.infer<typeof OmniDocumentSchema>;

// Supported content types
export type BlockType = OmniDocument["blocks"][number]["type"];

// Individual content block
export type ContentBlock = OmniDocument["blocks"][number];

// Relationship between content blocks
export type Relationship = OmniDocument["relationships"][number];

// Position of a visual node
export type NodePosition = {
  x: number;
  y: number;
};

// Settings for different perspectives
export type ViewSettings = OmniDocument["views"];