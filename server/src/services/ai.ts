
import { randomUUID } from "node:crypto";
import { OmniDocumentSchema } from "../../../shared/document";

// Temporary mock AI document generator
export async function generateDocumentFromPrompt(prompt: string) {
  const now = new Date().toISOString();

  const title =
    prompt.trim().split(/[.!?\n]/)[0].slice(0, 80) ||
    "Untitled Document";

  const document = OmniDocumentSchema.parse({
    id: randomUUID(),
    title,
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,

    blocks: [
      {
        id: randomUUID(),
        type: "heading",
        content: "Introduction",
      },
      {
        id: randomUUID(),
        type: "paragraph",
        content: `This document explores the topic: ${prompt.trim()}. It provides an overview of the subject and introduces its key concepts.`,
      },
      {
        id: randomUUID(),
        type: "heading",
        content: "Key Points",
      },
      {
        id: randomUUID(),
        type: "list",
        content:
          "Overview of the topic\nImportant concepts and information\nPractical applications and examples\nPotential benefits and challenges",
      },
      {
        id: randomUUID(),
        type: "heading",
        content: "Conclusion",
      },
      {
        id: randomUUID(),
        type: "paragraph",
        content:
          "In conclusion, understanding this topic helps provide a foundation for further learning, discussion and practical application.",
      },
    ],

    relationships: [],
    views: {},
  });

  return document;
}


export async function editDocument(
  document: import("../../../shared/document").OmniDocument,
  instruction: string
) {
  const now = new Date().toISOString();

  const updatedDocument = {
    ...document,
    updatedAt: now,
    blocks: [
      ...document.blocks,
      {
        id: randomUUID(),
        type: "paragraph" as const,
        content: `AI editing request: ${instruction.trim()}`,
      },
    ],
  };

  return OmniDocumentSchema.parse(updatedDocument);
}
