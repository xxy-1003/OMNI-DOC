import { useEffect, useRef, useState } from "react";
import "./omni.css";

import { useDocumentStore } from "./store/documentStore";
import { AppShell, type AppMode } from "./components/shell/AppShell";
import { MindMapView } from "./components/mindmap/MindMapView";
import { FlowchartView } from "./components/flowchart/FlowchartView";
import { TextView } from "./components/text/TextView";
import { GridView } from "./components/grid/GridView";
import { parseAppMode } from "./components/shell/viewMode";
import { prepareViewSwitch } from "./components/shared/viewSwitch";
import { translateSelectionForSwitch } from "./components/shared/switchSelection";
import { useNavigationStore } from "./store/navigationStore";
import { useSelectionStore } from "./store/selectionStore";
import { AuthGate } from "./components/auth/AuthGate";

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

// The signed-in (or local) app. It mounts only after the auth gate lets it through, so a hosted
// signed-out visitor never triggers a document load.
function MainApp() {
  const [mode, setMode] = useState<AppMode>("mindmap");
  const loadDocuments = useDocumentStore((s) => s.loadDocuments);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  // Commit any in-progress editor drafts into the canonical document before
  // the current view unmounts. If a draft can't be committed, stay in the
  // current view so it remains visible and can be retried or discarded.
  const handleModeChange = (next: AppMode) => {
    if (!prepareViewSwitch()) return;
    const target = parseAppMode(next);
    translateSelectionForSwitch(mode, target);
    setMode(target);
  };

  // "Open source" from a derived node: show Text and select the source block.
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(
    () =>
      useNavigationStore.subscribe((state) => {
        const request = state.openSourceRequest;
        if (!request) return;
        useNavigationStore.getState().clearOpenSource();
        if (modeRef.current !== "text") {
          if (!prepareViewSwitch()) return;
          translateSelectionForSwitch(modeRef.current, "text");
          setMode("text");
        }
        const { blockId } = request;
        if (blockId) {
          useSelectionStore.getState().setSelection([blockId]);
          window.requestAnimationFrame(() => {
            window.document.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`)?.scrollIntoView?.({ block: "center" });
          });
        } else {
          useSelectionStore.getState().clearSelection();
        }
      }),
    [],
  );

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

function App() {
  return (
    <AuthGate>
      <MainApp />
    </AuthGate>
  );
}

export default App;
