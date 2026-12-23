import { Suspense, useEffect, useState } from "react";
import { lazyWithReload } from "../../lib/lazy";
import { runtime } from "../../lib/runtime";
import { useChatStore } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { hasOpenOverlay } from "../../lib/utils";
import { ConfirmDialog } from "../ui/Dialog";
import { Sidebar } from "./Sidebar";
import { Workspace } from "./Workspace";
import { useCloudDialog, useDeleteThread, usePalette, useViewportObserver, useShell, type PaletteMode } from "./shellStore";

const CommandPalette = lazyWithReload(() =>
  import("./CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const CloudWorkspaceDialog = lazyWithReload(() =>
  import("../composer/WorkspacePicker").then((m) => ({ default: m.CloudWorkspaceDialog })),
);

function usePaletteShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((key !== "k" && key !== "p") || e.altKey || e.shiftKey || !(runtime.isMac ? e.metaKey : e.ctrlKey)) return;
      const { open, mode, show, setOpen } = usePalette.getState();
      if (!open && hasOpenOverlay()) return;
      e.preventDefault();
      const next: PaletteMode = key === "p" ? "files" : "all";
      if (open && mode === next) setOpen(false);
      else show(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function DeleteThreadDialog() {
  const threadId = useDeleteThread((s) => s.threadId);
  const requestDelete = useDeleteThread((s) => s.request);
  const deleteThread = useChatStore((s) => s.deleteThread);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <ConfirmDialog
      open={threadId !== null}
      onOpenChange={(next) => {
        if (!next && !deleting) {
          requestDelete(null);
          setError(null);
        }
      }}
      title="Delete thread?"
      description="This permanently deletes this thread and its history. This can't be undone."
      confirmLabel="Delete"
      pending={deleting}
      error={error}
      onConfirm={async () => {
        if (!threadId) return;
        setDeleting(true);
        setError(null);
        try {
          await deleteThread(threadId);
          requestDelete(null);
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setDeleting(false);
        }
      }}
    />
  );
}

export function Frame() {
  useViewportObserver();
  usePaletteShortcuts();
  const setSidebarOpen = useShell((s) => s.setSidebarOpen);
  const paletteOpen = usePalette((s) => s.open);
  const cloudOpen = useCloudDialog((s) => s.open);
  const [paletteMounted, setPaletteMounted] = useState(paletteOpen);
  const [cloudMounted, setCloudMounted] = useState(cloudOpen);
  if (paletteOpen && !paletteMounted) setPaletteMounted(true);
  if (cloudOpen && !cloudMounted) setCloudMounted(true);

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
      {paletteMounted && (
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      )}
      {cloudMounted && (
        <Suspense fallback={null}>
          <CloudWorkspaceDialog />
        </Suspense>
      )}
      <DeleteThreadDialog />
    </>
  );
}
