import type { DirEntryDto, FileContentResponseDto } from "@orch/api-client";
import { classifyViewerKind, MAX_TEXT_FILE_BYTES } from "@orch/protocol";
import { useArtifactsStore } from "./artifacts";
import { authorizedFetch, errorMessage, getTargetClient, type OrchTarget } from "./transport";
import { useWorkspaceStore } from "./workspaces";

export interface CloudFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes?: number | null;
}

export interface CloudTreeEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes?: number | null;
  modifiedAt?: string | null;
}

export interface CloudDirListing {
  entries: CloudTreeEntry[];
  truncated: boolean;
}

export type CloudFileContent = FileContentResponseDto;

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
  target: OrchTarget,
  workspaceUri: string,
  treeVersion: number,
): Promise<DirEntryDto[]> {
  const key = `${target}:${workspaceUri}:${treeVersion}`;
  if (fileListCache?.key === key) {
    return fileListCache.entries;
  }
  if (inflightFileList?.key === key) {
    return inflightFileList.promise;
  }

  const promise = (async () => {
    const api = await getTargetClient(target);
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
): Promise<CloudFileEntry[]> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();
  const target = ws.activeTarget();
  const treeVersion = useArtifactsStore.getState().treeVersion;
  const entries = await fetchWorkspaceFileIndex(target, workspaceUri, treeVersion);

  const q = query.trim().toLowerCase();
  return entries
    .filter((e) => !e.isDir && (!q || e.path.toLowerCase().includes(q)))
    .slice(0, limit);
}

export async function listWorkspaceDir(dir = ""): Promise<CloudDirListing> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();
  const target = ws.activeTarget();
  const reqDir = dir || ".";
  const api = await getTargetClient(target);

  const { data, error } = await api.GET("/v1/files", {
    params: { query: { workspaceUri, dir: reqDir } },
  });
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to list directory"));
  }
  return { entries: data.entries, truncated: data.truncated };
}

export async function readTextFile(path: string): Promise<CloudFileContent> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();
  const target = ws.activeTarget();

  if (path.startsWith(UPLOAD_SCHEME)) {
    const key = path.slice(UPLOAD_SCHEME.length);
    const qs = new URLSearchParams({ workspaceUri, key });
    const resp = await authorizedFetch(target, `/v1/uploads?${qs.toString()}`);
    if (!resp.ok) {
      throw new Error(`Failed to read upload (HTTP ${resp.status})`);
    }
    const mime = resp.headers.get("content-type") || "application/octet-stream";
    const buf = await resp.arrayBuffer();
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

  const api = await getTargetClient(target);
  const { data, error } = await api.GET("/v1/files/content", {
    params: { query: { workspaceUri, path } },
  });
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to read file"));
  }
  return data as CloudFileContent;
}

export async function readBinaryFile(path: string): Promise<ArrayBuffer> {
  const ws = useWorkspaceStore.getState();
  const workspaceUri = ws.activePath();
  const target = ws.activeTarget();

  if (path.startsWith(UPLOAD_SCHEME)) {
    const key = path.slice(UPLOAD_SCHEME.length);
    const qs = new URLSearchParams({ workspaceUri, key });
    const resp = await authorizedFetch(target, `/v1/uploads?${qs.toString()}`);
    if (!resp.ok) {
      throw new Error(`Failed to read upload (HTTP ${resp.status})`);
    }
    return resp.arrayBuffer();
  }

  const qs = new URLSearchParams({
    workspaceUri,
    path,
    raw: "true",
  });
  const resp = await authorizedFetch(target, `/v1/files/content?${qs.toString()}`);
  if (!resp.ok) {
    throw new Error(`Failed to read binary file (HTTP ${resp.status})`);
  }
  return resp.arrayBuffer();
}
