import { z } from "@hono/zod-openapi";
import {
  MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_DATA_URL_CHARS,
  TERMINAL_MAX_COLS,
  TERMINAL_MAX_ROWS,
  TERMINAL_MIN_COLS,
  TERMINAL_MIN_ROWS,
  THINKING_LEVELS,
} from "./constants.ts";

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

export const HealthStatusSchema = z.enum(["ok", "draining"]).openapi("HealthStatus");
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const HealthResponseSchema = z
  .object({
    status: HealthStatusSchema,
    version: z.string(),
    node: z.string(),
  })
  .openapi("HealthResponse");
export type HealthResponseDto = z.infer<typeof HealthResponseSchema>;

export const ThinkingLevelSchema = z.enum(THINKING_LEVELS).openapi("ThinkingLevel");
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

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

export const AuthExchangeResponseSchema = z
  .object({
    customToken: z.string(),
    user: AuthUserSchema,
  })
  .openapi("AuthExchangeResponse");
export type AuthExchangeResponseDto = z.infer<typeof AuthExchangeResponseSchema>;

export const AuthSessionResponseSchema = z
  .object({
    user: AuthUserSchema,
  })
  .openapi("AuthSessionResponse");
export type AuthSessionResponseDto = z.infer<typeof AuthSessionResponseSchema>;

export const DesktopAuthTokensSchema = z.object({
  idToken: z.string(),
  expiresAt: z.number(),
  user: AuthUserSchema,
});
export type DesktopAuthTokens = z.infer<typeof DesktopAuthTokensSchema>;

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

export const WorkspaceRefSchema = z
  .object({
    workspaceUri: z.string(),
    label: z.string(),
    repoUrl: z.string().nullable().optional(),
    lastUsedAt: z.string(),
  })
  .openapi("WorkspaceRef");
export type WorkspaceRefDto = z.infer<typeof WorkspaceRefSchema>;

export const RegisterWorkspaceRequestSchema = z
  .object({
    label: z.string().min(1).max(200),
    workspaceUri: z.string().nullable().optional(),
    repoUrl: z.string().nullable().optional(),
    initGit: z.boolean().optional(),
  })
  .openapi("RegisterWorkspaceRequest");
export type RegisterWorkspaceRequestDto = z.infer<typeof RegisterWorkspaceRequestSchema>;

export const AttachmentInputSchema = z
  .object({
    name: z.string().min(1).max(255),
    mime: z.string().min(1).max(255),
    dataUrl: z.string().min(1).max(MAX_ATTACHMENT_DATA_URL_CHARS),
    sizeBytes: z.number().int().nonnegative().optional(),
  })
  .openapi("AttachmentInput");
export type AttachmentInputDto = z.infer<typeof AttachmentInputSchema>;

export const RunStatusSchema = z
  .enum(["running", "waiting_interaction", "completed", "failed", "cancelled"])
  .openapi("RunStatus");
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ToolIconSchema = z
  .enum(["file", "folder", "terminal", "search", "globe", "book", "cpu", "zapOff", "tasks"])
  .openapi("ToolIcon");
export type ToolIcon = z.infer<typeof ToolIconSchema>;

export const ToolDisplaySchema = z
  .object({
    label: z.string(),
    activeLabel: z.string(),
    icon: ToolIconSchema,
    filename: z.string().nullable().optional(),
    fullPath: z.string().nullable().optional(),
    lineRange: z.string().nullable().optional(),
    targetText: z.string().nullable().optional(),
    connector: z.string().nullable().optional(),
    opensArtifact: z.boolean(),
  })
  .openapi("ToolDisplay");
export type ToolDisplayDto = z.infer<typeof ToolDisplaySchema>;

export const WorkedThoughtItemSchema = z
  .object({
    type: z.literal("thought"),
    id: z.string(),
    text: z.string(),
    startedAt: z.number().int(),
    finishedAt: z.number().int().nullable().optional(),
    durationMs: z.number().int().nullable().optional(),
  })
  .openapi("WorkedThoughtItem");
export type WorkedThoughtItemDto = z.infer<typeof WorkedThoughtItemSchema>;

