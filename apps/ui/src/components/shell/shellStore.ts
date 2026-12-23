import { useEffect } from "react";
import { create } from "zustand";
import { runtime, type RuntimeAppView } from "../../lib/runtime";

type ViewportClass = "compact" | "expanded";
export type Theme = "dark" | "light";
export type Density = "summary" | "normal" | "verbose";

const THEME_KEY = "orch.theme";
const DENSITY_KEY = "orch.density";
const COMPACT_MQ = "(max-width: 640px)";

function pref<T extends string>(key: string, values: readonly T[], initial: T): T {
  const value = localStorage.getItem(key);
  return values.includes(value as T) ? (value as T) : initial;
}

interface ShellStore {
  sidebarOpen: boolean;
  view: RuntimeAppView;
  viewportClass: ViewportClass;
  theme: Theme;
  density: Density;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setView: (view: RuntimeAppView) => void;
  setViewportClass: (vc: ViewportClass) => void;
  setTheme: (theme: Theme) => void;
  setDensity: (density: Density) => void;
}

const initialViewport: ViewportClass = window.matchMedia(COMPACT_MQ).matches ? "compact" : "expanded";
const initialTheme = pref<Theme>(THEME_KEY, ["dark", "light"], "dark");
document.documentElement.dataset.theme = initialTheme;

export const useShell = create<ShellStore>((set) => ({
  sidebarOpen: initialViewport !== "compact",
  view: runtime.navigation.initialView(),
  viewportClass: initialViewport,
  theme: initialTheme,
  density: pref<Density>(DENSITY_KEY, ["summary", "normal", "verbose"], "normal"),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setView: (view) => {
    runtime.navigation.syncViewPath(view);
    set({ view });
  },
  setViewportClass: (viewportClass) =>
    set((prev) => (prev.viewportClass === viewportClass ? prev : { viewportClass, sidebarOpen: viewportClass !== "compact" })),
  setTheme: (theme) => {
    localStorage.setItem(THEME_KEY, theme);
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },
  setDensity: (density) => {
    localStorage.setItem(DENSITY_KEY, density);
    set({ density });
  },
}));

export function showChat() {
  const s = useShell.getState();
  s.setView("chat");
  if (s.viewportClass === "compact") s.setSidebarOpen(false);
}

export function useViewportObserver(): void {
  const setViewportClass = useShell((s) => s.setViewportClass);
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_MQ);
    const sync = () => setViewportClass(mq.matches ? "compact" : "expanded");
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [setViewportClass]);
}
