import createFetchClient from "openapi-fetch";
import type { components, paths } from "./schema";

export type { components, paths };

export type Schemas = components["schemas"];

export type AuthUserDto = Schemas["AuthUserDto"];
export type ModelInfo = Schemas["ModelInfo"];
export type ClientLimits = Schemas["ClientLimits"];
export type BudgetDto = Schemas["BudgetDto"];
export type CloudProjectDto = Schemas["CloudProjectDto"];
export type BootstrapResponse = Schemas["BootstrapResponse"];
export type ConnectorCatalogEntry = Schemas["ConnectorCatalogEntry"];
export type ConnectorAccountDto = Schemas["ConnectorAccountDto"];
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
export type SessionRecordPage = Schemas["SessionRecordPage"];
export type SessionStreamEvent = Schemas["SessionStreamEvent"];
export type UserEvent = Schemas["UserEvent"];
export type CloudFileEntry = Schemas["CloudFileEntry"];
export type CloudFileListResponse = Schemas["CloudFileListResponse"];
export type CloudTreeEntry = Schemas["CloudTreeEntry"];
export type CloudDirListing = Schemas["CloudDirListing"];
export type CloudFileContent = Schemas["CloudFileContent"];
export type AttachmentView = Schemas["AttachmentView"];
export type DiffChangeKind = Schemas["DiffChangeKind"];
export type DiffLineKind = Schemas["DiffLineKind"];
export type DiffLine = Schemas["DiffLine"];
export type DiffHunk = Schemas["DiffHunk"];
export type FileDiffDocument = Schemas["FileDiffDocument"];
export type ToolDiffSummary = Schemas["ToolDiffSummary"];
export type MessageItemView = Schemas["MessageItemView"];
export type ChatMessageView = Schemas["ChatMessageView"];
export type ActiveTurnView = Schemas["ActiveTurnView"];

export function createOrchClient(fetchImpl: typeof globalThis.fetch, baseUrl = "") {
  return createFetchClient<paths>({
    baseUrl,
    fetch: fetchImpl,
  });
}
