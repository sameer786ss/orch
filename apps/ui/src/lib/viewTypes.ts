import type {
  AttachmentViewDto,
  ChatMessageViewDto,
  MessageItemViewDto,
  SessionSummaryDto,
  ToolDisplayInfoDto,
  ToolIcon,
} from "@orch/protocol";

export type { ToolIcon };
export type ToolDisplayInfo = ToolDisplayInfoDto;
export type AttachmentView = AttachmentViewDto;
export type MessageItemView = MessageItemViewDto;
export type ChatMessageView = ChatMessageViewDto;
export type { SessionSummaryDto as SessionSummary };

export interface UiModelOption {
  id: string;
  provider: string;
  name: string;
  reasoning: boolean;
  supportsImages: boolean;
  contextWindow: number;
  maxTokens: number;
  thinkingEfforts: string[];
}

export interface BudgetView {
  costUsd: number;
  limitUsd: number;
  period: string;
  resetsOn?: string;
  allowed: boolean;
}
