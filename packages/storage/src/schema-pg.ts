import {
  bigserial,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";

export const pgWorkspaceSandboxes = pgTable(
  "workspace_sandboxes",
  {
    userId: text("user_id").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    label: text("label").notNull(),
    repoUrl: text("repo_url"),
    sandboxId: text("sandbox_id"),
    lastUsedAt: text("last_used_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceUri] })],
);

export const pgThreads = pgTable(
  "threads",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    workspaceLabel: text("workspace_label").notNull(),
    modelId: text("model_id").notNull(),
    thinkingLevel: text("thinking_level").notNull(),
    lastPromptTokens: integer("last_prompt_tokens").notNull().default(0),
    summary: text("summary"),
    summaryUpToSeq: integer("summary_up_to_seq").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_threads_user_updated").on(t.userId, t.updatedAt)],
);

export const pgRuns = pgTable(
  "runs",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    userId: text("user_id").notNull(),
    status: text("status").notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    errorMessage: text("error_message"),
  },
  (t) => [index("idx_runs_thread_status").on(t.threadId, t.status)],
);

export const pgTimelineBlocks = pgTable(
  "timeline_blocks",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    runId: text("run_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payloadJson: text("payload_json").notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    durationMs: integer("duration_ms"),
  },
  (t) => [index("idx_blocks_thread_seq").on(t.threadId, t.seq)],
);

export const pgLlmMessages = pgTable(
  "llm_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    seq: integer("seq").notNull(),
    role: text("role").notNull(),
    messageJson: text("message_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_llm_thread_seq").on(t.threadId, t.seq)],
);

export const pgInteractions = pgTable(
  "interactions",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    threadId: text("thread_id").notNull(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    payloadJson: text("payload_json").notNull(),
    status: text("status").notNull(),
    resolutionJson: text("resolution_json"),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (t) => [index("idx_interactions_thread_status").on(t.threadId, t.status)],
);

export const pgToolPolicies = pgTable(
  "tool_policies",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    scope: text("scope").notNull(),
    workspaceUri: text("workspace_uri"),
    toolName: text("tool_name").notNull(),
    pattern: text("pattern").notNull(),
    decision: text("decision").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_policies_user").on(t.userId)],
);

export const pgStreamEvents = pgTable(
  "stream_events",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    threadId: text("thread_id"),
    runId: text("run_id"),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_stream_user_seq").on(t.userId, t.seq)],
);

export const pgVerifiedUsers = pgTable("verified_users", {
  phoneHash: text("phone_hash").primaryKey(),
  firebaseUid: text("firebase_uid").notNull().unique(),
  createdAt: text("created_at").notNull(),
});

export const pgAuthHandoffs = pgTable("auth_handoffs", {
  code: text("code").primaryKey(),
  codeChallenge: text("code_challenge").notNull(),
  firebaseUid: text("firebase_uid").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
});

export const pgBudgetUsage = pgTable(
  "budget_usage",
  {
    userId: text("user_id").notNull(),
    monthStart: text("month_start").notNull(),
    spentUsd: doublePrecision("spent_usd").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.monthStart] })],
);

export const pgPushEndpoints = pgTable(
  "push_endpoints",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    platform: text("platform").notNull(),
    fcmToken: text("fcm_token"),
    webSubscriptionJson: text("web_subscription_json"),
    deviceLabel: text("device_label"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_push_user").on(t.userId)],
);
