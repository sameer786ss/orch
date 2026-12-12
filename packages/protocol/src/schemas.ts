import { z } from "@hono/zod-openapi";
import type {
  AgentEvent,
  AgentMessage,
  AgentToolResult,
  ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  AssistantMessageEvent,
  ImageContent,
  Message,
  SystemMessage,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type {
  AgentSessionEvent,
  BranchSummaryEntry,
  CompactionEntry,
  CustomEntry,
  CustomMessageEntry,
  EditToolDetails,
  FileEntry,
  ModelChangeEntry,
  SessionContext,
  SessionEntry,
  SessionHeader,
  SessionInfoEntry,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
} from "@earendil-works/pi-coding-agent";

export type ContextEditEntry = Extract<SessionEntry, { type: "context_edit" }>;
export type LabelEntry = Extract<SessionEntry, { type: "label" }>;
export type UsageEntry = Extract<SessionEntry, { type: "usage" }>;

export type {
  AgentEvent,
  AgentMessage,
  AgentSessionEvent,
  AgentToolResult,
  AssistantMessage,
  AssistantMessageEvent,
  BranchSummaryEntry,
  CompactionEntry,
  CustomEntry,
  CustomMessageEntry,
  EditToolDetails,
  FileEntry,
  ImageContent,
  Message,
  ModelChangeEntry,
  SessionContext,
  SessionEntry,
  SessionHeader,
  SessionInfoEntry,
  SessionMessageEntry,
  SystemMessage,
  TextContent,
  ThinkingContent,
  ThinkingLevel,
  ThinkingLevelChangeEntry,
  ToolCall,
  ToolResultMessage,
  Usage,
  UserMessage,
};

export const ApiErrorSchema = z
  .object({
    error: z.string(),
    code: z.string(),
    details: z.unknown().optional(),
  })
  .openapi("ApiError");
export type ApiErrorDto = z.infer<typeof ApiErrorSchema>;

export const OkResponseSchema = z
  .object({
    ok: z.literal(true),
  })
  .openapi("OkResponse");
export type OkResponseDto = z.infer<typeof OkResponseSchema>;

export const HealthResponseSchema = z
  .object({
    status: z.enum(["ok", "draining"]),
    version: z.string(),
    node: z.string(),
  })
  .openapi("HealthResponse");
export type HealthResponseDto = z.infer<typeof HealthResponseSchema>;

export const ThinkingLevelSchema = z
  .enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"])
  .openapi("ThinkingLevel");

export const TextContentSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
    textSignature: z.string().optional(),
  })
  .openapi("TextContent");

export const ThinkingContentSchema = z
  .object({
    type: z.literal("thinking"),
    thinking: z.string(),
    thinkingSignature: z.string().optional(),
    redacted: z.boolean().optional(),
  })
  .openapi("ThinkingContent");

export const ImageContentSchema = z
  .object({
    type: z.literal("image"),
    data: z.string(),
    mimeType: z.string(),
  })
  .openapi("ImageContent");

export const ToolCallSchema = z
  .object({
    type: z.literal("toolCall"),
    id: z.string(),
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()),
    thoughtSignature: z.string().optional(),
    namespace: z.string().optional(),
    argumentsError: z.string().optional(),
  })
  .openapi("ToolCall");

export const UsageCostSchema = z
  .object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    total: z.number(),
    totalFromProvider: z.boolean().optional(),
  })
  .openapi("UsageCost");

export const UsageSchema = z
  .object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    cacheWrite1h: z.number().optional(),
    reasoning: z.number().optional(),
    imageOutput: z.number().optional(),
    totalTokens: z.number(),
    cost: UsageCostSchema,
  })
  .openapi("Usage");

export const AgentMessageSchema = z
  .record(z.string(), z.unknown())
  .openapi("AgentMessage");

export const SessionEntrySchema = z
  .object({
    type: z.string(),
    id: z.string(),
    parentId: z.string().nullable(),
    timestamp: z.string(),
  })
  .passthrough()
  .openapi("SessionEntry");

export const AgentSessionEventSchema = z
  .object({
    type: z.string(),
  })
  .passthrough()
  .openapi("AgentSessionEvent");

