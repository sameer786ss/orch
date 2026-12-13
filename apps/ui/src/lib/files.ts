import {
  downloadUploadBlob,
  readRawFileBlob,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileListResponseDto,
} from "@orch/api-client";
import { classifyViewerKind, MAX_TEXT_FILE_BYTES, RASTER_EXTENSIONS } from "@orch/protocol";
import { useArtifactsStore } from "./artifacts";
import { api, errorMessage } from "./transport";
import { useWorkspaceStore } from "./workspaces";

const UPLOAD_SCHEME = "upload://";

let fileListCache: {
  key: string;
  entries: DirEntryDto[];
} | null = null;
let inflightFileList: {
  key: string;
  promise: Promise<DirEntryDto[]>;
} | null = null;

async function fetchWorkspaceFileIndex(
  workspaceUri: string,
  treeVersion: number,
): Promise<DirEntryDto[]> {
  const key = `${workspaceUri}:${treeVersion}`;
  if (fileListCache?.key === key) {
    return fileListCache.entries;
  }
  if (inflightFileList?.key === key) {
    return inflightFileList.promise;
  }

  const promise = (async () => {
    const { data, error } = await api.GET("/v1/files", {
      params: { query: { workspaceUri } },
    });
    if (error || !data) {
      throw new Error(errorMessage(error ?? "Failed to list workspace files"));
    }
    fileListCache = { key, entries: data.entries };
    return data.entries;
  })().finally(() => {
    if (inflightFileList?.key === key) {
      inflightFileList = null;
    }
  });

  inflightFileList = { key, promise };
  return promise;
}

export async function listWorkspaceFiles(
  query: string,
  limit = 100,
): Promise<DirEntryDto[]> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();
  const treeVersion = useArtifactsStore.getState().treeVersion;
  const entries = await fetchWorkspaceFileIndex(workspaceUri, treeVersion);

  const q = query.trim().toLowerCase();
  return entries
    .filter((e) => !e.isDir && (!q || e.path.toLowerCase().includes(q)))
    .slice(0, limit);
}

export async function listWorkspaceDir(dir = ""): Promise<FileListResponseDto> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();
  const reqDir = dir || ".";

  const { data, error } = await api.GET("/v1/files", {
    params: { query: { workspaceUri, dir: reqDir } },
  });
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to list directory"));
  }
  return data;
}

export async function readTextFile(path: string): Promise<FileContentResponseDto> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();

  if (path.startsWith(UPLOAD_SCHEME)) {
    const key = path.slice(UPLOAD_SCHEME.length);
    const blob = await downloadUploadBlob(api, { workspaceUri, key });
    const mime = blob.type || "application/octet-stream";
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const sample = bytes.subarray(0, 4096);
    const hasNull = sample.some((b) => b === 0);
    const isBinary = hasNull || mime.startsWith("image/") || mime === "application/pdf";
    const viewerKind = classifyViewerKind(key, mime, isBinary);
    if (isBinary) {
      return {
        path: key,
        mime,
        isBinary: true,
        viewerKind,
        content: null,
        truncated: false,
        sizeBytes: bytes.byteLength,
      };
    }
    const truncated = bytes.byteLength > MAX_TEXT_FILE_BYTES;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(
      truncated ? bytes.subarray(0, MAX_TEXT_FILE_BYTES) : bytes,
    );
    return {
      path: key,
      mime,
      isBinary: false,
      viewerKind,
      content: text,
      truncated,
      sizeBytes: bytes.byteLength,
    };
  }

  const { data, error } = await api.GET("/v1/files/content", {
    params: { query: { workspaceUri, path } },
  });
  if (error || !data || typeof data === "string") {
    throw new Error(errorMessage(error ?? "Failed to read file"));
  }
  return data;
}

const RASTER_EXT_SET = new Set<string>(RASTER_EXTENSIONS);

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

export async function pickAttachmentFiles(opts: {
  imagesOnly: boolean;
  imageExts: string[];
}): Promise<PlatformAttachmentInput[]> {
  const imageSet = new Set(opts.imageExts.map((e) => e.toLowerCase()));
  const accept = opts.imagesOnly ? opts.imageExts.map((e) => `.${e}`).join(",") : "";
  const files = await pickBrowserFiles(accept, true);
  return Promise.all(files.map((f) => fileToAttachment(f, imageSet)));
}

export function subscribeAttachmentDrop(cb: (items: PlatformAttachmentInput[]) => void): () => void {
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
    void Promise.all(files.map((f) => fileToAttachment(f, RASTER_EXT_SET))).then(cb);
  };
  window.addEventListener("dragover", onDragOver);
  window.addEventListener("drop", onDrop);
  return () => {
    window.removeEventListener("dragover", onDragOver);
    window.removeEventListener("drop", onDrop);
  };
}

export async function readBinaryFile(path: string): Promise<ArrayBuffer> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();

  if (path.startsWith(UPLOAD_SCHEME)) {
    const key = path.slice(UPLOAD_SCHEME.length);
    const blob = await downloadUploadBlob(api, { workspaceUri, key });
    return blob.arrayBuffer();
  }

  const blob = await readRawFileBlob(api, { workspaceUri, path });
  return blob.arrayBuffer();
}
