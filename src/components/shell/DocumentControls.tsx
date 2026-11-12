import { useState } from "react";
import { useDocumentStore } from "../../store/documentStore";

/**
 * Document creation + AI controls panel.
 * Keeps all the original App.tsx functionality in one dedicated component
 * so Person 2 can place it anywhere without touching App.tsx.
 */
export function DocumentControls() {
  const [title, setTitle] = useState("My First OMNI Document");
  const [paragraph, setParagraph] = useState("This is my first paragraph in OMNI.");
  const [prompt, setPrompt] = useState(
    "Create a document about the benefits of artificial intelligence in education."
  );
  const [instruction, setInstruction] = useState("Add more details to this document.");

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

  const isDocumentSaved = documents.some((item) => item.id === document.id);

  return (
    <div className="doc-controls">
      <h2>Document Controls</h2>

      <section>
        <h3>Create a Document</h3>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Enter document title"
          className="doc-controls__input"
        />
        <button
          onClick={() => createDocument(title)}
          disabled={isLoading || !title.trim()}
          className="doc-controls__btn"
        >
          Create Document
        </button>
      </section>

      <section>
        <h3>Add a Paragraph</h3>
        <textarea
          value={paragraph}
          onChange={(e) => setParagraph(e.target.value)}
          rows={3}
          className="doc-controls__textarea"
        />
        <button
          onClick={() => { void addContentBlock("paragraph", paragraph).catch(() => {}); }}
          disabled={!isDocumentSaved || isSaving || !paragraph.trim()}
          className="doc-controls__btn"
        >
          Add Paragraph and Save
        </button>
        {!isDocumentSaved && (
          <p className="doc-controls__warn">
            Create or open a saved document before adding content.
          </p>
        )}
      </section>

      <section>
        <h3>AI Document Generation</h3>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={4}
          className="doc-controls__textarea"
          placeholder="Describe the document you want AI to create…"
        />
        <button
          onClick={() => generateAIDocument(prompt)}
          disabled={isLoading || !prompt.trim()}
          className="doc-controls__btn"
        >
          {isLoading ? "Generating…" : "Generate AI Document"}
        </button>
      </section>

      <section>
        <h3>AI Document Editing</h3>
        <textarea
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          rows={3}
          className="doc-controls__textarea"
          placeholder="Enter your editing instruction…"
        />
        <button
          onClick={() => editAIDocument(instruction)}
          disabled={!isDocumentSaved || isLoading || !instruction.trim()}
          className="doc-controls__btn"
        >
          {isLoading ? "Editing…" : "Edit with AI"}
        </button>
        {!isDocumentSaved && (
          <p className="doc-controls__warn">
            Generate, create or open a saved document before using AI editing.
          </p>
        )}
      </section>

      <section>
        <h3>Saved Documents</h3>
        <button
          onClick={loadDocuments}
          disabled={isLoading}
          className="doc-controls__btn"
        >
          Refresh List
        </button>
        {documents.length === 0 && <p>No saved documents found.</p>}
        {documents.map((item) => (
          <div key={item.id} className="doc-controls__doc-row">
            <span>{item.title}</span>
            <button
              onClick={() => openDocument(item.id)}
              disabled={isLoading}
            >
              Open
            </button>
          </div>
        ))}
      </section>

      {error && (
        <p className="doc-controls__error">Error: {error}</p>
      )}

      <section>
        <h3>Current Document</h3>
        <p><strong>Title:</strong> {document.title}</p>
        <p><strong>ID:</strong> {document.id}</p>
        <p><strong>Blocks:</strong> {document.blocks.length}</p>
        <p><strong>Relationships:</strong> {document.relationships.length}</p>
        {document.blocks.map((block) => (
          <div key={block.id} className="doc-controls__block-preview">
            <strong>{block.type}</strong>
            <span>
              {typeof block.content === "string"
                ? block.content
                : JSON.stringify(block.content)}
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}
