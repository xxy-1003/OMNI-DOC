
import { randomUUID } from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import {
  OmniDocumentSchema,
  type OmniDocument,
} from "../../../shared/document";

const MODEL = "gemini-3.5-flash-lite";
// Generate a JSON response using Gemini
async function generateWithGemini(prompt: string): Promise<unknown> {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is missing from server/.env");
  }

  const ai = new GoogleGenAI({ apiKey });

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });

  const responseText = response.text;

  if (!responseText) {
    throw new Error("Gemini returned an empty response.");
  }

  try {
    return JSON.parse(responseText);
  } catch {
    throw new Error("Gemini returned invalid JSON.");
  }
}

// Generate a new OMNI document
export async function generateDocumentFromPrompt(
  prompt: string
): Promise<OmniDocument> {
  const now = new Date().toISOString();

  const aiPrompt = `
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
      "content": "Introduction"
    },
    {
      "id": "block-2",
      "type": "paragraph",
      "content": "Introduction content"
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
`;

  const result = await generateWithGemini(aiPrompt);

  const generatedDocument = OmniDocumentSchema.parse(result);

  return OmniDocumentSchema.parse({
    ...generatedDocument,
    id: randomUUID(),
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
  });
}

// Edit an existing OMNI document using Gemini
export async function editDocument(
  document: OmniDocument,
  instruction: string
): Promise<OmniDocument> {
  const now = new Date().toISOString();

  const aiPrompt = `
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

Return the complete document, not just the modified blocks.
`;

  const result = await generateWithGemini(aiPrompt);

  const editedDocument = OmniDocumentSchema.parse(result);

  return OmniDocumentSchema.parse({
    ...editedDocument,
    id: document.id,
    schemaVersion: document.schemaVersion,
    createdAt: document.createdAt,
    updatedAt: now,
  });
}
