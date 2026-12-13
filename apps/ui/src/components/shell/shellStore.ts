import { useEffect } from "react";
import { create } from "zustand";
import { runtime, type RuntimeAppView } from "../../lib/runtime";

type AppView = RuntimeAppView;
type ViewportClass = "compact" | "medium" | "expanded";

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
  sidebarOpen: initialViewport !== "compact",
  view: runtime.navigation.initialView(),
  viewportClass: initialViewport,
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setView: (view) => {
    runtime.navigation.syncViewPath(view);
    set({ view });
  },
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
    const compactMq = window.matchMedia("(max-width: 640px)");
    const mediumMq = window.matchMedia("(max-width: 1024px)");
    const sync = () => {
      const next: ViewportClass = compactMq.matches
        ? "compact"
        : mediumMq.matches
          ? "medium"
          : "expanded";
      setViewportClass(next);
    };
    sync();
    compactMq.addEventListener("change", sync);
    mediumMq.addEventListener("change", sync);
    return () => {
      compactMq.removeEventListener("change", sync);
      mediumMq.removeEventListener("change", sync);
    };
  }, [setViewportClass]);
}
