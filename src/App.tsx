import { useEffect, useState } from "react";
import "./omni.css";

import { useDocumentStore } from "./store/documentStore";
import { AppShell, type AppMode } from "./components/shell/AppShell";
import { MindMapView } from "./components/mindmap/MindMapView";
import { FlowchartView } from "./components/flowchart/FlowchartView";
import { ReplView } from "./components/repl/ReplView";
import { TextView } from "./components/text/TextView";
import { GridView } from "./components/grid/GridView";
import { flushPendingEdits } from "./components/shared/pendingEdits";

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

function App() {
  const [mode, setMode] = useState<AppMode>("mindmap");
  const loadDocuments = useDocumentStore((s) => s.loadDocuments);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  // Commit any in-progress editor drafts into the canonical document before
  // the current view unmounts, so switching views never loses changes.
  const handleModeChange = (next: AppMode) => {
    flushPendingEdits();
    setMode(next);
  };

  const renderMode = () => {
    switch (mode) {
      case "text":
        return <TextView />;
      case "grid":
        return <GridView />;
      case "mindmap":
        return <MindMapView />;
      case "flowchart":
        return <FlowchartView />;
      case "repl":
        return <ReplView />;
      default:
        return <TextView />;
    }
  };

  return (
    <AppShell mode={mode} onModeChange={handleModeChange}>
      {/* Document controls are available inside the Text view (always shown
          when no saved document is open, otherwise via a toggle). */}
      {renderMode()}
    </AppShell>
  );
}

export default App;
