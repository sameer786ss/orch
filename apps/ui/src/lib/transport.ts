import { streamUserEvents, type UserEventDto } from "@orch/api-client";
import {
  errorMessage,
  newId,
  openCloudDictation,
  stopCloudDictation,
  type DictationEvent,
} from "./media";
import { runtime } from "./runtime";

export { errorMessage, newId, type DictationEvent };

export const api = runtime.api;

export async function startDictation(cb: (ev: DictationEvent) => void): Promise<void> {
  const { data, error } = await api.POST("/v1/gateway/transcribe/token");
  if (error || !data?.token) {
    throw new Error(errorMessage(error ?? "Failed to acquire voice transcription token"));
  }
  await openCloudDictation(data.token, cb);
}

export async function stopDictation(): Promise<void> {
  await stopCloudDictation();
}

export async function subscribeUserEvents(
  onEvent: (ev: UserEventDto) => void,
  signal?: AbortSignal,
  lastEventId?: string,
  workspaceUri?: string,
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
