import { streamUserEvents, type UserEventDto } from "@orch/api-client";
import { runtime } from "./runtime";
import { errorMessage, newId } from "./utils";

export { errorMessage, newId };

export const api = runtime.api;

export async function subscribeUserEvents(
  onEvent: (ev: UserEventDto) => void,
  signal?: AbortSignal,
  lastEventId?: string | null,
  workspaceUri?: string,
  onSseId?: (id: string) => void,
): Promise<void> {
  const gen = await streamUserEvents(api, {
    workspaceUri,
    lastEventId,
    signal,
    onSseId,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}
