import { useEffect } from "react";
import { create } from "zustand";
import { IS_WEB } from "../../lib/env";

type AppView = "chat" | "integrations";
type ViewportClass = "compact" | "medium" | "expanded";

function computeViewportClass(): ViewportClass {
  if (typeof window === "undefined") return "expanded";
  const w = window.innerWidth;
  if (w <= 640) return "compact";
  if (w <= 1024) return "medium";
  return "expanded";
}

let pendingWebConnectorOAuthParams: URLSearchParams | null = null;

export function consumeWebConnectorOAuthParams(): URLSearchParams | null {
  const params = pendingWebConnectorOAuthParams;
  pendingWebConnectorOAuthParams = null;
  return params;
}

function initialWebView(): AppView {
  if (!IS_WEB || typeof window === "undefined") return "chat";
  const path = window.location.pathname.replace(/\/+$/, "").toLowerCase();
  const params = new URLSearchParams(window.location.search);
  if (params.get("oauth") === "connector") {
    pendingWebConnectorOAuthParams = new URLSearchParams(params.toString());
    try {
      window.history.replaceState(null, "", "/integrations");
    } catch {
    }
    return "integrations";
  }
  return path === "/integrations" ? "integrations" : "chat";
}

function syncWebViewPath(view: AppView) {
  if (!IS_WEB || typeof window === "undefined") return;
  const currentPath = window.location.pathname.replace(/\/+$/, "").toLowerCase();
  if (currentPath === "/auth-callback") return;
  const targetPath = view === "integrations" ? "/integrations" : "/";
  if (window.location.pathname !== targetPath) {
    try {
      window.history.replaceState(null, "", targetPath);
    } catch {
    }
  }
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
  view: initialWebView(),
  viewportClass: initialViewport,
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setView: (view) => {
    syncWebViewPath(view);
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