export const AuthUserSchema = z
  .object({
    id: z.string(),
    email: z.string().nullable().optional(),
    displayName: z.string().nullable().optional(),
    photoUrl: z.string().nullable().optional(),
    phoneNumber: z.string().nullable().optional(),
  })
  .openapi("AuthUser");
export type AuthUserDto = z.infer<typeof AuthUserSchema>;

export const AuthHandoffRequestSchema = z
  .object({
    codeChallenge: z.string().min(43).max(128),
    refreshToken: z.string().min(1),
  })
  .openapi("AuthHandoffRequest");

export const AuthHandoffResponseSchema = z
  .object({
    code: z.string(),
  })
  .openapi("AuthHandoffResponse");

export const AuthExchangeRequestSchema = z
  .object({
    code: z.string().min(1),
    codeVerifier: z.string().min(43).max(128),
  })
  .openapi("AuthExchangeRequest");

export const AuthRefreshRequestSchema = z
  .object({
    refreshToken: z.string().min(1),
  })
  .openapi("AuthRefreshRequest");

export const AuthTokensResponseSchema = z
  .object({
    idToken: z.string(),
    refreshToken: z.string(),
    expiresIn: z.number().int(),
    user: AuthUserSchema,
  })
  .openapi("AuthTokensResponse");
export type AuthTokensResponseDto = z.infer<typeof AuthTokensResponseSchema>;

export interface DesktopAuthTokens {
  idToken: string;
  refreshToken: string;
  expiresAt: number;
  user: AuthUserDto;
}

export const ModelOptionSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    name: z.string(),
    reasoning: z.boolean(),
    vision: z.boolean(),
    contextWindow: z.number().int(),
    maxTokens: z.number().int(),
    thinkingLevels: z.array(ThinkingLevelSchema),
  })
  .openapi("ModelOption");
export type ModelOptionDto = z.infer<typeof ModelOptionSchema>;

export const ClientLimitsSchema = z
  .object({
    maxAttachmentTotalBytes: z.number().int(),
    maxAttachmentFileBytes: z.number().int(),
    imageExtensions: z.array(z.string()),
  })
  .openapi("ClientLimits");
export type ClientLimitsDto = z.infer<typeof ClientLimitsSchema>;

export const BudgetStatusSchema = z
  .object({
    monthStart: z.string(),
    spentUsd: z.number(),
    limitUsd: z.number(),
    remainingUsd: z.number(),
    exceeded: z.boolean(),
  })
  .openapi("BudgetStatus");
export type BudgetStatusDto = z.infer<typeof BudgetStatusSchema>;

export const ProjectSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    workspaceUri: z.string(),
    repoUrl: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Project");
export type ProjectDto = z.infer<typeof ProjectSchema>;

export const CreateProjectRequestSchema = z
  .object({
    name: z.string().min(1).max(200),
    repoUrl: z.string().nullable().optional(),
    workspaceUri: z.string().nullable().optional(),
    initGit: z.boolean().optional(),
  })
  .openapi("CreateProjectRequest");
export type CreateProjectRequestDto = z.infer<typeof CreateProjectRequestSchema>;

export const AndroidReleaseSchema = z
  .object({
    versionCode: z.number().int(),
    versionName: z.string(),
    tag: z.string(),
    downloadUrl: z.string(),
    sha256: z.string(),
    sizeBytes: z.number().int(),
    releaseNotes: z.string().nullable().optional(),
    mandatory: z.boolean().optional(),
  })
  .openapi("AndroidRelease");
export type AndroidReleaseDto = z.infer<typeof AndroidReleaseSchema>;

export const BootstrapResponseSchema = z
  .object({
    user: AuthUserSchema,
    models: z.array(ModelOptionSchema),
    limits: ClientLimitsSchema,
    budget: BudgetStatusSchema,
    projects: z.array(ProjectSchema),
    latestAndroidRelease: AndroidReleaseSchema.nullable().optional(),
  })
  .openapi("BootstrapResponse");
export type BootstrapResponseDto = z.infer<typeof BootstrapResponseSchema>;

export const SessionSummarySchema = z
  .object({
    id: z.string(),
    workspaceUri: z.string(),
    title: z.string(),
    model: z.string(),
    thinkingLevel: ThinkingLevelSchema,
    totalInputTokens: z.number().int(),
    totalOutputTokens: z.number().int(),
    totalCostUsd: z.number(),
    isRunning: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    lastMessagePreview: z.string().nullable().optional(),
  })
  .openapi("SessionSummary");
