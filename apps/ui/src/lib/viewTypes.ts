import type {
  AttachmentViewDto,
  BudgetStatusDto,
  ChatMessageViewDto,
  ComposioToolkitDto,
  DirEntryDto,
  FileListResponseDto,
  MessageItemViewDto,
  ModelOptionDto,
  SessionSummaryDto,
  ToolDisplayInfoDto,
  ToolIcon,
} from "@orch/protocol";

export type {
  BudgetStatusDto,
  ComposioToolkitDto,
  DirEntryDto,
  FileListResponseDto,
  ModelOptionDto,
  ToolIcon,
};
export type ToolDisplayInfo = ToolDisplayInfoDto;
export type AttachmentView = AttachmentViewDto;
export type MessageItemView = MessageItemViewDto;
export type ChatMessageView = ChatMessageViewDto;
export type SessionSummary = SessionSummaryDto;

export function formatBudgetResetDate(monthStart: string): string {
  const dt = new Date(`${monthStart}T00:00:00Z`);
  dt.setUTCMonth(dt.getUTCMonth() + 1);
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
