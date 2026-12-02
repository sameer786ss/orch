import createFetchClient from "openapi-fetch";
import createReactQueryClient from "openapi-react-query";
import { QueryClient } from "@tanstack/react-query";
import type { components, paths } from "./schema";

export type { components, paths };

export type Schemas = components["schemas"];

export type OkResponse = Schemas["OkResponse"];
export type RedirectUrlResponse = Schemas["RedirectUrlResponse"];
export type UserDisplay = Schemas["UserDisplay"];
export type AuthUserDto = Schemas["AuthUserDto"];
export type AuthExchangeResponse = Schemas["AuthExchangeResponse"];
export type AuthRefreshRequest = Schemas["AuthRefreshRequest"];
export type AuthRefreshResponse = Schemas["AuthRefreshResponse"];
export type ModelInfo = Schemas["ModelInfo"];
export type ClientLimits = Schemas["ClientLimits"];
export type BudgetDto = Schemas["BudgetDto"];
export type CloudProjectDto = Schemas["CloudProjectDto"];
export type CreateProjectRequest = Schemas["CreateProjectRequest"];
export type BootstrapResponse = Schemas["BootstrapResponse"];
export type ConnectorCatalogEntry = Schemas["ConnectorCatalogEntry"];
export type ConnectorAccountDto = Schemas["ConnectorAccountDto"];
export type ConnectorDto = Schemas["ConnectorDto"];
export type ConnectorConnectRequest = Schemas["ConnectorConnectRequest"];
export type TranscribeTicketResponse = Schemas["TranscribeTicketResponse"];
export type TerminalTicketResponse = Schemas["TerminalTicketResponse"];
export type DictationEvent = Schemas["DictationEvent"];
export type BlobRef = Schemas["BlobRef"];
export type StartTurnRequest = Schemas["StartTurnRequest"];
export type StartTurnResponse = Schemas["StartTurnResponse"];
export type SessionSummary = Schemas["SessionSummary"];
export type SessionPageResponse = Schemas["SessionPageResponse"];
export type ToolIcon = Schemas["ToolIcon"];
export type ToolStatus = Schemas["ToolStatus"];
export type ToolDisplayInfo = Schemas["ToolDisplayInfo"];
export type TurnUsage = Schemas["TurnUsage"];
export type HistoryUserPart = Schemas["HistoryUserPart"];
export type ChatEvent = Schemas["ChatEvent"];
export type SessionRecord = Schemas["SessionRecord"];
export type SessionRecordPage = Schemas["SessionRecordPage"];
export type LiveTurnItem = Schemas["LiveTurnItem"];
export type ActiveTurnSnapshot = Schemas["ActiveTurnSnapshot"];
export type SessionStreamEvent = Schemas["SessionStreamEvent"];
export type UserEvent = Schemas["UserEvent"];
export type CloudFileEntry = Schemas["CloudFileEntry"];
export type CloudFileListResponse = Schemas["CloudFileListResponse"];
export type CloudTreeEntry = Schemas["CloudTreeEntry"];
export type CloudDirListing = Schemas["CloudDirListing"];
export type CloudFileContent = Schemas["CloudFileContent"];
export type MessageRole = Schemas["MessageRole"];
export type AttachmentView = Schemas["AttachmentView"];
export type MessageItemView = Schemas["MessageItemView"];
export type ChatMessageView = Schemas["ChatMessageView"];
export type ActiveTurnView = Schemas["ActiveTurnView"];

export function createOrchClient(fetchImpl: typeof globalThis.fetch, baseUrl = "") {
  const fetchClient = createFetchClient<paths>({
    baseUrl,
    fetch: fetchImpl,
  });
  const queryApi = createReactQueryClient(fetchClient);
  return { fetchClient, queryApi };
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 10_000,
        refetchOnWindowFocus: false,
      },
    },
  });
}