export const WorkedToolCallStatusSchema = z
  .enum(["running", "waiting_approval", "completed", "error", "denied"])
  .openapi("WorkedToolCallStatus");
export type WorkedToolCallStatus = z.infer<typeof WorkedToolCallStatusSchema>;

export const WorkedToolCallItemSchema = z
  .object({
    type: z.literal("tool_call"),
    id: z.string(),
    toolCallId: z.string(),
    toolName: z.string(),
    args: z.record(z.string(), z.unknown()).nullable().optional(),
    display: ToolDisplaySchema,
    status: WorkedToolCallStatusSchema,
    result: z.unknown().nullable().optional(),
    isError: z.boolean().optional(),
  })
  .openapi("WorkedToolCallItem");
export type WorkedToolCallItemDto = z.infer<typeof WorkedToolCallItemSchema>;

export const WorkedItemSchema = z
  .discriminatedUnion("type", [WorkedThoughtItemSchema, WorkedToolCallItemSchema])
  .openapi("WorkedItem");
export type WorkedItemDto = z.infer<typeof WorkedItemSchema>;

export const TimelineBlockSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("user"),
      id: z.string(),
      threadId: z.string(),
      runId: z.string(),
      seq: z.number().int(),
      text: z.string(),
      attachments: z.array(AttachmentInputSchema).optional(),
      startedAt: z.number().int(),
      finishedAt: z.number().int().nullable().optional(),
      durationMs: z.number().int().nullable().optional(),
    }),
    z.object({
      kind: z.literal("response"),
      id: z.string(),
      threadId: z.string(),
      runId: z.string(),
      seq: z.number().int(),
      text: z.string(),
      startedAt: z.number().int(),
      finishedAt: z.number().int().nullable().optional(),
      durationMs: z.number().int().nullable().optional(),
    }),
    z.object({
      kind: z.literal("worked"),
      id: z.string(),
      threadId: z.string(),
      runId: z.string(),
      seq: z.number().int(),
      items: z.array(WorkedItemSchema),
      startedAt: z.number().int(),
      finishedAt: z.number().int().nullable().optional(),
      durationMs: z.number().int().nullable().optional(),
    }),
    z.object({
      kind: z.literal("compaction"),
      id: z.string(),
      threadId: z.string(),
      runId: z.string(),
      seq: z.number().int(),
      status: z.enum(["running", "completed", "failed"]),
      tokensBefore: z.number().int(),
      tokensAfter: z.number().int().nullable().optional(),
      contextWindow: z.number().int(),
      thresholdPct: z.number().int(),
      summary: z.string().nullable().optional(),
      startedAt: z.number().int(),
      finishedAt: z.number().int().nullable().optional(),
      durationMs: z.number().int().nullable().optional(),
    }),
  ])
  .openapi("TimelineBlock");
export type TimelineBlockDto = z.infer<typeof TimelineBlockSchema>;

export const ApprovalDecisionSchema = z
  .enum(["allow_once", "always_allow_command", "always_allow_workspace", "deny"])
  .openapi("ApprovalDecision");
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const InteractionStatusSchema = z
  .enum(["pending", "resolved", "expired"])
  .openapi("InteractionStatus");
export type InteractionStatus = z.infer<typeof InteractionStatusSchema>;

export const InteractionSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("approval"),
      id: z.string(),
      runId: z.string(),
      threadId: z.string(),
      toolCallId: z.string(),
      toolName: z.literal("run_command"),
      command: z.string(),
      cwd: z.string(),
      status: InteractionStatusSchema,
      decision: ApprovalDecisionSchema.nullable().optional(),
      createdAt: z.string(),
      resolvedAt: z.string().nullable().optional(),
    }),
    z.object({
      kind: z.literal("question"),
      id: z.string(),
      runId: z.string(),
      threadId: z.string(),
      toolCallId: z.string(),
      question: z.string(),
      options: z.array(z.string()),
      allowFreeText: z.boolean(),
      status: InteractionStatusSchema,
      answer: z.string().nullable().optional(),
      createdAt: z.string(),
      resolvedAt: z.string().nullable().optional(),
    }),
  ])
  .openapi("Interaction");
