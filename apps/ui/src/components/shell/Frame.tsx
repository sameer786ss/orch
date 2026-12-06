import { Sidebar } from "./Sidebar";
import { useShell, useViewportObserver } from "./shellStore";
import { Workspace } from "./Workspace";

export function Frame() {
  useViewportObserver();
  const setSidebarOpen = useShell((s) => s.setSidebarOpen);

  return (
    <>
      <Sidebar />
      <div
        className="side-scrim"
        aria-hidden="true"
        onClick={() => setSidebarOpen(false)}
      />
      <main className="pane main">
        <Workspace />
      </main>
    </>
  );
}
