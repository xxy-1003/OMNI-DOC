
import type { OmniDocument } from "../../../shared/document";
import {
  buildGenerationPrompt,
  buildEditPrompt,
  finalizeGeneratedDocument,
  finalizeEditedDocument,
} from "./aiPrompt";
import type { AIProvider } from "./aiProvider";

export const MODEL = "gemini-3.5-flash-lite";

/**
 * Generate a JSON response through the given provider. The caller passes the
 * gateway's provider-shaped view, so limits, budget and the breaker apply.
 * This module never talks to the SDK.
 */
async function generateJsonVia(provider: AIProvider, prompt: string): Promise<unknown> {
  const responseText = await provider.generateJson({ prompt, signal: new AbortController().signal });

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
  prompt: string,
  provider: AIProvider
): Promise<OmniDocument> {
  const now = new Date().toISOString();
  const aiPrompt = buildGenerationPrompt(prompt, now);
  const result = await generateJsonVia(provider, aiPrompt);
  return finalizeGeneratedDocument(result, now);
}

// Edit an existing OMNI document
export async function editDocument(
  document: OmniDocument,
  instruction: string,
  provider: AIProvider
): Promise<OmniDocument> {
  const now = new Date().toISOString();
  const aiPrompt = buildEditPrompt(document, instruction);
  const result = await generateJsonVia(provider, aiPrompt);
  return finalizeEditedDocument(document, result, now);
}