export type InteractionDto = z.infer<typeof InteractionSchema>;

export const RespondInteractionRequestSchema = z
  .object({
    decision: ApprovalDecisionSchema.optional(),
    answer: z.string().optional(),
    actionToken: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    const hasDecision = data.decision !== undefined;
    const hasAnswer = data.answer !== undefined && data.answer.trim().length > 0;
    if (hasDecision === hasAnswer) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provide exactly one of decision or non-empty answer.",
      });
    }
  })
  .openapi("RespondInteractionRequest");
export type RespondInteractionRequestDto = z.infer<typeof RespondInteractionRequestSchema>;

export const ToolPolicySchema = z
  .object({
    id: z.string(),
    scope: z.enum(["global", "workspace"]),
    workspaceUri: z.string().nullable().optional(),
    toolName: z.literal("run_command"),
    pattern: z.string(),
    decision: z.literal("allow"),
    createdAt: z.string(),
  })
  .openapi("ToolPolicy");
export type ToolPolicyDto = z.infer<typeof ToolPolicySchema>;

export const TaskStepStatusSchema = z
  .enum(["pending", "in_progress", "completed", "failed"])
  .openapi("TaskStepStatus");
export type TaskStepStatus = z.infer<typeof TaskStepStatusSchema>;

export const TaskStepSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    status: TaskStepStatusSchema,
  })
  .openapi("TaskStep");
export type TaskStepDto = z.infer<typeof TaskStepSchema>;

export const ThreadStatusSchema = z
  .object({
    title: z.string().nullable().optional(),
    steps: z.array(TaskStepSchema).min(1),
  })
  .openapi("ThreadStatus");
export type ThreadStatusDto = z.infer<typeof ThreadStatusSchema>;

export const ThreadSummarySchema = z
  .object({
    id: z.string(),
    title: z.string(),
    workspaceUri: z.string(),
    workspaceLabel: z.string(),
    modelId: z.string(),
    thinkingLevel: ThinkingLevelSchema,
    activeRunId: z.string().nullable().optional(),
    activeRunStatus: RunStatusSchema.nullable().optional(),
    taskStatus: ThreadStatusSchema.optional(),
    lastPromptTokens: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("ThreadSummary");
export type ThreadSummaryDto = z.infer<typeof ThreadSummarySchema>;

const RunInfoFields = {
  id: z.string(),
  threadId: z.string(),
  status: RunStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
};

export const RunInfoSchema = z.object(RunInfoFields).openapi("RunInfo");
export type RunInfoDto = z.infer<typeof RunInfoSchema>;

export const ThreadSnapshotResponseSchema = z
  .object({
    thread: ThreadSummarySchema,
    activeRun: z.object(RunInfoFields).nullable(),
    blocks: z.array(TimelineBlockSchema),
    pendingInteractions: z.array(InteractionSchema),
    snapshotSeq: z.number().int(),
  })
  .openapi("ThreadSnapshotResponse");
export type ThreadSnapshotResponseDto = z.infer<typeof ThreadSnapshotResponseSchema>;

export const CreateThreadRequestSchema = z
  .object({
    workspaceUri: z.string().nullable().optional(),
    workspaceLabel: z.string().nullable().optional(),
    modelId: z.string().optional(),
    thinkingLevel: ThinkingLevelSchema.optional(),
    title: z.string().optional(),
  })
  .openapi("CreateThreadRequest");
export type CreateThreadRequestDto = z.infer<typeof CreateThreadRequestSchema>;

export const UpdateThreadRequestSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    modelId: z.string().optional(),
    thinkingLevel: ThinkingLevelSchema.optional(),
  })
  .openapi("UpdateThreadRequest");
export type UpdateThreadRequestDto = z.infer<typeof UpdateThreadRequestSchema>;

export const SendPromptRequestSchema = z
  .object({
    text: z.string().default(""),
    attachments: z.array(AttachmentInputSchema).max(MAX_ATTACHMENT_COUNT).default([]),
    modelId: z.string().optional(),
    thinkingLevel: ThinkingLevelSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.text.trim().length === 0 && data.attachments.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Prompt must include text or at least one attachment.",
      });
    }
  })
  .openapi("SendPromptRequest");
