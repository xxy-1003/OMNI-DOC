
import type { OmniDocument } from "@shared/document";

const API_URL = "http://localhost:3001";

// Check backend connection
export async function checkBackendHealth() {
  const response = await fetch(`${API_URL}/api/health`);

  if (!response.ok) {
    throw new Error("Unable to connect to OMNI backend");
  }

  return response.json();
}

// Create a new document
export async function createDocument(title: string) {
  const response = await fetch(`${API_URL}/api/documents`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title }),
  });

  if (!response.ok) {
    throw new Error("Failed to create document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}

// Get all documents
export async function getAllDocuments() {
  const response = await fetch(`${API_URL}/api/documents`);

  if (!response.ok) {
    throw new Error("Failed to retrieve documents");
  }

  const data = await response.json();
  return data.documents as OmniDocument[];
}

// Get one document
export async function getDocument(id: string) {
  const response = await fetch(`${API_URL}/api/documents/${id}`);

  if (!response.ok) {
    throw new Error("Failed to retrieve document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}

// Save an existing document
export async function saveDocument(document: OmniDocument) {
  const response = await fetch(
    `${API_URL}/api/documents/${document.id}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(document),
    }
  );

  if (!response.ok) {
    throw new Error("Failed to save document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}


// Generate a document using AI
export async function generateAIDocument(prompt: string) {
  const response = await fetch(`${API_URL}/api/ai/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prompt }),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to generate document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}

// Edit an existing document using AI
export async function editAIDocument(
  documentId: string,
  instruction: string
) {
  const response = await fetch(`${API_URL}/api/ai/edit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      documentId,
      instruction,
    }),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Failed to edit document");
  }

  const data = await response.json();
  return data.document as OmniDocument;
}
