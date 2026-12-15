import { MastraClient } from "@mastra/client-js";
import { ORCH_AGENT_CONTROLLER_ID } from "@orch/protocol";
import { runtime } from "./runtime";

export const mastraClient = new MastraClient({
  baseUrl: runtime.apiBaseUrl,
  apiPrefix: "/api",
  credentials: runtime.kind === "web" ? "include" : "omit",
  fetch: runtime.fetch,
});

export function getOrchSessionClient(userId: string, threadId: string) {
  return mastraClient
    .getAgentController(ORCH_AGENT_CONTROLLER_ID)
    .session(`${userId}:${threadId}`);
}
