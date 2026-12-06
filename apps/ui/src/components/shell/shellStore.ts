import { useEffect } from "react";
import { create } from "zustand";

export type AppView = "chat" | "integrations";
export type ViewportClass = "compact" | "medium" | "expanded";

function computeViewportClass(): ViewportClass {
  if (typeof window === "undefined") return "expanded";
  const w = window.innerWidth;
  if (w <= 640) return "compact";
  if (w <= 1007) return "medium";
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
  sidebarOpen: initialViewport === "expanded",
  view: "chat",
  viewportClass: initialViewport,
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setView: (view) => set({ view }),
  setViewportClass: (viewportClass) =>
    set((prev) => {
      if (prev.viewportClass === viewportClass) return prev;
      // Automatically collapse sidebar into overlay when crossing down from expanded,
      // and restore permanent sidebar when returning to expanded.
      const nextSidebarOpen =
        viewportClass === "expanded" && prev.viewportClass !== "expanded"
          ? true
          : viewportClass !== "expanded" && prev.viewportClass === "expanded"
            ? false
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