export type SendPromptRequestDto = z.infer<typeof SendPromptRequestSchema>;

export const SteerRunRequestSchema = z
  .object({
    text: z.string().min(1),
    attachments: z.array(AttachmentInputSchema).max(MAX_ATTACHMENT_COUNT).default([]),
  })
  .openapi("SteerRunRequest");
export type SteerRunRequestDto = z.infer<typeof SteerRunRequestSchema>;

export const StartRunResponseSchema = z
  .object({
    run: RunInfoSchema,
    userBlock: TimelineBlockSchema,
  })
  .openapi("StartRunResponse");
export type StartRunResponseDto = z.infer<typeof StartRunResponseSchema>;

export const BootstrapResponseSchema = z
  .object({
    user: AuthUserSchema,
    models: z.array(ModelOptionSchema),
    limits: ClientLimitsSchema,
    threads: z.array(ThreadSummarySchema),
    workspaces: z.array(WorkspaceRefSchema),
    vapidPublicKey: z.string().nullable().optional(),
  })
  .openapi("BootstrapResponse");
export type BootstrapResponseDto = z.infer<typeof BootstrapResponseSchema>;

export const PushPlatformSchema = z
  .enum(["android_fcm", "web_push"])
  .openapi("PushPlatform");
export type PushPlatform = z.infer<typeof PushPlatformSchema>;

export const PushSubscriptionKeysSchema = z
  .object({
    p256dh: z.string(),
    auth: z.string(),
  })
  .openapi("PushSubscriptionKeys");

export const WebPushSubscriptionSchema = z
  .object({
    endpoint: z.string().url(),
    keys: PushSubscriptionKeysSchema,
  })
  .openapi("WebPushSubscription");

export const PushRegisterRequestSchema = z
  .object({
    platform: PushPlatformSchema,
    fcmToken: z.string().min(1).optional(),
    webSubscription: WebPushSubscriptionSchema.optional(),
    deviceLabel: z.string().max(120).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.platform === "android_fcm" && !data.fcmToken?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fcmToken"],
        message: "fcmToken is required for android_fcm.",
      });
    }
    if (data.platform === "web_push" && !data.webSubscription) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["webSubscription"],
        message: "webSubscription is required for web_push.",
      });
    }
  })
  .openapi("PushRegisterRequest");
export type PushRegisterRequestDto = z.infer<typeof PushRegisterRequestSchema>;

export const ViewerKindSchema = z
  .enum(["text", "markdown", "image", "pdf", "video", "audio", "binary"])
  .openapi("ViewerKind");
export type ViewerKind = z.infer<typeof ViewerKindSchema>;

export const TerminalClientFrameSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("resize"),
      cols: z.number().int().min(TERMINAL_MIN_COLS).max(TERMINAL_MAX_COLS),
      rows: z.number().int().min(TERMINAL_MIN_ROWS).max(TERMINAL_MAX_ROWS),
    }),
  ])
  .openapi("TerminalClientFrame");
export type TerminalClientFrameDto = z.infer<typeof TerminalClientFrameSchema>;

export const TerminalServerFrameSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("exit"),
      code: z.number().int(),
    }),
    z.object({
      type: z.literal("error"),
      message: z.string(),
    }),
  ])
  .openapi("TerminalServerFrame");
export type TerminalServerFrameDto = z.infer<typeof TerminalServerFrameSchema>;

export const TranscribeTokenResponseSchema = z
  .object({
    token: z.string(),
    expiresInSecs: z.number().int(),
  })
  .openapi("TranscribeTokenResponse");
export type TranscribeTokenResponseDto = z.infer<typeof TranscribeTokenResponseSchema>;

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
    viewerKind: ViewerKindSchema,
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

export const WebSearchTopicSchema = z
  .enum(["general", "news", "finance"])
  .openapi("WebSearchTopic");
export type WebSearchTopic = z.infer<typeof WebSearchTopicSchema>;

