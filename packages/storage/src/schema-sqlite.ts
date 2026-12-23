import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const sqWorkspaceSandboxes = sqliteTable(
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

export const sqThreads = sqliteTable(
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
    taskStatusJson: text("task_status_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_threads_user_updated").on(t.userId, t.updatedAt)],
);

export const sqRuns = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => sqThreads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    status: text("status").notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    errorMessage: text("error_message"),
  },
  (t) => [index("idx_runs_thread_status").on(t.threadId, t.status)],
);

export const sqTimelineBlocks = sqliteTable(
  "timeline_blocks",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => sqThreads.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => sqRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payloadJson: text("payload_json").notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    durationMs: integer("duration_ms"),
  },
  (t) => [uniqueIndex("uq_blocks_thread_seq").on(t.threadId, t.seq)],
);

export const sqLlmMessages = sqliteTable(
  "llm_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => sqThreads.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role").notNull(),
    messageJson: text("message_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("uq_llm_thread_seq").on(t.threadId, t.seq)],
);

export const sqInteractions = sqliteTable(
  "interactions",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => sqRuns.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => sqThreads.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    payloadJson: text("payload_json").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (t) => [index("idx_interactions_thread_status").on(t.threadId, t.status)],
);

export const sqToolPolicies = sqliteTable(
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
