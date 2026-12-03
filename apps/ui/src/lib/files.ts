import type { CloudDirListing, CloudFileContent, CloudFileEntry } from "@orch/api-client";
import { apiFor, errorMessage, transportFetch } from "./transport";
import { useWorkspaceStore } from "./workspaces";

export async function listWorkspaceFiles(query: string, limit = 100): Promise<CloudFileEntry[]> {
  const ws = useWorkspaceStore.getState();
  const workspace = ws.activePath();
  const { data, error } = await apiFor(ws.activeTarget()).GET("/cloud/files/list", {
    params: { query: { workspace, query, limit } },
  });
  if (error || !data) throw new Error(errorMessage(error ?? "Failed to list workspace files"));
  return data.files;
}

export async function listWorkspaceDir(path = ""): Promise<CloudDirListing> {
  const ws = useWorkspaceStore.getState();
  const workspace = ws.activePath();
  const { data, error } = await apiFor(ws.activeTarget()).GET("/cloud/files/tree", {
    params: { query: { workspace, path } },
  });
  if (error || !data) throw new Error(errorMessage(error ?? "Failed to list directory"));
  return data;
}

export async function readTextFile(path: string): Promise<CloudFileContent> {
  const ws = useWorkspaceStore.getState();
  const workspace = ws.activePath();
  const { data, error } = await apiFor(ws.activeTarget()).GET("/cloud/files/text", {
    params: { query: { workspace, path } },
  });
  if (error || !data) throw new Error(errorMessage(error ?? "Failed to read file"));
  return data;
}

export async function readBinaryFile(path: string): Promise<ArrayBuffer> {
  const ws = useWorkspaceStore.getState();
  const workspace = ws.activePath();
  const qs = new URLSearchParams({ workspace, path });
  const resp = await transportFetch(ws.activeTarget(), `/cloud/files/binary?${qs.toString()}`);
  if (!resp.ok) {
    throw new Error(`Failed to read binary file (HTTP ${resp.status})`);
  }
  return resp.arrayBuffer();
}