export type SessionSummaryDto = z.infer<typeof SessionSummarySchema>;

export const SessionPageResponseSchema = z
  .object({
    sessions: z.array(SessionSummarySchema),
    nextCursor: z.string().nullable().optional(),
  })
  .openapi("SessionPageResponse");
export type SessionPageResponseDto = z.infer<typeof SessionPageResponseSchema>;

export const ViewerKindSchema = z
  .enum(["text", "markdown", "image", "pdf", "video", "audio", "binary"])
  .openapi("ViewerKind");
export type ViewerKind = z.infer<typeof ViewerKindSchema>;

export const DiffChangeKindSchema = z
  .enum(["modified", "created", "deleted", "renamed"])
  .openapi("DiffChangeKind");
export type DiffChangeKind = z.infer<typeof DiffChangeKindSchema>;

export const DiffLineKindSchema = z
  .enum(["context", "add", "remove"])
  .openapi("DiffLineKind");
export type DiffLineKind = z.infer<typeof DiffLineKindSchema>;

export const DiffLineSchema = z
  .object({
    kind: DiffLineKindSchema,
    oldLine: z.number().int().nullable().optional(),
    newLine: z.number().int().nullable().optional(),
    text: z.string(),
  })
  .openapi("DiffLine");
export type DiffLineDto = z.infer<typeof DiffLineSchema>;

export const DiffHunkSchema = z
  .object({
    header: z.string(),
    oldStart: z.number().int(),
    oldLines: z.number().int(),
    newStart: z.number().int(),
    newLines: z.number().int(),
    lines: z.array(DiffLineSchema),
  })
  .openapi("DiffHunk");
export type DiffHunkDto = z.infer<typeof DiffHunkSchema>;

export const FileDiffDocumentSchema = z
  .object({
    path: z.string(),
    kind: DiffChangeKindSchema,
    added: z.number().int(),
    removed: z.number().int(),
    truncated: z.boolean().default(false),
    hunks: z.array(DiffHunkSchema),
  })
  .openapi("FileDiffDocument");
export type FileDiffDocumentDto = z.infer<typeof FileDiffDocumentSchema>;

export const ToolDiffSummarySchema = z
  .object({
    id: z.string(),
    path: z.string(),
    kind: DiffChangeKindSchema,
    added: z.number().int(),
    removed: z.number().int(),
    firstChangedLine: z.number().int().nullable().optional(),
  })
  .openapi("ToolDiffSummary");
export type ToolDiffSummaryDto = z.infer<typeof ToolDiffSummarySchema>;

export const ToolIconSchema = z
  .enum(["file", "folder", "terminal", "search", "globe", "book", "cpu", "zapOff"])
  .openapi("ToolIcon");
export type ToolIcon = z.infer<typeof ToolIconSchema>;

export const ToolDisplayInfoSchema = z
  .object({
    label: z.string(),
    activeLabel: z.string(),
    icon: ToolIconSchema,
    filename: z.string().nullable().optional(),
    fullPath: z.string().nullable().optional(),
    lineRange: z.string().nullable().optional(),
    addedLines: z.number().int().nullable().optional(),
    removedLines: z.number().int().nullable().optional(),
    targetText: z.string().nullable().optional(),
    connector: z.string().nullable().optional(),
    opensArtifact: z.boolean().default(false),
  })
  .openapi("ToolDisplayInfo");
export type ToolDisplayInfoDto = z.infer<typeof ToolDisplayInfoSchema>;

export const AttachmentViewSchema = z
  .object({
    name: z.string(),
    path: z.string().nullable().optional(),
    uploadKey: z.string().nullable().optional(),
    mime: z.string().nullable().optional(),
    isImage: z.boolean().default(false),
  })
  .openapi("AttachmentView");
export type AttachmentViewDto = z.infer<typeof AttachmentViewSchema>;

