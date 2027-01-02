import {
  readRawFileBlob,
  type AttachmentInputDto,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileDiffResponseDto,
  type FileListResponseDto,
} from "@orch/api-client";
import {
  basenameOfPath,
  classifyAttachmentModality,
  resolveFileMime,
  searchFileNames,
  type AttachmentModality,
} from "@orch/api-client/core";
import { useQuery } from "@tanstack/react-query";
import { queryClient, queryKeys } from "./queryClient";
import { apiForWorkspace, errorMessage } from "./transport";
import { getActiveWorkspacePath, useCurrentWorkspace } from "./workspaces";

async function fetchWorkspaceFileIndex(
  workspaceUri: string,
): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileIndex(workspaceUri),
    queryFn: async () => {
      const { data, error } = await apiForWorkspace(workspaceUri).GET("/v1/files", {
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

  const byPath = new Map<string, DirEntryDto>();
  for (const entry of entries) {
    if (!entry.isDir) {
      byPath.set(entry.path, entry);
    }
  }
  const rawQuery = query.trim();
  const localHits = searchFileNames(Array.from(byPath.keys()), rawQuery, limit)
    .map((path) => byPath.get(path))
    .filter((entry): entry is DirEntryDto => Boolean(entry));

  if (!rawQuery || !truncated || localHits.length >= limit) {
    return localHits;
  }

  const { data, error } = await apiForWorkspace(workspaceUri).GET("/v1/files/search", {
    params: { query: { workspaceUri, query: rawQuery } },
  });
  if (error || !data?.matches.length) return localHits;

  const seen = new Set(localHits.map((e) => e.path));
  const merged = [...localHits];
  for (const match of data.matches) {
    if (match.line != null) continue;
    if (seen.has(match.path)) continue;
    seen.add(match.path);
    merged.push({ name: basenameOfPath(match.path) || match.path, path: match.path, isDir: false });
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
      const { data, error } = await apiForWorkspace(workspaceUri).GET("/v1/files", {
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
  const { data, error } = await apiForWorkspace(workspaceUri).GET("/v1/files/content", {
    params: { query: { workspaceUri, path } },
  });
  if (error || !data || typeof data === "string") {
    throw new Error(errorMessage(error ?? "Failed to read file"));
  }
  return data;
}

export function useFileContentQuery(path: string, enabled = true) {
  const { workspacePath } = useCurrentWorkspace();
  return useQuery({
    queryKey: queryKeys.fileContent(workspacePath, path),
    queryFn: () => fetchTextFile(workspacePath, path),
    enabled: enabled && Boolean(path),
  });
}

async function fetchThreadFileDiff(
  workspaceUri: string,
  threadId: string,
  path: string,
): Promise<FileDiffResponseDto | null> {
  const { data, error, response } = await apiForWorkspace(workspaceUri).GET("/v1/threads/{id}/diff", {
    params: { path: { id: threadId }, query: { path } },
  });
  if (response.status === 404) {
    return null;
  }
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to load file diff"));
  }
  return data;
}

export function useFileDiffQuery(
  threadId: string | null,
  path: string,
  enabled = true,
) {
  const { workspacePath } = useCurrentWorkspace();
  return useQuery({
    queryKey: queryKeys.fileDiff(workspacePath, threadId ?? "", path),
    queryFn: () => fetchThreadFileDiff(workspacePath, threadId!, path),
    enabled: enabled && Boolean(threadId) && Boolean(path),
    retry: false,
  });
}

export interface PlatformAttachmentInput {
  path: string;
  name: string;
  mime: string;
  modality: AttachmentModality | null;
  sizeBytes: number;
  isImage: boolean;
  previewUrl?: string;
  file?: File;
}

export function revokeAttachmentPreviews(items: PlatformAttachmentInput[]): void {
  for (const item of items) {
    if (item.previewUrl && item.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
}

function readFileAsDataUrl(file: File, canonicalMime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Failed to read ${file.name}`));
        return;
      }
      if (canonicalMime && canonicalMime !== "application/octet-stream") {
        const comma = reader.result.indexOf(",");
        if (comma !== -1) {
          resolve(`data:${canonicalMime};base64,${reader.result.slice(comma + 1)}`);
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
    const mime = resolveFileMime(item.name, item.mime || item.file.type || null);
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

function fileToAttachment(file: File): PlatformAttachmentInput {
  const mime = resolveFileMime(file.name, file.type || null);
  const modality = classifyAttachmentModality(file.name, mime);
  const isImage = modality === "image";
  const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
  return {
    path: `web:${file.name}:${file.size}:${file.lastModified}`,
    name: file.name,
    mime,
    modality,
    sizeBytes: file.size,
    isImage,
    previewUrl,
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

export async function pickAttachmentFiles(acceptExtensions: readonly string[]): Promise<PlatformAttachmentInput[]> {
  const accept = acceptExtensions
    .map((ext) => ext.trim().replace(/^\.+/, ""))
    .filter(Boolean)
    .map((ext) => `.${ext}`)
    .join(",");
  const files = await pickBrowserFiles(accept, true);
  return files.map(fileToAttachment);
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
    cb(files.map(fileToAttachment));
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
      const blob = await readRawFileBlob(apiForWorkspace(workspaceUri), { workspaceUri, path });
      return blob.arrayBuffer();
    },
    staleTime: 30_000,
    gcTime: 60_000,
  });
}
