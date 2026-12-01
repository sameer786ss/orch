import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Menu, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { getBasename } from "../utils";
import type {
  DictationEvent,
  LocalOrchdInfo,
  PlatformAttachmentInput,
  PlatformEventName,
  PlatformEvents,
  PlatformShell,
  UpdaterStatusSnapshot,
  UserDisplay,
} from "./types";

const EDITABLE = "input, textarea, [contenteditable]";
const SELECTABLE = `${EDITABLE}, .selectable`;

function createDesktopUpdater() {
  let snapshot: UpdaterStatusSnapshot = {
    status: "idle",
    version: "",
    percent: 0,
    error: null,
  };
  let pendingUpdate: Update | null = null;
  const listeners = new Set<(snap: UpdaterStatusSnapshot) => void>();

  const setSnap = (patch: Partial<UpdaterStatusSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) fn(snapshot);
  };

  return {
    subscribe(listener: (snap: UpdaterStatusSnapshot) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    async start() {
      if (
        snapshot.status === "checking" ||
        snapshot.status === "downloading" ||
        snapshot.status === "installing"
      ) {
        return;
      }
      pendingUpdate = null;
      setSnap({ status: "checking", error: null, percent: 0 });
      let update: Update | null = null;
      try {
        update = await check();
      } catch (e) {
        setSnap({ status: "failed", error: e instanceof Error ? e.message : String(e) });
        return;
      }
      if (!update?.available) {
        setSnap({ status: "none" });
        return;
      }
      pendingUpdate = update;
      setSnap({ status: "downloading", version: update.version, percent: 0 });
      let contentLength = 0;
      let received = 0;
      try {
        await update.download((event) => {
          if (event.event === "Started") {
            contentLength = event.data.contentLength ?? 0;
            received = 0;
            setSnap({ percent: 0 });
          } else if (event.event === "Progress") {
            received += event.data.chunkLength;
            if (contentLength > 0) {
              const nextPercent = Math.min(99, Math.round((received / contentLength) * 100));
              if (nextPercent !== snapshot.percent) setSnap({ percent: nextPercent });
            }
          } else if (event.event === "Finished") {
            setSnap({ percent: 100 });
          }
        });
        setSnap({ status: "readyToRestart" });
      } catch (e) {
        pendingUpdate = null;
        setSnap({ status: "failed", error: e instanceof Error ? e.message : String(e) });
      }
    },
    async apply() {
      if (snapshot.status !== "readyToRestart" || !pendingUpdate) return;
      setSnap({ status: "installing", error: null });
      try {
        await pendingUpdate.install();
        await relaunch();
      } catch (e) {
        setSnap({ status: "readyToRestart", error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}

function initDesktopContextMenus() {
  type Item = "Undo" | "Redo" | "Cut" | "Copy" | "Paste" | "SelectAll" | "Separator";
  const menus = new Map<string, Promise<Menu>>();
  const nativeMenu = (kind: "edit" | "read"): Promise<Menu> => {
    let menu = menus.get(kind);
    if (!menu) {
      const items: Item[] =
        kind === "edit"
          ? ["Undo", "Redo", "Separator", "Cut", "Copy", "Paste", "Separator", "SelectAll"]
          : ["Copy", "Separator", "SelectAll"];
      menu = Promise.all(items.map((item) => PredefinedMenuItem.new({ item }))).then((built) =>
        Menu.new({ items: built })
      );
      menus.set(kind, menu);
    }
    return menu;
  };

  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest(EDITABLE)) void nativeMenu("edit").then((m) => m.popup());
    else if (el?.closest(".selectable") && window.getSelection()?.toString()) {
      void nativeMenu("read").then((m) => m.popup());
    }
  });
  document.addEventListener("selectstart", (e) => {
    const node = e.target as Node | null;
    const el = node instanceof Element ? node : node?.parentElement;
    if (!el?.closest(SELECTABLE)) e.preventDefault();
  });
  document.addEventListener("mousedown", (e) => {
    if (e.button === 1 && (e.target as Element).closest("a")) e.preventDefault();
  });
  document.addEventListener("dragstart", (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "IMG" || tag === "A") e.preventDefault();
  });
}

function pathsToAttachments(paths: string[], imageExts: Set<string>): PlatformAttachmentInput[] {
  return paths.map((path) => {
    const name = getBasename(path);
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    return { path, name, isImage: imageExts.has(ext) };
  });
}

export function createDesktopShell(): PlatformShell {
  let localInfoPromise: Promise<LocalOrchdInfo> | null = null;
  let currentUid: string | null = null;

  function loadLocalOrchd(): Promise<LocalOrchdInfo> {
    if (!localInfoPromise) {
      localInfoPromise = invoke<LocalOrchdInfo>("get_local_orchd");
    }
    return localInfoPromise;
  }

  return {
    isWeb: false,
    platformTag: "desktop",

    initApp() {
      if (import.meta.env.PROD) {
        window.addEventListener("error", (event) => {
          const err = event.error instanceof Error ? event.error : null;
          void invoke("report_error", {
            message: err?.stack || event.message || "Unknown error",
            kind: err?.name || "WindowError",
          }).catch(() => {});
        });
        window.addEventListener("unhandledrejection", (event) => {
          const reason = event.reason;
          const err = reason instanceof Error ? reason : null;
          void invoke("report_error", {
            message: err?.stack || err?.message || String(reason),
            kind: err?.name || "UnhandledRejection",
          }).catch(() => {});
        });
      }
      initDesktopContextMenus();
      return true;
    },

    async showMainWindow() {
      const win = getCurrentWindow();
      await win.show().then(() => win.setFocus());
    },

    getWindowControls() {
      const win = getCurrentWindow();
      return {
        isMaximized: () => win.isMaximized(),
        onResized: (cb) => win.onResized(cb),
        minimize: () => win.minimize(),
        toggleMaximize: () => win.toggleMaximize(),
        close: () => win.close(),
      };
    },

    subscribeShellEvent<K extends PlatformEventName>(
      name: K,
      handler: (payload: PlatformEvents[K]) => void
    ) {
      return listen<PlatformEvents[K]>(name, (ev) => {
        if (name === "auth-changed") {
          const payload = ev.payload as PlatformEvents["auth-changed"];
          currentUid = payload.user?.id ?? null;
        }
        handler(ev.payload);
      });
    },

    getLocalOrchd: () => loadLocalOrchd(),

    async getGatewayBaseUrl() {
      const info = await loadLocalOrchd();
      return info.gatewayBaseUrl.replace(/\/+$/, "");
    },

    getGatewayToken: (forceRefresh = false) =>
      invoke<string>("get_auth_token", { forceRefresh }),

    getCurrentUserId: () => currentUid,

    async getAuthUser() {
      const user = await invoke<UserDisplay | null>("get_auth_user");
      currentUid = user?.id ?? null;
      return user;
    },

    async signInWithGoogle() {
      const url = await invoke<string>("get_oauth_url", {});
      await openUrl(url);
    },

    async signOutAuth() {
      currentUid = null;
      await invoke("sign_out_auth");
    },

    resolveLocalDir: (path) => invoke<string>("resolve_local_dir", { path }),

    createLocalWorkspace: (parentDir, folderName, initGit) =>
      invoke<string>("create_local_workspace", { parentDir, folderName, initGit }),

    async readLocalFileBytes(path) {
      const res = await invoke<{ bytes: number[]; mimeType: string }>("read_local_file_bytes", {
        path,
      });
      return { bytes: new Uint8Array(res.bytes), mimeType: res.mimeType };
    },

    async pickDirectory() {
      const selected = await openDialog({ directory: true, multiple: false });
      return typeof selected === "string" ? selected : null;
    },

    async pickAttachmentFiles({ imagesOnly, imageExts, docExts, supportedExts }) {
      const selected = await openDialog({
        multiple: true,
        filters: imagesOnly
          ? [{ name: "Images", extensions: imageExts }]
          : [
              { name: "Documents", extensions: docExts },
              { name: "Images", extensions: imageExts },
              { name: "All Supported Files", extensions: supportedExts },
            ],
      });
      if (!selected) return [];
      const paths = Array.isArray(selected) ? selected : [selected];
      return pathsToAttachments(paths, new Set(imageExts));
    },

    onAttachmentDrop(handler) {
      return getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        handler(pathsToAttachments(event.payload.paths ?? [], new Set()));
      });
    },

    localFileUrl: (path) => convertFileSrc(path),

    startDictation(onEvent) {
      const channel = new Channel<DictationEvent>();
      channel.onmessage = onEvent;
      return invoke("start_dictation", { onEvent: channel });
    },

    stopDictation: () => invoke("stop_dictation"),

    openConnectorOAuth: (redirectUrl) => openUrl(redirectUrl),
    openExternal: (url) => openUrl(url),
    updater: createDesktopUpdater(),
    reportError: (message, kind) => invoke("report_error", { message, kind }),
  };
}

export const shell: PlatformShell = createDesktopShell();
