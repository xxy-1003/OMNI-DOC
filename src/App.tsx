
import { useEffect, useState } from "react";
import { useDocumentStore } from "./store/documentStore";

function App() {
  const [title, setTitle] = useState("My First OMNI Document");
  const [paragraph, setParagraph] = useState(
    "This is my first paragraph in OMNI."
  );
  const [prompt, setPrompt] = useState(
    "Create a document about the benefits of artificial intelligence in education."
  );
  const [instruction, setInstruction] = useState(
    "Add more details to this document."
  );

  const {
    document,
    documents,
    isLoading,
    isSaving,
    error,
    createDocument,
    loadDocuments,
    openDocument,
    addContentBlock,
    generateAIDocument,
    editAIDocument,
  } = useDocumentStore();

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  const isDocumentSaved = documents.some(
    (item) => item.id === document.id
  );

  return (
    <div
      style={{
        maxWidth: "900px",
        margin: "40px auto",
        padding: "24px",
        fontFamily: "Arial, sans-serif",
      }}
    >
      <h1>OMNI</h1>
      <h2>Document Integration Test</h2>

      <p>
        Backend status: Connected if this page can load and save documents.
      </p>

      <hr />

      <h3>1. Create a Document</h3>

      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Enter document title"
        style={{ padding: "10px", width: "70%" }}
      />

      <button
        onClick={() => createDocument(title)}
        disabled={isLoading || !title.trim()}
        style={{ padding: "10px", marginLeft: "10px" }}
      >
        Create Document
      </button>

      <hr />

      <h3>2. Add a Paragraph</h3>

      <textarea
        value={paragraph}
        onChange={(event) => setParagraph(event.target.value)}
        rows={3}
        style={{ width: "100%", padding: "10px" }}
      />

      <button
        onClick={() => addContentBlock("paragraph", paragraph)}
        disabled={!isDocumentSaved || isSaving || !paragraph.trim()}
        style={{ padding: "10px", marginTop: "10px" }}
      >
        Add Paragraph and Save
      </button>

      {!isDocumentSaved && (
        <p style={{ color: "#b45309" }}>
          Create or open a saved document before adding content.
        </p>
      )}

      <hr />

      <h3>3. AI Document Generation</h3>

      <p>Enter a prompt to generate a structured document.</p>

      <textarea
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        rows={4}
        style={{ width: "100%", padding: "10px" }}
        placeholder="Describe the document you want AI to create..."
      />

      <button
        onClick={() => generateAIDocument(prompt)}
        disabled={isLoading || !prompt.trim()}
        style={{ padding: "10px", marginTop: "10px" }}
      >
        {isLoading ? "Generating..." : "Generate AI Document"}
      </button>

      <hr />

      <h3>4. AI Document Editing</h3>

      <p>Give an instruction to edit the currently opened document.</p>

      <textarea
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
        rows={3}
        style={{ width: "100%", padding: "10px" }}
        placeholder="Enter your editing instruction..."
      />

      <button
        onClick={() => editAIDocument(instruction)}
        disabled={
          !isDocumentSaved ||
          isLoading ||
          !instruction.trim()
        }
        style={{ padding: "10px", marginTop: "10px" }}
      >
        {isLoading ? "Editing..." : "Edit with AI"}
      </button>

      {!isDocumentSaved && (
        <p style={{ color: "#b45309" }}>
          Generate, create or open a saved document before using AI editing.
        </p>
      )}

      <hr />

      <h3>5. Current Document</h3>

      <p>
        <strong>Title:</strong> {document.title}
      </p>

      <p>
        <strong>ID:</strong> {document.id}
      </p>

      <p>
        <strong>Blocks:</strong> {document.blocks.length}
      </p>

      {document.blocks.map((block) => (
        <div
          key={block.id}
          style={{
            padding: "12px",
            marginBottom: "10px",
            background: "#f3f4f6",
            borderRadius: "8px",
          }}
        >
          <strong>{block.type}</strong>
          <p>
            {typeof block.content === "string"
              ? block.content
              : JSON.stringify(block.content)}
          </p>
        </div>
      ))}

      <hr />

      <h3>6. Saved Documents</h3>

      <button
        onClick={loadDocuments}
        disabled={isLoading}
        style={{ padding: "10px", marginBottom: "12px" }}
      >
        Refresh Document List
      </button>

      {documents.length === 0 && <p>No saved documents found.</p>}

      {documents.map((item) => (
        <div
          key={item.id}
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "12px",
            marginBottom: "8px",
            background: "#f3f4f6",
            borderRadius: "8px",
          }}
        >
          <span>{item.title}</span>

          <button
            onClick={() => openDocument(item.id)}
            disabled={isLoading}
          >
            Open
          </button>
        </div>
      ))}

      <hr />

      <p>
        <strong>Status:</strong>{" "}
        {isLoading
          ? "Loading..."
          : isSaving
            ? "Saving..."
            : error
              ? `Error: ${error}`
              : "Ready"}
      </p>
    </div>
  );
}

export default App;
