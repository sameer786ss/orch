import { useEffect } from "react";
import { create } from "zustand";

export type AppView = "chat" | "integrations";
export type ViewportClass = "compact" | "medium" | "expanded";

function computeViewportClass(): ViewportClass {
  if (typeof window === "undefined") return "expanded";
  const w = window.innerWidth;
  if (w <= 640) return "compact";
  if (w <= 1024) return "medium";
  return "expanded";
}

interface ShellStore {
  sidebarOpen: boolean;
  view: AppView;
  viewportClass: ViewportClass;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setView: (view: AppView) => void;
  setViewportClass: (vc: ViewportClass) => void;
}

const initialViewport = computeViewportClass();

export const useShell = create<ShellStore>((set) => ({
  // On desktop and medium viewports (>640px), sidebar pushes the workspace and starts open.
  // Only on compact mobile phones (<=640px) does it start closed as a slide-over drawer.
  sidebarOpen: initialViewport !== "compact",
  view: "chat",
  viewportClass: initialViewport,
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setView: (view) => set({ view }),
  setViewportClass: (viewportClass) =>
    set((prev) => {
      if (prev.viewportClass === viewportClass) return prev;
      const nextSidebarOpen =
        viewportClass === "compact"
          ? false
          : prev.viewportClass === "compact"
            ? true
            : prev.sidebarOpen;
      return { viewportClass, sidebarOpen: nextSidebarOpen };
    }),
}));

export function useViewportObserver(): void {
  const setViewportClass = useShell((s) => s.setViewportClass);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportClass(computeViewportClass());
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [setViewportClass]);
}
