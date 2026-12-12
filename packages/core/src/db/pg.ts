import type { FileDiffDocumentDto, SessionEntry } from "@orch/protocol";
import {
  bigint,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const pgProjects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    repoUrl: text("repo_url"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("projects_user_workspace_idx").on(t.userId, t.workspaceUri)],
);

export const pgWorkspaces = pgTable(
  "workspaces",
  {
    userId: text("user_id").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    sandboxId: text("sandbox_id"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceUri] })],
);

export const pgSessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    title: text("title").notNull(),
    model: text("model").notNull(),
    thinkingLevel: text("thinking_level").notNull().default("medium"),
    totalInputTokens: bigint("total_input_tokens", { mode: "number" }).notNull().default(0),
    totalOutputTokens: bigint("total_output_tokens", { mode: "number" }).notNull().default(0),
    latestContextTokens: bigint("latest_context_tokens", { mode: "number" }).notNull().default(0),
    totalCostUsd: doublePrecision("total_cost_usd").notNull().default(0),
    lastMessagePreview: text("last_message_preview"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("sessions_user_updated_idx").on(t.userId, t.updatedAt),
    index("sessions_user_workspace_idx").on(t.userId, t.workspaceUri),
  ],
);

export const pgSessionEntries = pgTable(
  "session_entries",
  {
    seq: serial("seq").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => pgSessions.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull(),
    parentId: text("parent_id"),
    entryType: text("entry_type").notNull(),
    entryJson: jsonb("entry_json").$type<SessionEntry>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("session_entries_session_entry_idx").on(t.sessionId, t.entryId),
    index("session_entries_session_seq_idx").on(t.sessionId, t.seq),
  ],
);

export const pgSessionDiffs = pgTable(
  "session_diffs",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => pgSessions.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    diffJson: jsonb("diff_json").$type<FileDiffDocumentDto>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.toolCallId] })],
);

export const pgBudgetUsage = pgTable(
  "budget_usage",
  {
    userId: text("user_id").notNull(),
    monthStart: text("month_start").notNull(),
    spentUsd: doublePrecision("spent_usd").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.monthStart] })],
);

export const pgVerifiedUsers = pgTable(
  "verified_users",
  {
    phoneHash: text("phone_hash").primaryKey(),
    firebaseUid: text("firebase_uid").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("verified_users_uid_idx").on(t.firebaseUid)],
);

export const pgAuthHandoffs = pgTable(
  "auth_handoffs",
  {
    code: text("code").primaryKey(),
    codeChallenge: text("code_challenge").notNull(),
    refreshToken: text("refresh_token").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("auth_handoffs_expires_idx").on(t.expiresAt)],
);