export const WebSearchArgsSchema = z
  .object({
    query: z.string().min(1),
    topic: WebSearchTopicSchema.optional(),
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
    categories: z.array(z.string()).optional(),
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

export const ComposioMetaToolsResponseSchema = z
  .object({
    sessionId: z.string(),
    tools: z.array(z.record(z.string(), z.unknown())),
  })
  .openapi("ComposioMetaToolsResponse");
export type ComposioMetaToolsResponseDto = z.infer<typeof ComposioMetaToolsResponseSchema>;

export const ComposioMetaExecuteRequestSchema = z
  .object({
    sessionId: z.string().min(1),
    toolName: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).default({}),
  })
  .openapi("ComposioMetaExecuteRequest");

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

export const GatewayChatCompletionsRequestSchema = z
  .object({
    model: z.string().min(1),
    messages: z.array(z.record(z.string(), z.unknown())).min(1),
    stream: z.boolean().optional(),
    max_tokens: z.number().int().positive().max(65_536).optional(),
    n: z.literal(1).optional(),
  })
  .passthrough()
  .openapi("GatewayChatCompletionsRequest");
export type GatewayChatCompletionsRequestDto = z.infer<typeof GatewayChatCompletionsRequestSchema>;

export const UserEventSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("thread_created"),
      seq: z.number().int(),
      thread: ThreadSummarySchema,
    }),
    z.object({
      type: z.literal("thread_updated"),
      seq: z.number().int(),
      thread: ThreadSummarySchema,
    }),
    z.object({
      type: z.literal("thread_deleted"),
      seq: z.number().int(),
      threadId: z.string(),
    }),
    z.object({
      type: z.literal("run_started"),
      seq: z.number().int(),
      threadId: z.string(),
      run: RunInfoSchema,
    }),
    z.object({
      type: z.literal("run_finished"),
      seq: z.number().int(),
      threadId: z.string(),
      run: RunInfoSchema,
    }),
    z.object({
      type: z.literal("block_started"),
      seq: z.number().int(),
      threadId: z.string(),
      block: TimelineBlockSchema,
    }),
    z.object({
      type: z.literal("block_delta"),
      seq: z.number().int(),
      threadId: z.string(),
      runId: z.string(),
      blockId: z.string(),
      delta: z.string(),
    }),
    z.object({
      type: z.literal("block_finished"),
      seq: z.number().int(),
      threadId: z.string(),
      block: TimelineBlockSchema,
    }),
    z.object({
      type: z.literal("worked_item_started"),
      seq: z.number().int(),
      threadId: z.string(),
      runId: z.string(),
      blockId: z.string(),
      item: WorkedItemSchema,
    }),
    z.object({
      type: z.literal("worked_item_delta"),
      seq: z.number().int(),
      threadId: z.string(),
      runId: z.string(),
      blockId: z.string(),
      itemId: z.string(),
      delta: z.string(),
    }),
    z.object({
      type: z.literal("worked_item_finished"),
      seq: z.number().int(),
      threadId: z.string(),
      runId: z.string(),
      blockId: z.string(),
      item: WorkedItemSchema,
    }),
    z.object({
      type: z.literal("interaction_required"),
      seq: z.number().int(),
      threadId: z.string(),
      interaction: InteractionSchema,
    }),
    z.object({
      type: z.literal("interaction_resolved"),
      seq: z.number().int(),
      threadId: z.string(),
      interaction: InteractionSchema,
    }),
    z.object({
      type: z.literal("usage_updated"),
      seq: z.number().int(),
      threadId: z.string(),
      promptTokens: z.number().int(),
      contextWindow: z.number().int(),
    }),
    z.object({
      type: z.literal("compaction_started"),
      seq: z.number().int(),
      threadId: z.string(),
      block: TimelineBlockSchema,
    }),
    z.object({
      type: z.literal("compaction_finished"),
      seq: z.number().int(),
      threadId: z.string(),
      block: TimelineBlockSchema,
    }),
    z.object({
      type: z.literal("status_updated"),
      seq: z.number().int(),
      threadId: z.string(),
      status: ThreadStatusSchema.nullable(),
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
      paths: z.array(z.string()),
    }),
    z.object({
      type: z.literal("workspace_deleted"),
      seq: z.number().int(),
      workspaceUri: z.string(),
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
