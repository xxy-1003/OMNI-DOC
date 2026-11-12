
import { Router } from "express";
import {
  mkdir,
  writeFile,
  readFile,
} from "node:fs/promises";
import path from "node:path";

import {
  generateDocumentFromPrompt,
  editDocument,
} from "../services/ai";

import { OmniDocumentSchema } from "../../../shared/document";

const router = Router();

const STORAGE_DIR = path.join(
  process.cwd(),
  "data",
  "documents"
);

// Generate a document using AI
router.post("/generate", async (req, res) => {
  try {
    const prompt = req.body?.prompt;

    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({
        success: false,
        message: "Please provide a prompt.",
      });
    }

    if (prompt.length > 8000) {
      return res.status(400).json({
        success: false,
        message: "Prompt cannot exceed 8000 characters.",
      });
    }

    const document = await generateDocumentFromPrompt(
      prompt.trim()
    );

    await mkdir(STORAGE_DIR, { recursive: true });

    await writeFile(
      path.join(STORAGE_DIR, `${document.id}.json`),
      JSON.stringify(document, null, 2),
      "utf-8"
    );

    res.status(201).json({
      success: true,
      message: "AI document generated successfully.",
      document,
    });
  } catch (error) {
    console.error("AI generation error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to generate document using AI.",
    });
  }
});

// Edit an existing document
router.post("/edit", async (req, res) => {
  try {
    const { documentId, instruction } = req.body ?? {};

    if (
      typeof documentId !== "string" ||
      !documentId.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Please provide a document ID.",
      });
    }

    if (
      typeof instruction !== "string" ||
      !instruction.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Please provide an editing instruction.",
      });
    }

    if (instruction.length > 8000) {
      return res.status(400).json({
        success: false,
        message: "Instruction cannot exceed 8000 characters.",
      });
    }

    const filePath = path.join(
      STORAGE_DIR,
      `${documentId}.json`
    );

    const fileContent = await readFile(filePath, "utf-8");
    const existingDocument = OmniDocumentSchema.parse(
      JSON.parse(fileContent)
    );

    const updatedDocument = await editDocument(
      existingDocument,
      instruction.trim()
    );

    await writeFile(
      filePath,
      JSON.stringify(updatedDocument, null, 2),
      "utf-8"
    );

    res.json({
      success: true,
      message: "Document edited successfully.",
      document: updatedDocument,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return res.status(404).json({
        success: false,
        message: "Document not found.",
      });
    }

    console.error("AI editing error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to edit document.",
    });
  }
});

export default router;