export const MessageItemViewSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("work"),
      id: z.string(),
      active: z.boolean().default(false),
      stopped: z.boolean().default(false),
      durationMs: z.number().int().nullable().optional(),
    }),
    z.object({
      type: z.literal("reasoning"),
      id: z.string(),
      text: z.string().default(""),
      active: z.boolean().default(false),
      durationMs: z.number().int().nullable().optional(),
    }),
    z.object({
      type: z.literal("toolCall"),
      id: z.string(),
      name: z.string(),
      status: z.enum(["running", "completed", "error"]).default("completed"),
      display: ToolDisplayInfoSchema,
      output: z.string().nullable().optional(),
      diff: ToolDiffSummarySchema.nullable().optional(),
      durationMs: z.number().int().nullable().optional(),
    }),
    z.object({
      type: z.literal("text"),
      id: z.string(),
      text: z.string().default(""),
    }),
    z.object({
      type: z.literal("compacted"),
      id: z.string(),
      ts: z.number().int().default(0),
      originalMessageCount: z.number().int().default(0),
    }),
  ])
  .openapi("MessageItemView");
export type MessageItemViewDto = z.infer<typeof MessageItemViewSchema>;

export const ChatMessageViewSchema = z
  .object({
    id: z.string(),
    role: z.enum(["user", "assistant"]),
    ts: z.number().int(),
    text: z.string().nullable().optional(),
    attachments: z.array(AttachmentViewSchema).default([]),
    items: z.array(MessageItemViewSchema).default([]),
    streaming: z.boolean().optional(),
    notice: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
  })
  .openapi("ChatMessageView");
export type ChatMessageViewDto = z.infer<typeof ChatMessageViewSchema>;

export const TurnUsageSchema = z
  .object({
    contextTokens: z.number().int().default(0),
    cachedTokens: z.number().int().default(0),
    inputTokens: z.number().int().default(0),
    outputTokens: z.number().int().default(0),
    reasoningTokens: z.number().int().default(0),
  })
  .openapi("TurnUsage");
export type TurnUsageDto = z.infer<typeof TurnUsageSchema>;

export const UiStreamEventSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("turn_sync"),
      messages: z.array(ChatMessageViewSchema).default([]),
      diffs: z.record(z.string(), FileDiffDocumentSchema).default({}),
      activeTurn: ChatMessageViewSchema.optional(),
      steering: z.array(z.string()).default([]),
      followUp: z.array(z.string()).default([]),
      isRunning: z.boolean(),
    }),
    z.object({
      type: z.literal("turn_start"),
      messageId: z.string(),
      workId: z.string(),
      ts: z.number().int(),
    }),
    z.object({
      type: z.literal("user_committed"),
      message: ChatMessageViewSchema.optional(),
    }),
    z.object({
      type: z.literal("queue_updated"),
      steering: z.array(z.string()).default([]),
      followUp: z.array(z.string()).default([]),
    }),
    z.object({
      type: z.literal("item_delta"),
      itemId: z.string(),
      itemType: z.enum(["text", "reasoning"]),
      delta: z.string().default(""),
    }),
    z.object({
      type: z.literal("item_upsert"),
      item: MessageItemViewSchema,
      workActive: z.boolean().nullable().optional(),
      notice: z.string().nullable().optional(),
      error: z.string().nullable().optional(),
    }),
    z.object({
      type: z.literal("diff_ready"),
      toolCallId: z.string(),
      diff: FileDiffDocumentSchema,
    }),
    z.object({
      type: z.literal("file_written"),
      path: z.string(),
    }),
    z.object({
      type: z.literal("usage_updated"),
      usage: TurnUsageSchema,
    }),
    z.object({
      type: z.literal("turn_notice"),
      notice: z.string().nullable().optional(),
    }),
    z.object({
      type: z.literal("turn_error"),
      message: z.string(),
    }),
    z.object({
      type: z.literal("turn_done"),
      aborted: z.boolean().default(false),
    }),
  ])
  .openapi("UiStreamEvent");
export type UiStreamEventDto = z.infer<typeof UiStreamEventSchema>;

export const DictationEventSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("partial"),
      text: z.string(),
    }),
    z.object({
      type: z.literal("final"),
      text: z.string(),
    }),
    z.object({
      type: z.literal("stopped"),
    }),
    z.object({
      type: z.literal("error"),
      message: z.string(),
    }),
  ])
  .openapi("DictationEvent");
export type DictationEventDto = z.infer<typeof DictationEventSchema>;

