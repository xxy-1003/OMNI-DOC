import { useEffect, useState } from "react";
import "./omni.css";

import { useDocumentStore } from "./store/documentStore";
import { AppShell, type AppMode } from "./components/shell/AppShell";
import { DocumentControls } from "./components/shell/DocumentControls";
import { MindMapView } from "./components/mindmap/MindMapView";
import { FlowchartView } from "./components/flowchart/FlowchartView";
import { ReplView } from "./components/repl/ReplView";

// ---------------------------------------------------------------------------
// Placeholder panels — slots for Person 2 to drop in Text and Grid views
// ---------------------------------------------------------------------------

function TextViewPlaceholder() {
  return (
    <div className="view-placeholder">
      <h2>Text View</h2>
      <p>Person 2's text editor will appear here.</p>
    </div>
  );
}

function GridViewPlaceholder() {
  return (
    <div className="view-placeholder">
      <h2>Grid View</h2>
      <p>Person 2's grid/table editor will appear here.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

function App() {
  const [mode, setMode] = useState<AppMode>("mindmap");
  const loadDocuments = useDocumentStore((s) => s.loadDocuments);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  const renderMode = () => {
    switch (mode) {
      case "text":
        return <TextViewPlaceholder />;
      case "grid":
        return <GridViewPlaceholder />;
      case "mindmap":
        return <MindMapView />;
      case "flowchart":
        return <FlowchartView />;
      case "repl":
        return <ReplView />;
      default:
        return <TextViewPlaceholder />;
    }
  };

  return (
    <AppShell mode={mode} onModeChange={setMode}>
      {/* Document controls are shown only in the text mode slot
          and also accessible via a floating panel in other modes.
          Keeping them in the "text" placeholder until Person 2
          replaces that panel. */}
      {mode === "text" ? <DocumentControls /> : renderMode()}
    </AppShell>
  );
}

export default App;
