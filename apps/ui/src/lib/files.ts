import {
  readRawFileBlob,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileListResponseDto,
} from "@orch/api-client";
import { RASTER_EXTENSIONS } from "@orch/protocol";
import { useQuery } from "@tanstack/react-query";
import { getActiveWorkspacePath, useCurrentWorkspace } from "./projects";
import { queryClient, queryKeys } from "./queryClient";
import { api, errorMessage } from "./transport";

async function fetchWorkspaceFileIndex(workspaceUri: string): Promise<DirEntryDto[]> {
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileIndex(workspaceUri),
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/files", {
        params: { query: { workspaceUri } },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to list workspace files"));
      }
      return data.entries;
    },
    staleTime: 60_000,
  });
}

export async function listWorkspaceFiles(
  query: string,
  limit = 100,
): Promise<DirEntryDto[]> {
  const workspaceUri = getActiveWorkspacePath();
  const entries = await fetchWorkspaceFileIndex(workspaceUri);

  const q = query.trim().toLowerCase();
  return entries
    .filter((e) => !e.isDir && (!q || e.path.toLowerCase().includes(q)))
    .slice(0, limit);
}

export async function listWorkspaceDir(dir = ""): Promise<FileListResponseDto> {
  const workspaceUri = getActiveWorkspacePath();
  const reqDir = dir || ".";

  return queryClient.fetchQuery({
    queryKey: queryKeys.fileDir(workspaceUri, reqDir),
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/files", {
        params: { query: { workspaceUri, dir: reqDir } },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to list directory"));
      }
      return data;
    },
    staleTime: 60_000,
  });
}

async function fetchTextFile(
  workspaceUri: string,
  path: string,
): Promise<FileContentResponseDto> {
  const { data, error } = await api.GET("/v1/files/content", {
    params: { query: { workspaceUri, path } },
  });
  if (error || !data || typeof data === "string") {
    throw new Error(errorMessage(error ?? "Failed to read file"));
  }
  return data;
}

export async function readTextFile(path: string): Promise<FileContentResponseDto> {
  const workspaceUri = getActiveWorkspacePath();
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileContent(workspaceUri, path),
    queryFn: () => fetchTextFile(workspaceUri, path),
    staleTime: 30_000,
  });
}

export function useFileContentQuery(path: string, enabled = true) {
  const { workspacePath } = useCurrentWorkspace();
  return useQuery({
    queryKey: queryKeys.fileContent(workspacePath, path),
    queryFn: () => fetchTextFile(workspacePath, path),
    enabled: enabled && Boolean(path),
  });
}

const RASTER_EXT_SET = new Set<string>(RASTER_EXTENSIONS);

export interface PlatformAttachmentInput {
  path: string;
  name: string;
  mime: string;
  sizeBytes: number;
  isImage: boolean;
  previewUrl?: string;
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

export interface MastraFileAttachment {
  data: string;
  mediaType: string;
  filename?: string;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function attachmentsToMastraFiles(
  items: PlatformAttachmentInput[],
): Promise<MastraFileAttachment[]> {
  const out: MastraFileAttachment[] = [];
  for (const item of items) {
    if (!item.file) continue;
    const mediaType = item.mime || item.file.type || "application/octet-stream";
    const base64 = await fileToBase64(item.file);
    out.push({
      data: `data:${mediaType};base64,${base64}`,
      mediaType,
      filename: item.name,
    });
  }
  return out;
}

async function fileToAttachment(
  file: File,
  imageExts: Set<string>,
): Promise<PlatformAttachmentInput> {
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

export function subscribeAttachmentDrop(
  cb: (items: PlatformAttachmentInput[]) => void,
): () => void {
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
  const workspaceUri = getActiveWorkspacePath();
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileBinary(workspaceUri, path),
    queryFn: async () => {
      const blob = await readRawFileBlob(api, { workspaceUri, path });
      return blob.arrayBuffer();
    },
    staleTime: 30_000,
  });
}
