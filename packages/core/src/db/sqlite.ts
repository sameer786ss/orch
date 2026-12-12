import type { FileDiffDocumentDto, SessionEntry } from "@orch/protocol";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const sqliteProjects = sqliteTable(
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

export const sqliteWorkspaces = sqliteTable(
  "workspaces",
  {
    userId: text("user_id").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    sandboxId: text("sandbox_id"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceUri] })],
);

export const sqliteSessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    workspaceUri: text("workspace_uri").notNull(),
    title: text("title").notNull(),
    model: text("model").notNull(),
    thinkingLevel: text("thinking_level").notNull().default("medium"),
    totalInputTokens: integer("total_input_tokens").notNull().default(0),
    totalOutputTokens: integer("total_output_tokens").notNull().default(0),
    latestContextTokens: integer("latest_context_tokens").notNull().default(0),
    totalCostUsd: real("total_cost_usd").notNull().default(0),
    lastMessagePreview: text("last_message_preview"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("sessions_user_updated_idx").on(t.userId, t.updatedAt),
    index("sessions_user_workspace_idx").on(t.userId, t.workspaceUri),
  ],
);

export const sqliteSessionEntries = sqliteTable(
  "session_entries",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sqliteSessions.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull(),
    parentId: text("parent_id"),
    entryType: text("entry_type").notNull(),
    entryJson: text("entry_json", { mode: "json" }).$type<SessionEntry>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("session_entries_session_entry_idx").on(t.sessionId, t.entryId),
    index("session_entries_session_seq_idx").on(t.sessionId, t.seq),
  ],
);

export const sqliteSessionDiffs = sqliteTable(
  "session_diffs",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => sqliteSessions.id, { onDelete: "cascade" }),
    toolCallId: text("tool_call_id").notNull(),
    diffJson: text("diff_json", { mode: "json" }).$type<FileDiffDocumentDto>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.toolCallId] })],
);
