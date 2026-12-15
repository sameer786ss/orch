import { z } from "@hono/zod-openapi";
import { THINKING_LEVELS } from "./constants.ts";

export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  cost?: {
    total?: number;
  };
}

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

export const HealthStatusSchema = z
  .enum(["ok", "draining"])
  .openapi("HealthStatus");
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const HealthResponseSchema = z
  .object({
    status: HealthStatusSchema,
    version: z.string(),
    node: z.string(),
  })
  .openapi("HealthResponse");
export type HealthResponseDto = z.infer<typeof HealthResponseSchema>;

export const ThinkingLevelSchema = z
  .enum(THINKING_LEVELS)
  .openapi("ThinkingLevel");
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

export const AgentModeSchema = z
  .enum(["build", "plan"])
  .openapi("AgentMode");
export type AgentMode = z.infer<typeof AgentModeSchema>;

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

export interface DesktopAuthTokens {
  idToken: string;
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

export const BootstrapResponseSchema = z
  .object({
    user: AuthUserSchema,
    models: z.array(ModelOptionSchema),
    limits: ClientLimitsSchema,
    budget: BudgetStatusSchema,
    projects: z.array(ProjectSchema),
  })
  .openapi("BootstrapResponse");
export type BootstrapResponseDto = z.infer<typeof BootstrapResponseSchema>;

export const ViewerKindSchema = z
  .enum(["text", "markdown", "image", "pdf", "video", "audio", "binary"])
  .openapi("ViewerKind");
export type ViewerKind = z.infer<typeof ViewerKindSchema>;

export const TerminalClientFrameSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("resize"),
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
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

export const ComposioSearchRequestSchema = z
  .object({
    query: z.string().min(1),
    toolkit: z.string().optional(),
    limit: z.number().int().min(1).max(30).optional(),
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

export const UserEventSchema = z
  .discriminatedUnion("type", [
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
