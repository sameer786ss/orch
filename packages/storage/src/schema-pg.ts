import type { InteractionDto, ThreadStatusDto, TimelineBlockDto } from "@orch/protocol";
import {
  bigint,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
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
    taskStatusJson: jsonb("task_status_json").$type<ThreadStatusDto | null>(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_threads_user_updated").on(t.userId, t.updatedAt)],
);

export const pgRuns = pgTable(
  "runs",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => pgThreads.id, { onDelete: "cascade" }),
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
    threadId: text("thread_id")
      .notNull()
      .references(() => pgThreads.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => pgRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payloadJson: jsonb("payload_json").$type<TimelineBlockDto>().notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    durationMs: integer("duration_ms"),
  },
  (t) => [
    uniqueIndex("uq_blocks_thread_seq").on(t.threadId, t.seq),
  ],
);

export const pgLlmMessages = pgTable(
  "llm_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => pgThreads.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role").notNull(),
    messageJson: jsonb("message_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_llm_thread_seq").on(t.threadId, t.seq),
  ],
);

export const pgInteractions = pgTable(
  "interactions",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => pgRuns.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => pgThreads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    payloadJson: jsonb("payload_json").$type<InteractionDto>().notNull(),
    status: text("status").notNull(),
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
    spentUsd: numeric("spent_usd", { precision: 14, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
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
    webSubscriptionJson: jsonb("web_subscription_json"),
    deviceLabel: text("device_label"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_push_user").on(t.userId)],
);
