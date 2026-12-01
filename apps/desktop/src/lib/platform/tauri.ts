import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { listen } from "@tauri-apps/api/event";
import { Menu, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { getCurrentWebview, Webview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import type {
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudProjectDto,
  ConnectorDto,
  DesktopAttachmentInput,
  DictationEvent,
  FileEntry,
  GithubAccountDto,
  GithubReposPageResponse,
  SessionPageResponse,
  SessionPatch,
  TerminalEvent,
  UserDisplay,
} from "../generated";
import { getBasename } from "../utils";
import type {
  EmbeddedWebviewHandle,
  PlatformAdapter,
  PlatformAttachmentInput,
  PlatformEventName,
  PlatformEvents,
  UpdaterStatusSnapshot,
} from "./types";

const OFFSCREEN = -100000;
const EDITABLE = "input, textarea, [contenteditable]";
const SELECTABLE = `${EDITABLE}, .selectable`;

function orchMediaOrigin(): string {
  if (typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)) {
    return "http://orch-media.localhost";
  }
  return "orch-media://localhost";
}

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
    getSnapshot() {
      return snapshot;
    },
    async start() {
      if (snapshot.status === "checking" || snapshot.status === "downloading" || snapshot.status === "installing") {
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
              if (nextPercent !== snapshot.percent) {
                setSnap({ percent: nextPercent });
              }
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

export const tauriPlatform: PlatformAdapter = {
  isWeb: false,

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

  onEvent<K extends PlatformEventName>(name: K, handler: (payload: PlatformEvents[K]) => void) {
    return listen<PlatformEvents[K]>(name, (ev) => handler(ev.payload));
  },

  getAuthUser: () => invoke<UserDisplay | null>("get_auth_user"),
  async signInWithGoogle() {
    const url = await invoke<string>("get_oauth_url", {});
    await openUrl(url);
  },
  signOutAuth: () => invoke("sign_out_auth"),

  getBootstrap: () => invoke<BootstrapResponse>("get_bootstrap"),
  getBudget: () => invoke<BudgetDto>("get_budget"),

  setWorkspace: (path) => invoke<string>("set_workspace", { path }),
  createLocalWorkspace: (parentDir, folderName, initGit) =>
    invoke<string>("create_local_workspace", { parentDir, folderName, initGit }),
  activateCloudProject: (project) => invoke("activate_cloud_project", { project }),
  listCloudProjects: () => invoke<CloudProjectDto[]>("list_cloud_projects"),
  openCloudProject: (repoUrl) => invoke<CloudProjectDto>("open_cloud_project", { repoUrl }),
  createCloudProject: (name, description, privateRepo) =>
    invoke<CloudProjectDto>("create_cloud_project", { name, description, private: privateRepo }),
  deleteCloudProject: (projectId, workspaceUri) =>
    invoke("delete_cloud_project", { projectId, workspaceUri }),
  deleteLocalWorkspace: (workspacePath) => invoke("delete_local_workspace", { workspacePath }),
  async pickDirectory() {
    const selected = await openDialog({ directory: true, multiple: false });
    return typeof selected === "string" ? selected : null;
  },

  listSessionsForWorkspace: (workspacePath, limit, cursor) =>
    invoke<SessionPageResponse>("list_sessions_for_workspace", {
      workspacePath,
      limit,
      cursor: cursor ?? null,
    }),
  resetSession: () => invoke<SessionPatch>("reset_session"),
  loadSession: (sessionId, limit) => invoke<SessionPatch>("load_session", { sessionId, limit }),
  loadEarlierSession: (sessionId, limit) =>
    invoke<SessionPatch>("load_earlier_session", { sessionId, limit }),
  clearSession: (sessionId) => invoke("clear_session", { sessionId }),
  getUserPref: (key, scoped = false) => invoke<string | null>("get_user_pref", { key, scoped }),
  setUserPref: (key, value, scoped = false) => invoke("set_user_pref", { key, value, scoped }),

  startChat(sessionId, model, prompt, attachments, thinkingEffort, onEvent) {
    const channel = new Channel<SessionPatch>();
    channel.onmessage = onEvent;
    const desktopAttachments: DesktopAttachmentInput[] = attachments.map(({ path, name, isImage }) => ({
      path,
      name,
      isImage,
    }));
    return invoke("start_chat", {
      sessionId,
      model,
      prompt,
      attachments: desktopAttachments,
      thinkingEffort,
      onEvent: channel,
    });
  },

  streamCloudSession(sessionId, onEvent) {
    const channel = new Channel<SessionPatch>();
    channel.onmessage = onEvent;
    return invoke("stream_cloud_session", { sessionId, onEvent: channel });
  },

  cancelChat: (sessionId) => invoke("cancel_chat", { sessionId }),

  listWorkspaceFiles: (query, limit) => invoke<FileEntry[]>("list_workspace_files", { query, limit }),
  listWorkspaceDir: (path) => invoke<CloudDirListing>("list_workspace_dir", { path }),
  readTextFile: (path) => invoke<CloudFileContent>("read_text_file", { path }),
  readBinaryFile: (path) => invoke<ArrayBuffer>("read_binary_file", { path }),

  localFileUrl(path) {
    return convertFileSrc(path);
  },
  syncBlobImageUrl(blobId) {
    return `${orchMediaOrigin()}/blob/${encodeURIComponent(blobId)}`;
  },
  async resolveBlobImageUrl(blobId) {
    return `${orchMediaOrigin()}/blob/${encodeURIComponent(blobId)}`;
  },
  syncWorkspaceImageUrl(path, version, epoch) {
    const params = new URLSearchParams({ path });
    if (version > 0 || epoch > 0) {
      params.set("v", `${epoch}-${version}`);
    }
    return `${orchMediaOrigin()}/file?${params.toString()}`;
  },
  async resolveWorkspaceImageUrl(path, version, epoch) {
    const params = new URLSearchParams({ path });
    if (version > 0 || epoch > 0) {
      params.set("v", `${epoch}-${version}`);
    }
    return `${orchMediaOrigin()}/file?${params.toString()}`;
  },
  clearMediaCache() {},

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

  startDictation(onEvent) {
    const channel = new Channel<DictationEvent>();
    channel.onmessage = onEvent;
    return invoke("start_dictation", { onEvent: channel });
  },
  stopDictation: () => invoke("stop_dictation"),

  terminalOpen(id, cols, rows, onEvent) {
    const channel = new Channel<TerminalEvent>();
    channel.onmessage = onEvent;
    return invoke("terminal_open", { id, cols, rows, onEvent: channel });
  },
  terminalWrite: (id, data) => invoke("terminal_write", { id, data }),
  terminalResize: (id, cols, rows) => invoke("terminal_resize", { id, cols, rows }),
  terminalClose: (id) => invoke("terminal_close", { id }),

  listConnectors: () => invoke<ConnectorDto[]>("list_connectors"),
  getGithubAccount: () => invoke<GithubAccountDto | null>("get_github_account"),
  async connectGithub() {
    const url = await invoke<string>("get_github_connect_url");
    await openUrl(url);
  },
  disconnectGithubAccount: () => invoke("disconnect_github_account"),
  listGithubRepos: (query, cursor) =>
    invoke<GithubReposPageResponse>("list_github_repos", { query, cursor: cursor ?? null }),
  async connectConnector(connectorId) {
    const url = await invoke<string>("get_connector_auth_url", { connectorId });
    await openUrl(url);
  },
  disconnectConnector: (connectorId) => invoke("disconnect_connector", { connectorId }),

  openExternal: (url) => openUrl(url),

  createEmbeddedWebview(label, url, { onReady, onError }): EmbeddedWebviewHandle {
    const webview = new Webview(getCurrentWindow(), label, {
      url,
      x: OFFSCREEN,
      y: OFFSCREEN,
      width: 1,
      height: 1,
    });
    void webview.once("tauri://created", onReady);
    void webview.once("tauri://error", (event) => onError(String(event.payload)));

    return {
      setBounds: async (x, y, width, height) => {
        await Promise.all([
          webview.setPosition(new LogicalPosition(x, y)).catch(() => {}),
          webview.setSize(new LogicalSize(width, height)).catch(() => {}),
        ]);
      },
      navigate: (nextUrl) => invoke("webview_navigate", { label, url: nextUrl }),
      history: (action) => invoke("webview_history", { label, action }),
      close: async () => {
        await webview.close().catch(() => invoke("webview_close", { label }).catch(() => {}));
      },
    };
  },

  updater: createDesktopUpdater(),

  reportError: (message, kind) => invoke("report_error", { message, kind }),
};

export const platform: PlatformAdapter = tauriPlatform;

