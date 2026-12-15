import type {
  ApprovalDecision,
  BudgetStatusDto,
  InteractionDto,
  PushPlatform,
  RunInfoDto,
  RunStatus,
  ThinkingLevel,
  ThreadSummaryDto,
  TimelineBlockDto,
  ToolPolicyDto,
  WorkspaceRefDto,
} from "@orch/protocol";

export interface StoredWorkspaceRecord extends WorkspaceRefDto {
  userId: string;
  sandboxId: string | null;
}

export interface StoredThreadRecord extends ThreadSummaryDto {
  userId: string;
  summary: string | null;
  summaryUpToSeq: number;
}

export interface StoredLlmMessage {
  id: string;
  threadId: string;
  seq: number;
  role: string;
  messageJson: unknown;
  createdAt: string;
}

export interface StoredStreamEvent {
  seq: number;
  userId: string;
  threadId: string | null;
  runId: string | null;
  type: string;
  payload: unknown;
  createdAt: string;
}

export interface StoredPushEndpoint {
  id: string;
  userId: string;
  platform: PushPlatform;
  fcmToken: string | null;
  webSubscriptionJson: unknown | null;
  deviceLabel: string | null;
  updatedAt: string;
}

export interface OrchStorage {
  init(): Promise<void>;
  close(): Promise<void>;

  // Workspaces
  listWorkspaces(userId: string): Promise<StoredWorkspaceRecord[]>;
  getWorkspace(userId: string, workspaceUri: string): Promise<StoredWorkspaceRecord | null>;
  upsertWorkspace(input: {
    userId: string;
    workspaceUri: string;
    label: string;
    repoUrl?: string | null;
    sandboxId?: string | null;
  }): Promise<StoredWorkspaceRecord>;
  setWorkspaceSandboxId(userId: string, workspaceUri: string, sandboxId: string): Promise<void>;

  // Threads
  listThreads(userId: string): Promise<StoredThreadRecord[]>;
  getThread(userId: string, threadId: string): Promise<StoredThreadRecord | null>;
  createThread(input: {
    id: string;
    userId: string;
    title: string;
    workspaceUri: string;
    workspaceLabel: string;
    modelId: string;
    thinkingLevel: ThinkingLevel;
  }): Promise<StoredThreadRecord>;
  updateThread(
    userId: string,
    threadId: string,
    patch: {
      title?: string;
      modelId?: string;
      thinkingLevel?: ThinkingLevel;
      workspaceUri?: string;
      workspaceLabel?: string;
      lastPromptTokens?: number;
      summary?: string | null;
      summaryUpToSeq?: number;
      updatedAt?: string;
    },
  ): Promise<StoredThreadRecord | null>;
  deleteThread(userId: string, threadId: string): Promise<boolean>;

  // Runs
  createRun(input: { id: string; threadId: string; userId: string }): Promise<RunInfoDto>;
  getRun(userId: string, runId: string): Promise<RunInfoDto | null>;
  getActiveRunForThread(userId: string, threadId: string): Promise<RunInfoDto | null>;
  updateRunStatus(
    runId: string,
    status: RunStatus,
    patch?: { finishedAt?: string | null; errorMessage?: string | null },
  ): Promise<RunInfoDto | null>;

  // Timeline blocks (UI presentation)
  listBlocks(threadId: string): Promise<TimelineBlockDto[]>;
  nextBlockSeq(threadId: string): Promise<number>;
  upsertBlock(block: TimelineBlockDto): Promise<void>;

  // OpenAI Chat Completions transcript
  listLlmMessages(threadId: string, afterSeq?: number): Promise<StoredLlmMessage[]>;
  nextLlmSeq(threadId: string): Promise<number>;
  appendLlmMessage(msg: StoredLlmMessage): Promise<void>;

  // Interactions (run_command approvals & ask_user)
  createInteraction(input: {
    userId: string;
    interaction: InteractionDto;
  }): Promise<InteractionDto>;
  getInteraction(interactionId: string): Promise<(InteractionDto & { userId: string }) | null>;
  listPendingInteractions(userId: string, threadId: string): Promise<InteractionDto[]>;
  resolveInteraction(
    interactionId: string,
    resolution: { decision?: ApprovalDecision; answer?: string },
  ): Promise<(InteractionDto & { userId: string }) | null>;

  // Tool approval policies (run_command only)
  listToolPolicies(userId: string): Promise<ToolPolicyDto[]>;
  createToolPolicy(input: {
    id: string;
    userId: string;
    scope: "global" | "workspace";
    workspaceUri: string | null;
    pattern: string;
  }): Promise<ToolPolicyDto>;
  deleteToolPolicy(userId: string, id: string): Promise<boolean>;
  hasMatchingCommandPolicy(
    userId: string,
    workspaceUri: string,
    command: string,
  ): Promise<boolean>;

  // Durable event log for SSE replay
  appendStreamEvent(input: {
    userId: string;
    threadId?: string | null;
    runId?: string | null;
    type: string;
    payload: unknown;
  }): Promise<number>;
  replayStreamEventsSince(userId: string, afterSeq: number, limit?: number): Promise<StoredStreamEvent[]>;
  getLatestEventSeq(userId: string): Promise<number>;
}

export interface CloudGatewayStorage {
  // Phone-to-Firebase uniqueness
  getVerifiedUserByPhoneHash(phoneHash: string): Promise<{ phoneHash: string; firebaseUid: string } | null>;
  insertVerifiedUser(phoneHash: string, firebaseUid: string): Promise<void>;

  // PKCE auth handoffs
  cleanupExpiredHandoffs(nowIso: string): Promise<void>;
  createAuthHandoff(input: {
    code: string;
    codeChallenge: string;
    firebaseUid: string;
    expiresAt: string;
    createdAt: string;
  }): Promise<void>;
  consumeAuthHandoff(code: string): Promise<{
    code: string;
    codeChallenge: string;
    firebaseUid: string;
    expiresAt: string;
  } | null>;

  // Monthly budget metering
  getBudgetStatus(userId: string, monthStart: string, limitUsd: number): Promise<BudgetStatusDto>;
  addBudgetUsage(input: {
    userId: string;
    monthStart: string;
    deltaUsd: number;
    inputTokens: number;
    outputTokens: number;
    limitUsd: number;
  }): Promise<BudgetStatusDto>;

  // Push endpoints (FCM Android + Web Push VAPID)
  upsertPushEndpoint(input: {
    id: string;
    userId: string;
    platform: PushPlatform;
    fcmToken?: string | null;
    webSubscriptionJson?: unknown | null;
    deviceLabel?: string | null;
  }): Promise<void>;
  listPushEndpoints(userId: string): Promise<StoredPushEndpoint[]>;
  deletePushEndpoint(id: string): Promise<void>;
}
