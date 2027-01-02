import { streamUserEvents, type OrchFetchClient, type UserEventDto } from "@orch/api-client";
import { getClientConstants } from "@orch/api-client/core";
import { runtime } from "./runtime";
import type { SessionTarget } from "./runtime/types";
import { errorMessage, newId } from "./utils";

export { errorMessage, newId };

export const api = runtime.api;
export const cloudApi = runtime.cloudApi;

export function isCloudWorkspaceUri(workspaceUri?: string | null): boolean {
  if (!workspaceUri) return !runtime.supportsLocal;
  const c = getClientConstants();
  return workspaceUri === c.cloudDefaultWorkspace || workspaceUri.startsWith(c.cloudWorkspacePrefix);
}

export function targetForWorkspace(workspaceUri?: string | null): SessionTarget {
  if (!runtime.supportsLocal) return "cloud";
  return isCloudWorkspaceUri(workspaceUri) ? "cloud" : "local";
}

export function apiForTarget(target: SessionTarget): OrchFetchClient {
  if (target === "local" && runtime.localApi) {
    return runtime.localApi;
  }
  return runtime.cloudApi;
}

export function apiForWorkspace(workspaceUri?: string | null): OrchFetchClient {
  return apiForTarget(targetForWorkspace(workspaceUri));
}

export async function subscribeUserEvents(
  client: OrchFetchClient,
  onEvent: (ev: UserEventDto) => void,
  signal?: AbortSignal,
  lastEventId?: string,
  workspaceUri?: string,
): Promise<void> {
  const gen = await streamUserEvents(client, {
    workspaceUri,
    lastEventId,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}
