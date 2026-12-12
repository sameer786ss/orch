import type { AuthUserDto, DictationEventDto } from "@orch/api-client";
import { CLOUD_API_URL, IS_WEB } from "./env";
import { startPcm16Capture, type PcmCaptureHandle } from "./pcmAudioWorklet";
import { cloudApi, getTargetTransport, type OrchTarget } from "./transport";

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

export interface UserDisplay {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  initial: string;
}

export interface PlatformAttachmentInput {
  path: string;
  name: string;
  mime: string;
  sizeBytes: number;
  isImage: boolean;
  previewUrl?: string;
  uploadKey?: string;
  width?: number;
  height?: number;
  file?: File;
}

export type TerminalEvent =
  | { type: "data"; data: string }
  | { type: "exit"; code: number | null }
  | { type: "error"; message: string };

export interface UpdaterStatusSnapshot {
  status:
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    | "installing"
    | "readyToRestart"
    | "manualUpdate"
    | "failed"
    | "up-to-date";
  version: string;
  percent: number;
  error: string | null;
}

export type DictationEvent = DictationEventDto;

export function toUserDisplay(user: AuthUserDto): UserDisplay {
  const display = user.displayName?.trim() || user.email?.split("@")[0] || "You";
  const initial = (display[0] || user.email?.[0] || "?").toUpperCase();
  return {
    id: user.id,
    email: user.email ?? null,
    displayName: display,
    avatarUrl: user.photoUrl ?? null,
    initial,
  };
}

