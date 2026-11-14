
import { GoogleGenAI } from "@google/genai";
import type { OmniDocument } from "../../../shared/document";
import {
  buildGenerationPrompt,
  buildEditPrompt,
  finalizeGeneratedDocument,
  finalizeEditedDocument,
} from "./aiPrompt";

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
  const aiPrompt = buildGenerationPrompt(prompt, now);
  const result = await generateWithGemini(aiPrompt);
  return finalizeGeneratedDocument(result, now);
}

// Edit an existing OMNI document using Gemini
export async function editDocument(
  document: OmniDocument,
  instruction: string
): Promise<OmniDocument> {
  const now = new Date().toISOString();
  const aiPrompt = buildEditPrompt(document, instruction);
  const result = await generateWithGemini(aiPrompt);
  return finalizeEditedDocument(document, result, now);
}
