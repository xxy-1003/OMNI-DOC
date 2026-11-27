/**
 * Deterministic prompt-building and response-processing functions for the
 * Gemini AI service.
 *
 * These functions contain no I/O and do not depend on @google/genai, so they
 * can be unit-tested directly.  The async Gemini API call lives in ai.ts;
 * ai.ts calls these functions before and after that call.
 */

import { randomUUID } from "node:crypto";
import { OmniDocumentSchema, StrictOmniDocumentSchema } from "../../../shared/document";
import type { OmniDocument } from "../../../shared/document";

// ---------------------------------------------------------------------------
// Prompt construction
// ---------------------------------------------------------------------------

/**
 * Build the prompt sent to Gemini for document generation.
 *
 * The prompt includes the canonical document JSON structure with examples
 * of `level` on headings and `ordered` on lists, plus rules that instruct
 * Gemini to use these fields only on the applicable block types.
 */
export function buildGenerationPrompt(prompt: string, now: string): string {
  return `
You are OMNI, an intelligent document generation assistant.

Create a useful, well-structured document based on this user request:

${prompt}

Return ONLY a valid JSON object following this exact structure:

{
  "id": "temporary-document-id",
  "title": "Document title",
  "schemaVersion": 1,
  "createdAt": "${now}",
  "updatedAt": "${now}",
  "blocks": [
    {
      "id": "block-1",
      "type": "heading",
      "content": "Introduction",
      "level": 1
    },
    {
      "id": "block-2",
      "type": "paragraph",
      "content": "Introduction content"
    },
    {
      "id": "block-3",
      "type": "list",
      "content": ["First point", "Second point"],
      "ordered": false
    }
  ],
  "relationships": [],
  "views": {}
}

Rules:
1. Use only these block types:
   heading, paragraph, list, table, concept, process, decision.
2. Every block must have a unique non-empty ID.
3. Block content must be a string, an array of strings, or an object.
4. Relationships must reference existing block IDs.
5. Relationship types can only be:
   parent-child, related, next, branch.
6. Each relationship needs an ID, sourceBlockId,
   targetBlockId and type.
7. Use an empty array if there are no relationships.
8. Use an empty object for views.
9. Generate meaningful content, not placeholder text.
10. Include a suitable title and a logical document structure.
11. Do not include Markdown code fences or explanations.
12. For heading blocks, include "level": 1 (main heading), 2 (subheading),
   or 3 (sub-subheading). Absent defaults to 1.
13. For list blocks, include "ordered": true for numbered lists or
   "ordered": false for bulleted lists. Absent defaults to bulleted.
14. Do not add "level" or "ordered" to block types that do not use them
   (paragraph, table, concept, process, decision).
`;
}

/**
 * Build the prompt sent to Gemini for document editing.
 *
 * The full document JSON (including any `level` and `ordered` fields) is
 * embedded so Gemini can see the existing structure.  The rules instruct
 * Gemini to preserve these fields and not add them to non-applicable types.
 */
export function buildEditPrompt(
  document: OmniDocument,
  instruction: string
): string {
  return `
You are OMNI, an intelligent document editing assistant.

The user wants to modify the following document.

CURRENT DOCUMENT:
${JSON.stringify(document, null, 2)}

USER'S EDITING INSTRUCTION:
${instruction}

Return the COMPLETE updated document as valid JSON.

Important rules:
1. Follow the user's editing instruction carefully.
2. Preserve the document's existing ID.
3. Preserve createdAt and schemaVersion.
4. Preserve existing content unless the instruction
   asks you to modify or remove it.
5. Keep block IDs consistent for unchanged blocks.
6. Update relationships if blocks are added or removed.
7. Use only supported block types:
   heading, paragraph, list, table, concept, process, decision.
8. Keep all required document fields.
9. Do not include Markdown code fences or explanations.
10. Preserve the "level" field on heading blocks and the "ordered" field
   on list blocks when they exist, unless the instruction asks you to
   change them. Do not add these fields to other block types.

Return the complete document, not just the modified blocks.
`;
}

// ---------------------------------------------------------------------------
// Response processing
// ---------------------------------------------------------------------------

/**
 * Validate Gemini's generation output and override metadata for a new
 * document.
 *
 *  - Validates the AI response against the canonical schema (throws on
 *    invalid structure, invalid block types, out-of-range `level`, etc.).
 *  - Replaces the AI-generated id with a fresh UUID.
 *  - Sets schemaVersion to 1 and timestamps to `now`.
 *
 * Block content — including `level` and `ordered` — comes entirely from the
 * AI output; only identity and metadata fields are overridden.
 */
export function finalizeGeneratedDocument(
  aiResult: unknown,
  now: string
): OmniDocument {
  const generatedDocument = StrictOmniDocumentSchema.parse(aiResult);

  return StrictOmniDocumentSchema.parse({
    ...generatedDocument,
    id: randomUUID(),
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * Validate Gemini's editing output and preserve the original document's
 * identity fields.
 *
 *  - Validates the AI response against the canonical schema (throws on
 *    invalid structure, invalid block types, out-of-range `level`, etc.).
 *  - Preserves the original document's id, schemaVersion, and createdAt
 *    (so the edited document replaces the original, not a new document).
 *  - Sets updatedAt to `now`.
 *
 * Block content — including `level` and `ordered` — comes entirely from the
 * AI output; the prompt instructs Gemini to preserve existing values.
 */
export function finalizeEditedDocument(
  original: OmniDocument,
  aiResult: unknown,
  now: string
): OmniDocument {
  const editedDocument = OmniDocumentSchema.parse(aiResult);

  return OmniDocumentSchema.parse({
    ...editedDocument,
    id: original.id,
    schemaVersion: original.schemaVersion,
    createdAt: original.createdAt,
    updatedAt: now,
  });
}
