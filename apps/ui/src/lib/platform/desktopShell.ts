import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Menu, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { getBasename, IS_MAC } from "../utils";
import type {
  AttachmentView,
  BlobRef,
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudFileListResponse,
  CloudProjectDto,
  ConnectorDto,
  SessionPageResponse,
  SessionPatch,
  UserEvent,
} from "../generated";
import type {
  DictationEvent,
  OrchClient,
  OrchTarget,
  PlatformAttachmentInput,
  PlatformEventName,
  PlatformEvents,
  PlatformShell,
  TerminalEvent,
  UpdaterStatusSnapshot,
  UserDisplay,
} from "./types";

type StreamChannelEvent =
  | { type: "patch"; patch: SessionPatch }
  | { type: "error"; message: string };

const EDITABLE = "input, textarea, [contenteditable]";
const SELECTABLE = `${EDITABLE}, .selectable`;
const DEFAULT_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "heic", "heif"]);

interface MacOsUpdateInfo {
  version: string;
  tag: string;
  downloadUrl: string;
}

function createDesktopUpdater() {
  let snapshot: UpdaterStatusSnapshot = {
    status: "idle",
    version: "",
    percent: 0,
    error: null,
  };
  let pendingUpdate: Update | null = null;
  let manualDownloadUrl: string | null = null;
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
      manualDownloadUrl = null;
      setSnap({ status: "checking", error: null, percent: 0 });
      if (IS_MAC) {
        try {
          const info = await invoke<MacOsUpdateInfo | null>("check_macos_update");
          if (!info) {
            setSnap({ status: "none" });
            return;
          }
          manualDownloadUrl = info.downloadUrl || "https://orch.live/orch-code";
          setSnap({ status: "manualUpdate", version: info.version, percent: 100 });
        } catch (e) {
          setSnap({ status: "failed", error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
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
      if (snapshot.status === "manualUpdate") {
        await openUrl(manualDownloadUrl || "https://orch.live/orch-code");
        return;
      }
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
  let currentUid: string | null = null;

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
        handler(pathsToAttachments(event.payload.paths ?? [], DEFAULT_IMAGE_EXTS));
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
    createClient(): OrchClient {
      return {
        setCloudToken: async () => undefined,
        bootstrap: () => invoke<BootstrapResponse>("orch_bootstrap"),
        budget: () => invoke<BudgetDto>("orch_budget"),
        connectorsList: () => invoke<ConnectorDto[]>("orch_connectors_list"),
        connectorConnect: (toolkit: string, platform: string) =>
          invoke<string>("orch_connector_connect", { toolkit, platform }),
        connectorDisconnect: (toolkit: string) =>
          invoke<void>("orch_connector_disconnect", { toolkit }),
        projectsList: (target: OrchTarget) =>
          invoke<CloudProjectDto[]>("orch_projects_list", { target }),
        projectCreate: (
          target: OrchTarget,
          name: string,
          path: string | null,
          repoUrl: string | null
        ) => invoke<CloudProjectDto>("orch_project_create", { target, name, path, repoUrl }),
        projectDelete: (target: OrchTarget, projectId: string) =>
          invoke<void>("orch_project_delete", { target, projectId }),
        sessionsList: (
          target: OrchTarget,
          workspace: string | null,
          limit: number | null,
          cursor: string | null
        ) => invoke<SessionPageResponse>("orch_sessions_list", { target, workspace, limit, cursor }),
        sessionDelete: (target: OrchTarget, sessionId: string) =>
          invoke<void>("orch_session_delete", { target, sessionId }),
        sessionReset: () => invoke<SessionPatch>("orch_session_reset"),
        sessionLoad: (target: OrchTarget, sessionId: string, limit: number) =>
          invoke<SessionPatch>("orch_session_load", { target, sessionId, limit }),
        sessionLoadEarlier: (target: OrchTarget, sessionId: string, limit: number) =>
          invoke<SessionPatch>("orch_session_load_earlier", { target, sessionId, limit }),
        beginOptimisticTurn: (runId: string, text: string, attachments: AttachmentView[]) =>
          invoke<SessionPatch[]>("orch_begin_optimistic_turn", { runId, text, attachments }),
        setTailError: (message: string) => invoke<SessionPatch>("orch_set_tail_error", { message }),
        stopSessionStream: () => invoke<void>("orch_stop_session_stream"),
        chatCancel: (target: OrchTarget, sessionId: string) =>
          invoke<void>("orch_chat_cancel", { target, sessionId }),
        chatSend: (
          target: OrchTarget,
          request: unknown,
          onPatch: (patch: SessionPatch) => void,
          onError?: (msg: string) => void
        ) => {
          const channel = new Channel<StreamChannelEvent>();
          channel.onmessage = (ev: StreamChannelEvent) => {
            if (ev.type === "patch") onPatch(ev.patch);
            else if (ev.type === "error") onError?.(ev.message);
          };
          return invoke<void>("orch_chat_send", { target, request, onEvent: channel });
        },
        chatFollow: (
          target: OrchTarget,
          sessionId: string,
          onPatch: (patch: SessionPatch) => void,
          onError?: (msg: string) => void
        ) => {
          const channel = new Channel<StreamChannelEvent>();
          channel.onmessage = (ev: StreamChannelEvent) => {
            if (ev.type === "patch") onPatch(ev.patch);
            else if (ev.type === "error") onError?.(ev.message);
          };
          return invoke<void>("orch_chat_follow", { target, sessionId, onEvent: channel });
        },
        userEventsStart: (target: OrchTarget, onEvent: (ev: UserEvent) => void) => {
          const channel = new Channel<UserEvent>();
          channel.onmessage = onEvent;
          return invoke<void>("orch_user_events_start", { target, onEvent: channel });
        },
        userEventsStop: (target: OrchTarget) =>
          invoke<void>("orch_user_events_stop", { target }),
        filesList: (target: OrchTarget, workspace: string, query: string, limit: number) =>
          invoke<CloudFileListResponse>("orch_files_list", { target, workspace, query, limit }),
        filesTree: (target: OrchTarget, workspace: string, path: string) =>
          invoke<CloudDirListing>("orch_files_tree", { target, workspace, path }),
        fileReadText: (target: OrchTarget, workspace: string, path: string) =>
          invoke<CloudFileContent>("orch_file_read_text", { target, workspace, path }),
        fileReadBinary: (target: OrchTarget, workspace: string, path: string) =>
          invoke<ArrayBuffer>("orch_file_read_binary", { target, workspace, path }),
        blobUpload: (target: OrchTarget, bytes: ArrayBuffer, mimeType: string, name: string) =>
          invoke<BlobRef>("orch_blob_upload", bytes, {
            headers: {
              "x-orch-target": target,
              "x-orch-mime": encodeURIComponent(mimeType || "application/octet-stream"),
              "x-orch-name": encodeURIComponent(name || "file"),
            },
          }),
        blobDownload: (target: OrchTarget, blobId: string) =>
          invoke<ArrayBuffer>("orch_blob_download", { target, blobId }),
        terminalOpen: (
          target: OrchTarget,
          id: string,
          workspace: string,
          cols: number,
          rows: number,
          onEvent: (evt: TerminalEvent) => void
        ) => {
          const channel = new Channel<TerminalEvent>();
          channel.onmessage = onEvent;
          return invoke<void>("orch_terminal_open", {
            target,
            id,
            workspace,
            cols,
            rows,
            onEvent: channel,
          });
        },
        terminalWrite: (id: string, data: string) =>
          invoke<void>("orch_terminal_write", { id, data }),
        terminalResize: (id: string, cols: number, rows: number) =>
          invoke<void>("orch_terminal_resize", { id, cols, rows }),
        terminalClose: (id: string) => invoke<void>("orch_terminal_close", { id }),
        dictationStart: async () => undefined,
        dictationPushPcm: () => undefined,
        dictationStop: () => undefined,
        dictationCancel: () => undefined,
      };
    },
    reportError: (message, kind) => invoke("report_error", { message, kind }),
  };
}

export const shell: PlatformShell = createDesktopShell();
