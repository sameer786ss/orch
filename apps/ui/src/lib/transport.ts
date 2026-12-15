import { streamUserEvents, type UserEventDto } from "@orch/api-client";
import {
  errorMessage,
  newId,
  openCloudDictation,
  stopCloudDictation,
  type DictationEvent,
} from "./cloudClient";
import { runtime } from "./runtime";

export { errorMessage, newId, type DictationEvent };

export const api = runtime.api;

export async function startDictation(cb: (ev: DictationEvent) => void): Promise<void> {
  const { data, error } = await api.POST("/v1/transcribe/token");
  if (error || !data?.token) {
    throw new Error(errorMessage(error ?? "Failed to acquire voice transcription token"));
  }
  await openCloudDictation(data.token, cb);
}

export async function stopDictation(): Promise<void> {
  await stopCloudDictation();
}

export async function subscribeUserEvents(
  workspaceUri: string | undefined,
  onEvent: (ev: UserEventDto) => void,
  signal?: AbortSignal,
  lastEventId?: string,
): Promise<void> {
  const gen = await streamUserEvents(api, {
    workspaceUri,
    lastEventId,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}