export const SessionHistoryResponseSchema = z
  .object({
    sessionId: z.string(),
    cwd: z.string(),
    messages: z.array(ChatMessageViewSchema).default([]),
    latestUsage: TurnUsageSchema.nullable().optional(),
    diffs: z.record(z.string(), FileDiffDocumentSchema).default({}),
    hasMore: z.boolean(),
    nextBefore: z.number().int().nullable().optional(),
    isRunning: z.boolean(),
  })
  .openapi("SessionHistoryResponse");
export interface SessionHistoryResponseDto {
  sessionId: string;
  cwd: string;
  messages: ChatMessageViewDto[];
  latestUsage?: TurnUsageDto | null;
  diffs: Record<string, FileDiffDocumentDto>;
  hasMore: boolean;
  nextBefore?: number | null;
  isRunning: boolean;
}

export const UpdateSessionModelRequestSchema = z
  .object({
    model: z.string().min(1).optional(),
    thinkingLevel: ThinkingLevelSchema.optional(),
  })
  .openapi("UpdateSessionModelRequest");

export const UploadRefSchema = z
  .object({
    uploadKey: z.string(),
    name: z.string(),
    mime: z.string(),
    sizeBytes: z.number().int(),
    width: z.number().int().nullable().optional(),
    height: z.number().int().nullable().optional(),
  })
  .openapi("UploadRef");
export type UploadRefDto = z.infer<typeof UploadRefSchema>;

export const AttachmentRefSchema = z
  .object({
    uploadKey: z.string(),
    name: z.string(),
    mime: z.string(),
    sizeBytes: z.number().int(),
    width: z.number().int().nullable().optional(),
    height: z.number().int().nullable().optional(),
  })
  .openapi("AttachmentRef");
export type AttachmentRefDto = z.infer<typeof AttachmentRefSchema>;

export const ChatSendRequestSchema = z
  .object({
    sessionId: z.string().min(1),
    workspaceUri: z.string().min(1),
    text: z.string(),
    attachments: z.array(AttachmentRefSchema).default([]),
    model: z.string().optional(),
    thinkingLevel: ThinkingLevelSchema.optional(),
  })
  .openapi("ChatSendRequest");
export type ChatSendRequestDto = z.infer<typeof ChatSendRequestSchema>;

export const PromptDispositionSchema = z
  .enum(["started", "queued", "handled"])
  .openapi("PromptDisposition");
export type PromptDispositionDto = z.infer<typeof PromptDispositionSchema>;

export const ChatSessionActionRequestSchema = z
  .object({
    sessionId: z.string().min(1),
  })
  .openapi("ChatSessionActionRequest");

export const ChatActionResponseSchema = z
  .object({
    sessionId: z.string(),
    accepted: z.boolean(),
    disposition: PromptDispositionSchema.optional(),
  })
  .openapi("ChatActionResponse");
export type ChatActionResponseDto = z.infer<typeof ChatActionResponseSchema>;

export const DirEntrySchema = z
  .object({
    name: z.string(),
    path: z.string(),
    isDir: z.boolean(),
    sizeBytes: z.number().int().nullable().optional(),
    modifiedAt: z.string().nullable().optional(),
  })
  .openapi("DirEntry");
export type DirEntryDto = z.infer<typeof DirEntrySchema>;

export const FileListResponseSchema = z
  .object({
    workspaceUri: z.string(),
    entries: z.array(DirEntrySchema),
    truncated: z.boolean(),
  })
  .openapi("FileListResponse");
export type FileListResponseDto = z.infer<typeof FileListResponseSchema>;

export const FileContentResponseSchema = z
  .object({
    path: z.string(),
    mime: z.string(),
    isBinary: z.boolean(),
    viewerKind: ViewerKindSchema.default("text"),
    content: z.string().nullable().optional(),
    truncated: z.boolean(),
    sizeBytes: z.number().int(),
  })
  .openapi("FileContentResponse");
export type FileContentResponseDto = z.infer<typeof FileContentResponseSchema>;

export const FileSearchMatchSchema = z
  .object({
    path: z.string(),
    line: z.number().int().nullable().optional(),
    text: z.string().nullable().optional(),
  })
  .openapi("FileSearchMatch");
export type FileSearchMatchDto = z.infer<typeof FileSearchMatchSchema>;

export const FileSearchResponseSchema = z
  .object({
    matches: z.array(FileSearchMatchSchema),
    truncated: z.boolean(),
  })
  .openapi("FileSearchResponse");

