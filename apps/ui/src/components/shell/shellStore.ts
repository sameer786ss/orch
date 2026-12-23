import { useEffect } from "react";
import { create } from "zustand";
import { runtime, type RuntimeAppView } from "../../lib/runtime";

type AppView = RuntimeAppView;
type ViewportClass = "compact" | "expanded";

function computeViewportClass(): ViewportClass {
  if (typeof window === "undefined") return "expanded";
  return window.innerWidth <= 640 ? "compact" : "expanded";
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
      return {
        viewportClass,
        sidebarOpen: viewportClass === "compact" ? false : true,
      };
    }),
}));

export function useViewportObserver(): void {
  const setViewportClass = useShell((s) => s.setViewportClass);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const compactMq = window.matchMedia("(max-width: 640px)");
    const sync = () => setViewportClass(compactMq.matches ? "compact" : "expanded");
    sync();
    compactMq.addEventListener("change", sync);
    return () => compactMq.removeEventListener("change", sync);
  }, [setViewportClass]);
}
