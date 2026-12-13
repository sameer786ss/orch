import {
  streamChatEvents,
  streamUserEvents,
  type UiStreamEventDto,
  type UserEventDto,
} from "@orch/api-client";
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
  const token = await runtime.getActiveToken();
  await openCloudDictation(token, cb);
}

export async function stopDictation(): Promise<void> {
  await stopCloudDictation();
}

export async function attachSessionStream(
  sessionId: string,
  onEvent: (ev: UiStreamEventDto) => void,
  signal?: AbortSignal,
  includeHistory = true,
): Promise<void> {
  const gen = await streamChatEvents(api, {
    sessionId,
    includeHistory,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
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
