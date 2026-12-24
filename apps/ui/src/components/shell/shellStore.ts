import { useEffect } from "react";
import { create } from "zustand";
import { runtime, type RuntimeAppView } from "../../lib/runtime";

type ViewportClass = "compact" | "expanded";
export type Theme = "system" | "dark" | "light";
export type SettingsTab = "account" | "workspaces" | "usage" | "rules" | "notifications" | "appearance" | "about";
export type PaletteMode = "all" | "files";

export const MOD = runtime.isMac ? "⌘" : "Ctrl+";

const THEME_KEY = "orch.theme";
const COMPACT_MQ = "(max-width: 640px)";

function pref<T extends string>(key: string, values: readonly T[], initial: T): T {
  const value = localStorage.getItem(key);
  return values.includes(value as T) ? (value as T) : initial;
}

function applyTheme(theme: Theme): void {
  if (theme === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = theme;
  }
  runtime.setWindowTheme(theme);
}

interface ShellStore {
  sidebarOpen: boolean;
  view: RuntimeAppView;
  viewportClass: ViewportClass;
  theme: Theme;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setView: (view: RuntimeAppView) => void;
  setViewportClass: (vc: ViewportClass) => void;
  setTheme: (theme: Theme) => void;
}

const initialViewport: ViewportClass = window.matchMedia(COMPACT_MQ).matches ? "compact" : "expanded";
const initialTheme = pref<Theme>(THEME_KEY, ["system", "dark", "light"], "system");
applyTheme(initialTheme);

export const useShell = create<ShellStore>((set) => ({
  sidebarOpen: initialViewport !== "compact",
  view: runtime.navigation.initialView(),
  viewportClass: initialViewport,
  theme: initialTheme,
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
    applyTheme(theme);
    set({ theme });
  },
}));

export const useSettings = create<{
  open: boolean;
  hasOpened: boolean;
  tab: SettingsTab;
  show: (tab: SettingsTab) => void;
  setOpen: (open: boolean) => void;
  setTab: (tab: SettingsTab) => void;
}>((set) => ({
  open: false,
  hasOpened: false,
  tab: "account",
  show: (tab) => set({ open: true, hasOpened: true, tab }),
  setOpen: (open) => set((s) => ({ open, hasOpened: s.hasOpened || open })),
  setTab: (tab) => set({ tab }),
}));

export const usePalette = create<{
  open: boolean;
  hasOpened: boolean;
  mode: PaletteMode;
  show: (mode: PaletteMode) => void;
  setOpen: (open: boolean) => void;
}>((set) => ({
  open: false,
  hasOpened: false,
  mode: "all",
  show: (mode) => set({ open: true, hasOpened: true, mode }),
  setOpen: (open) => set((s) => ({ open, hasOpened: s.hasOpened || open })),
}));

export const useCloudDialog = create<{
  open: boolean;
  hasOpened: boolean;
  setOpen: (open: boolean) => void;
}>((set) => ({
  open: false,
  hasOpened: false,
  setOpen: (open) => set((s) => ({ open, hasOpened: s.hasOpened || open })),
}));

export const useDeleteThread = create<{
  threadId: string | null;
  request: (threadId: string | null) => void;
}>((set) => ({
  threadId: null,
  request: (threadId) => set({ threadId }),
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
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [setViewportClass]);
}