export function formatRelativeTime(ts?: number | string): string {
  if (!ts) return "";
  const ms = typeof ts === "string" ? Date.parse(ts) : ts < 1e12 ? ts * 1000 : ts;
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

export function revokeAttachmentPreviews(items: PlatformAttachmentInput[]): void {
  for (const item of items) {
    if (item.previewUrl && item.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
}

async function fileToAttachment(file: File, imageExts: Set<string>): Promise<PlatformAttachmentInput> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const isImage = file.type.startsWith("image/") || imageExts.has(ext);
  const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
  let width: number | undefined;
  let height: number | undefined;
  if (previewUrl) {
    await new Promise<void>((resolve) => {
      const img = new Image();
      img.onload = () => {
        width = img.naturalWidth;
        height = img.naturalHeight;
        resolve();
      };
      img.onerror = () => resolve();
      img.src = previewUrl;
    });
  }
  return {
    path: `web:${file.name}:${file.size}:${file.lastModified}`,
    name: file.name,
    mime: file.type || "application/octet-stream",
    sizeBytes: file.size,
    isImage,
    previewUrl,
    width,
    height,
    file,
  };
}

function pickBrowserFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

// Terminal connections
const activeTerminals = new Map<string, WebSocket>();

// Dictation session state
let dictationHandle: PcmCaptureHandle | null = null;
let dictationWs: WebSocket | null = null;
let dictationCb: ((ev: DictationEvent) => void) | null = null;

// Updater state
let updaterSnap: UpdaterStatusSnapshot = {
  status: "idle",
  version: "",
  percent: 0,
  error: null,
};
const updaterListeners = new Set<(snap: UpdaterStatusSnapshot) => void>();
let updaterHooked = false;

function emitUpdater(patch: Partial<UpdaterStatusSnapshot>): void {
  updaterSnap = { ...updaterSnap, ...patch };
  for (const cb of updaterListeners) cb(updaterSnap);
}

export const native = {
  initApp(): boolean {
    return true;
  },

  async showMainWindow(): Promise<void> {
    // Window opens cleanly on Electron ready-to-show
  },

  async openExternal(url: string): Promise<void> {
    if (!IS_WEB && window.orchDesktop) {
      await window.orchDesktop.openExternal(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  },

  async pickDirectory(): Promise<string | null> {
    if (!IS_WEB && window.orchDesktop) {
      return window.orchDesktop.pickDirectory();
    }
    return null;
  },

  async pickAttachmentFiles(opts: {
    imagesOnly: boolean;
    imageExts: string[];
  }): Promise<PlatformAttachmentInput[]> {
    const imageSet = new Set(opts.imageExts.map((e) => e.toLowerCase()));
    const accept = opts.imagesOnly
      ? opts.imageExts.map((e) => `.${e}`).join(",")
      : "";
    const files = await pickBrowserFiles(accept, true);
    return Promise.all(files.map((f) => fileToAttachment(f, imageSet)));
  },

  async onAttachmentDrop(
    cb: (items: PlatformAttachmentInput[]) => void,
  ): Promise<() => void> {
    if (typeof window === "undefined") return () => {};
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
      }
    };
    const onDrop = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      const exts = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff"]);
      void Promise.all(files.map((f) => fileToAttachment(f, exts))).then(cb);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  },

  async resolveLocalDirectory(
    dirPath: string,
  ): Promise<{ path: string; exists: boolean; isDir: boolean }> {
    if (!IS_WEB && window.orchDesktop) {
      return window.orchDesktop.resolveLocalDirectory(dirPath);
    }
    return { path: dirPath, exists: false, isDir: false };
  },

  async openTerminal(
    target: OrchTarget,
    termId: string,
    workspaceUri: string,
    cols: number,
    rows: number,
    onEvent: (ev: TerminalEvent) => void,
  ): Promise<void> {
    const transport = await getTargetTransport(target);
    const token = await transport.getToken();
    const wsBase = transport.baseUrl
      .replace(/^https:/, "wss:")
      .replace(/^http:/, "ws:");
    const url = new URL(`${wsBase}/v1/terminal/ws`);
    url.searchParams.set("workspaceUri", workspaceUri);
    url.searchParams.set("cols", String(cols));
    url.searchParams.set("rows", String(rows));
    if (token) url.searchParams.set("token", token);

    const ws = new WebSocket(url.toString());
    ws.binaryType = "arraybuffer";
    activeTerminals.set(termId, ws);

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Terminal WebSocket connection failed"));
      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          onEvent({ type: "data", data: ev.data });
        } else if (ev.data instanceof ArrayBuffer) {
          onEvent({ type: "data", data: new TextDecoder().decode(ev.data) });
        }
      };
      ws.onclose = () => {
        onEvent({ type: "exit", code: null });
      };
    });
  },

  async terminalWrite(termId: string, data: string): Promise<void> {
    const ws = activeTerminals.get(termId);
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "input", data }));
    }
  },

  async terminalResize(termId: string, cols: number, rows: number): Promise<void> {
    const ws = activeTerminals.get(termId);
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "resize", cols, rows }));
    }
  },

  async terminalClose(termId: string): Promise<void> {
    const ws = activeTerminals.get(termId);
    if (!ws) return;
    activeTerminals.delete(termId);
    ws.close();
  },

  async startDictation(cb: (ev: DictationEvent) => void): Promise<void> {
    await native.stopDictation();
    dictationCb = cb;

    const { data, error } = await cloudApi.POST("/v1/transcribe/ticket");
    if (error || !data) {
      throw new Error("Could not initialize voice dictation");
    }

    const wsBase = CLOUD_API_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
    const ws = new WebSocket(`${wsBase}${data.wsPath}`);
    ws.binaryType = "arraybuffer";
    dictationWs = ws;

    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Voice streaming connection failed"));
    });

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const msg = JSON.parse(ev.data) as DictationEvent;
        dictationCb?.(msg);
      } catch {
        // ignore non-JSON frame
      }
    };

    ws.onclose = () => {
      dictationCb?.({ type: "stopped" });
    };

    dictationHandle = await startPcm16Capture((pcmBytes) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(pcmBytes);
      }
    });
  },

  async stopDictation(): Promise<void> {
    const handle = dictationHandle;
    const ws = dictationWs;
    dictationHandle = null;
    dictationWs = null;
    if (handle) await handle.stop().catch(() => undefined);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "Terminate" }));
      ws.close();
    }
    dictationCb?.({ type: "stopped" });
    dictationCb = null;
  },

  async onDeepLink(cb: (url: string) => void): Promise<() => void> {
    if (!IS_WEB && window.orchDesktop) {
      return window.orchDesktop.onDeepLink((p) => cb(p.url));
    }
    return () => {};
  },

  updater: !IS_WEB
    ? {
        getSnapshot(): UpdaterStatusSnapshot {
          return updaterSnap;
        },
        subscribe(cb: (snap: UpdaterStatusSnapshot) => void): () => void {
          if (!updaterHooked && window.orchDesktop) {
            updaterHooked = true;
            window.orchDesktop.onUpdaterStatus((payload) => {
              const mapped =
                payload.status === "downloaded"
                  ? "readyToRestart"
                  : payload.status === "error"
                    ? "failed"
                    : (payload.status as UpdaterStatusSnapshot["status"]);
              emitUpdater({
                status: mapped,
                version: payload.version ?? updaterSnap.version,
                percent: typeof payload.percent === "number" ? payload.percent : updaterSnap.percent,
                error: payload.error ?? null,
              });
            });
          }
          updaterListeners.add(cb);
          return () => updaterListeners.delete(cb);
        },
        async start(): Promise<void> {
          if (!window.orchDesktop) return;
          emitUpdater({ status: "checking", percent: 0, error: null });
          const res = await window.orchDesktop.checkForUpdates();
          if (updaterSnap.status !== "checking" && res.status !== "error") {
            return;
          }
          const mapped =
            res.status === "downloaded"
              ? "readyToRestart"
              : res.status === "error"
                ? "failed"
                : (res.status as UpdaterStatusSnapshot["status"]);
          emitUpdater({
            status: mapped,
            version: res.version ?? "",
            percent: res.percent ?? 0,
            error: res.error ?? null,
          });
        },
        async apply(): Promise<void> {
          await window.orchDesktop?.installUpdate();
        },
      }
    : undefined,
};
