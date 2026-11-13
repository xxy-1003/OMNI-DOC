import "dotenv/config";
import express from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, readdir, unlink } from "node:fs/promises"; import path from "node:path";
import aiRouter from "./routes/ai";

import { OmniDocumentSchema } from "../../shared/document";

const app = express();
const PORT = 3001;

// Storage location
const STORAGE_DIR = path.join(
  process.cwd(),
  "data",
  "documents"
);
// Middleware
app.use(cors());
app.use(express.json());
app.use("/api/ai", aiRouter);

// Ensure storage folder exists
async function ensureStorage() {
  await mkdir(STORAGE_DIR, { recursive: true });
}

// Validate document ID
function isValidId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

// Get document file path
function getDocumentPath(id: string): string {
  return path.join(STORAGE_DIR, `${id}.json`);
}

// Welcome route
app.get("/", (_req, res) => {
  res.json({
    message: "Welcome to OMNI API!",
    status: "Server is running",
  });
});

// Health check
app.get("/api/health", (_req, res) => {
  res.json({
    success: true,
    message: "OMNI backend is healthy!",
  });
});

// Create a new document
app.post("/api/documents", async (req, res) => {
  try {
    const now = new Date().toISOString();

    const document = OmniDocumentSchema.parse({
      id: randomUUID(),
      title: req.body.title || "Untitled document",
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
      blocks: [],
      relationships: [],
      views: {},
    });

    await ensureStorage();

    await writeFile(
      getDocumentPath(document.id),
      JSON.stringify(document, null, 2),
      "utf-8"
    );

    res.status(201).json({
      success: true,
      document,
    });
  } catch (error) {
    console.error("Create document error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to create document.",
    });
  }
});

// List all documents
app.get("/api/documents", async (_req, res) => {
  try {
    await ensureStorage();

    const files = await readdir(STORAGE_DIR);
    const documents = [];

    for (const file of files) {
      if (!file.endsWith(".json")) continue;

      try {
        const content = await readFile(
          path.join(STORAGE_DIR, file),
          "utf-8"
        );

        documents.push(OmniDocumentSchema.parse(JSON.parse(content)));
      } catch (error) {
        console.error(`Unable to read ${file}:`, error);
      }
    }

    res.json({
      success: true,
      documents,
    });
  } catch (error) {
    console.error("List documents error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to retrieve documents.",
    });
  }
});

// Retrieve one document
app.get("/api/documents/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid document ID.",
      });
    }

    const content = await readFile(getDocumentPath(id), "utf-8");
    const document = OmniDocumentSchema.parse(JSON.parse(content));

    res.json({
      success: true,
      document,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return res.status(404).json({
        success: false,
        message: "Document not found.",
      });
    }

    console.error("Retrieve document error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to retrieve document.",
    });
  }
});

// Update and save a document
app.put("/api/documents/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid document ID.",
      });
    }

    const existingContent = await readFile(
      getDocumentPath(id),
      "utf-8"
    );

    const existingDocument = OmniDocumentSchema.parse(
      JSON.parse(existingContent)
    );

    if (req.body.id !== id) {
      return res.status(400).json({
        success: false,
        message: "Document ID does not match.",
      });
    }

    const document = OmniDocumentSchema.parse({
      ...req.body,
      createdAt: existingDocument.createdAt,
      updatedAt: new Date().toISOString(),
    });

    await writeFile(
      getDocumentPath(id),
      JSON.stringify(document, null, 2),
      "utf-8"
    );

    res.json({
      success: true,
      message: "Document saved successfully.",
      document,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return res.status(404).json({
        success: false,
        message: "Document not found.",
      });
    }

    console.error("Save document error:", error);

    res.status(400).json({
      success: false,
      message: "Unable to save document.",
    });
  }
});


/* Delete a document */
app.delete("/api/documents/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid document ID.",
      });
    }

    await unlink(getDocumentPath(id));

    res.json({
      success: true,
      message: "Document deleted successfully.",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return res.status(404).json({
        success: false,
        message: "Document not found.",
      });
    }

    console.error("Delete document error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to delete document.",
    });
  }
});


// Start server
app.listen(PORT, () => {
  console.log(`OMNI server running at http://localhost:${PORT}`);
});
