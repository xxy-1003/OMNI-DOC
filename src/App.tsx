import { useEffect, useState } from "react";
import "./omni.css";

import { useDocumentStore } from "./store/documentStore";
import { AppShell, type AppMode } from "./components/shell/AppShell";
import { MindMapView } from "./components/mindmap/MindMapView";
import { FlowchartView } from "./components/flowchart/FlowchartView";
import { ReplView } from "./components/repl/ReplView";
import { TextView } from "./components/text/TextView";
import { GridView } from "./components/grid/GridView";
import { prepareViewSwitch } from "./components/shared/viewSwitch";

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
  // the current view unmounts. If a draft can't be committed, stay in the
  // current view so it remains visible and can be retried or discarded.
  const handleModeChange = (next: AppMode) => {
    if (prepareViewSwitch()) setMode(next);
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
