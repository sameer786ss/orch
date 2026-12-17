import {
  readRawFileBlob,
  type AttachmentInputDto,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileListResponseDto,
} from "@orch/api-client";
import { useQuery } from "@tanstack/react-query";
import { queryClient, queryKeys } from "./queryClient";
import { api, errorMessage } from "./transport";
import { getBasename } from "./utils";
import { getActiveWorkspacePath, useCurrentWorkspace } from "./workspaces";

async function fetchWorkspaceFileIndex(
  workspaceUri: string,
): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileIndex(workspaceUri),
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/files", {
        params: { query: { workspaceUri } },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to list workspace files"));
      }
      return { entries: data.entries, truncated: data.truncated };
    },
    staleTime: 60_000,
  });
}

export async function listWorkspaceFiles(
  query: string,
  limit = 100,
): Promise<DirEntryDto[]> {
  const workspaceUri = getActiveWorkspacePath();
  const { entries, truncated } = await fetchWorkspaceFileIndex(workspaceUri);

  const rawQuery = query.trim();
  const q = rawQuery.toLowerCase();
  const localHits = entries
    .filter((e) => !e.isDir && (!q || e.path.toLowerCase().includes(q)))
    .slice(0, limit);

  if (!rawQuery || !truncated || localHits.length >= limit) {
    return localHits;
  }

  const { data } = await api.GET("/v1/files/search", {
    params: { query: { workspaceUri, query: rawQuery } },
  });
  if (!data?.matches.length) return localHits;

  const seen = new Set(localHits.map((e) => e.path));
  const merged = [...localHits];
  for (const match of data.matches) {
    if (seen.has(match.path)) continue;
    seen.add(match.path);
    merged.push({ name: getBasename(match.path) || match.path, path: match.path, isDir: false });
    if (merged.length >= limit) break;
  }
  return merged;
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

function readFileAsDataUrl(file: File, fallbackMime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Failed to read ${file.name}`));
        return;
      }
      if (!file.type && fallbackMime) {
        const comma = reader.result.indexOf(",");
        if (comma !== -1) {
          resolve(`data:${fallbackMime};base64,${reader.result.slice(comma + 1)}`);
          return;
        }
      }
      resolve(reader.result);
    };
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export async function attachmentsToInputDtos(
  items: PlatformAttachmentInput[],
): Promise<AttachmentInputDto[]> {
  const out: AttachmentInputDto[] = [];
  for (const item of items) {
    if (!item.file) continue;
    const mime = item.mime || item.file.type || "application/octet-stream";
    const dataUrl = await readFileAsDataUrl(item.file, mime);
    out.push({
      name: item.name,
      mime,
      dataUrl,
      sizeBytes: item.sizeBytes,
    });
  }
  return out;
}

async function fileToAttachment(
  file: File,
  imageExts: ReadonlySet<string>,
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
  imageExts: readonly string[];
}): Promise<PlatformAttachmentInput[]> {
  const imageSet = new Set(opts.imageExts.map((e) => e.toLowerCase()));
  const accept = opts.imagesOnly ? opts.imageExts.map((e) => `.${e}`).join(",") : "";
  const files = await pickBrowserFiles(accept, true);
  return Promise.all(files.map((f) => fileToAttachment(f, imageSet)));
}

export function subscribeAttachmentDrop(
  cb: (items: PlatformAttachmentInput[]) => void,
  imageExts: ReadonlySet<string>,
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
    void Promise.all(files.map((f) => fileToAttachment(f, imageExts))).then(cb);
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
    gcTime: 60_000,
  });
}