export const WebSearchArgsSchema = z
  .object({
    query: z.string().min(1),
    topic: z.enum(["general", "news", "finance"]).optional(),
    includeDomains: z.array(z.string()).optional(),
    excludeDomains: z.array(z.string()).optional(),
  })
  .openapi("WebSearchArgs");
export type WebSearchArgsDto = z.infer<typeof WebSearchArgsSchema>;

export const WebSearchResultItemSchema = z
  .object({
    title: z.string(),
    url: z.string(),
    content: z.string(),
    score: z.number(),
    publishedDate: z.string().nullable().optional(),
  })
  .openapi("WebSearchResultItem");

export const WebSearchResponseSchema = z
  .object({
    query: z.string(),
    answer: z.string().nullable().optional(),
    results: z.array(WebSearchResultItemSchema),
  })
  .openapi("WebSearchResponse");
export type WebSearchResponseDto = z.infer<typeof WebSearchResponseSchema>;

export const ComposioToolkitSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    logo: z.string().nullable().optional(),
    connected: z.boolean(),
    connectionId: z.string().nullable().optional(),
  })
  .openapi("ComposioToolkit");
export type ComposioToolkitDto = z.infer<typeof ComposioToolkitSchema>;

export const ComposioToolkitsResponseSchema = z
  .object({
    toolkits: z.array(ComposioToolkitSchema),
  })
  .openapi("ComposioToolkitsResponse");

export const ComposioSearchRequestSchema = z
  .object({
    query: z.string().min(1),
    toolkit: z.string().optional(),
    limit: z.number().int().min(1).max(30).default(10),
  })
  .openapi("ComposioSearchRequest");

export const ComposioToolSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    toolkit: z.string(),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("ComposioTool");
export type ComposioToolDto = z.infer<typeof ComposioToolSchema>;

export const ComposioSearchResponseSchema = z
  .object({
    tools: z.array(ComposioToolSchema),
  })
  .openapi("ComposioSearchResponse");

export const ComposioExecuteRequestSchema = z
  .object({
    slug: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).default({}),
  })
  .openapi("ComposioExecuteRequest");

export const ComposioExecuteResponseSchema = z
  .object({
    successful: z.boolean(),
    data: z.unknown(),
    error: z.string().nullable().optional(),
  })
  .openapi("ComposioExecuteResponse");

export const ComposioConnectRequestSchema = z
  .object({
    toolkit: z.string().min(1),
    callbackUrl: z.string().url().optional(),
  })
  .openapi("ComposioConnectRequest");
export type ComposioConnectRequestDto = z.infer<typeof ComposioConnectRequestSchema>;

export const ComposioConnectResponseSchema = z
  .object({
    redirectUrl: z.string().nullable().optional(),
    connectionId: z.string(),
    status: z.string(),
  })
  .openapi("ComposioConnectResponse");

export const UtilityTitleRequestSchema = z
  .object({
    prompt: z.string().min(1).max(4000),
  })
  .openapi("UtilityTitleRequest");

export const UtilityTitleResponseSchema = z
  .object({
    title: z.string(),
  })
  .openapi("UtilityTitleResponse");

export const TranscribeTicketResponseSchema = z
  .object({
    ticket: z.string(),
    wsPath: z.string(),
    sampleRate: z.number().int(),
  })
  .openapi("TranscribeTicketResponse");

export const UserEventSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("session_updated"),
      seq: z.number().int(),
      session: SessionSummarySchema,
    }),
    z.object({
      type: z.literal("session_deleted"),
      seq: z.number().int(),
      sessionId: z.string(),
    }),
    z.object({
      type: z.literal("budget_updated"),
      seq: z.number().int(),
      budget: BudgetStatusSchema,
    }),
    z.object({
      type: z.literal("workspace_files_changed"),
      seq: z.number().int(),
      workspaceUri: z.string(),
      paths: z.array(z.string()).default([]),
    }),
    z.object({
      type: z.literal("resync_required"),
      seq: z.number().int(),
    }),
    z.object({
      type: z.literal("heartbeat"),
      seq: z.number().int(),
    }),
  ])
  .openapi("UserEvent");
export type UserEventDto = z.infer<typeof UserEventSchema>;
