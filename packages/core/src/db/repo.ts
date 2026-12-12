import type {
  FileDiffDocumentDto,
  ProjectDto,
  SessionEntry,
  SessionPageResponseDto,
  SessionSummaryDto,
} from "@orch/protocol";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  pgProjects,
  pgSessionDiffs,
  pgSessionEntries,
  pgSessions,
  pgWorkspaces,
} from "./pg.ts";
import {
  sqliteProjects,
  sqliteSessionDiffs,
  sqliteSessionEntries,
  sqliteSessions,
  sqliteWorkspaces,
} from "./sqlite.ts";

export interface StoredSessionRecord {
  id: string;
  userId: string;
  workspaceUri: string;
  title: string;
  model: string;
  thinkingLevel: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  lastMessagePreview: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionHistorySlice {
  entries: SessionEntry[];
  hasMore: boolean;
  nextBefore: number | null;
}

export interface OrchRepository {
  listProjects(userId: string): Promise<ProjectDto[]>;
  getProject(userId: string, projectId: string): Promise<ProjectDto | null>;
  getProjectByWorkspaceUri(
    userId: string,
    workspaceUri: string,
  ): Promise<ProjectDto | null>;
  upsertProject(
    userId: string,
    project: Omit<ProjectDto, "createdAt" | "updatedAt">,
  ): Promise<ProjectDto>;
  deleteProject(userId: string, projectId: string): Promise<boolean>;

  getWorkspaceSandboxId(
    userId: string,
    workspaceUri: string,
  ): Promise<string | null>;
  setWorkspaceSandboxId(
    userId: string,
    workspaceUri: string,
    sandboxId: string | null,
  ): Promise<void>;

  listSessions(
    userId: string,
    opts?: { workspaceUri?: string; limit?: number; cursor?: string },
  ): Promise<SessionPageResponseDto>;
  getSession(userId: string, sessionId: string): Promise<StoredSessionRecord | null>;
  upsertSession(record: StoredSessionRecord): Promise<void>;
  updateSessionMeta(
    userId: string,
    sessionId: string,
    patch: Partial<
      Pick<
        StoredSessionRecord,
        | "title"
        | "model"
        | "thinkingLevel"
        | "totalInputTokens"
        | "totalOutputTokens"
        | "totalCostUsd"
        | "lastMessagePreview"
        | "updatedAt"
      >
    >,
  ): Promise<StoredSessionRecord | null>;
  incrementSessionUsage(
    userId: string,
    sessionId: string,
    deltas: {
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      lastMessagePreview?: string | null;
    },
  ): Promise<StoredSessionRecord | null>;
  deleteSession(userId: string, sessionId: string): Promise<boolean>;

  appendSessionEntry(sessionId: string, entry: SessionEntry): Promise<void>;
  loadSessionEntries(sessionId: string): Promise<SessionEntry[]>;
  getSessionHistorySlice(
    sessionId: string,
    limit: number,
    beforeSeq?: number,
  ): Promise<SessionHistorySlice>;

  upsertSessionDiff(
    sessionId: string,
    toolCallId: string,
    diff: FileDiffDocumentDto,
  ): Promise<void>;
  getSessionDiff(
    sessionId: string,
    toolCallId: string,
  ): Promise<FileDiffDocumentDto | null>;
}

export function toSessionSummary(
  row: StoredSessionRecord,
  isRunning: boolean,
): SessionSummaryDto {
  return {
    id: row.id,
    workspaceUri: row.workspaceUri,
    title: row.title,
    model: row.model,
    thinkingLevel: row.thinkingLevel as SessionSummaryDto["thinkingLevel"],
    totalInputTokens: row.totalInputTokens,
    totalOutputTokens: row.totalOutputTokens,
    totalCostUsd: row.totalCostUsd,
    isRunning,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastMessagePreview: row.lastMessagePreview,
  };
}

function toProjectDto(r: {
  id: string;
  name: string;
  workspaceUri: string;
  repoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}): ProjectDto {
  return {
    id: r.id,
    name: r.name,
    workspaceUri: r.workspaceUri,
    repoUrl: r.repoUrl,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

type RepoTables =
  | {
      projects: typeof pgProjects;
      workspaces: typeof pgWorkspaces;
      sessions: typeof pgSessions;
      sessionEntries: typeof pgSessionEntries;
      sessionDiffs: typeof pgSessionDiffs;
    }
  | {
      projects: typeof sqliteProjects;
      workspaces: typeof sqliteWorkspaces;
      sessions: typeof sqliteSessions;
      sessionEntries: typeof sqliteSessionEntries;
      sessionDiffs: typeof sqliteSessionDiffs;
    };

function createDrizzleRepository(
  // Both PostgresJsDatabase and BetterSQLite3Database expose Drizzle's awaitable QueryPromise APIs.
  rawDb: PostgresJsDatabase<Record<string, never>> | BetterSQLite3Database<Record<string, never>>,
  rawTables: RepoTables,
  isSessionRunning: (sessionId: string) => boolean,
): OrchRepository {
  const db = rawDb as PostgresJsDatabase<Record<string, never>>;
  const tables = rawTables as {
    projects: typeof pgProjects;
    workspaces: typeof pgWorkspaces;
    sessions: typeof pgSessions;
    sessionEntries: typeof pgSessionEntries;
    sessionDiffs: typeof pgSessionDiffs;
  };

  return {
    async listProjects(userId) {
      const rows = await db
        .select()
        .from(tables.projects)
        .where(eq(tables.projects.userId, userId))
        .orderBy(desc(tables.projects.updatedAt));
      return rows.map(toProjectDto);
    },

    async getProject(userId, projectId) {
      const rows = await db
        .select()
        .from(tables.projects)
        .where(and(eq(tables.projects.userId, userId), eq(tables.projects.id, projectId)))
        .limit(1);
      return rows[0] ? toProjectDto(rows[0]) : null;
    },

    async getProjectByWorkspaceUri(userId, workspaceUri) {
      const rows = await db
        .select()
        .from(tables.projects)
        .where(
          and(
            eq(tables.projects.userId, userId),
            eq(tables.projects.workspaceUri, workspaceUri),
          ),
        )
        .limit(1);
      return rows[0] ? toProjectDto(rows[0]) : null;
    },

    async upsertProject(userId, project) {
      const now = new Date().toISOString();
      const existing = await this.getProjectByWorkspaceUri(userId, project.workspaceUri);
      if (existing) {
        const nextRepoUrl = project.repoUrl ?? existing.repoUrl ?? null;
        await db
          .update(tables.projects)
          .set({
            name: project.name,
            repoUrl: nextRepoUrl,
            updatedAt: now,
          })
          .where(and(eq(tables.projects.userId, userId), eq(tables.projects.id, existing.id)));
        return {
          ...existing,
          name: project.name,
          repoUrl: nextRepoUrl,
          updatedAt: now,
        };
      }

      const row = {
        id: project.id,
        userId,
        name: project.name,
        workspaceUri: project.workspaceUri,
        repoUrl: project.repoUrl ?? null,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(tables.projects).values(row);
      return toProjectDto(row);
    },

    async deleteProject(userId, projectId) {
      const deleted = await db
        .delete(tables.projects)
        .where(and(eq(tables.projects.userId, userId), eq(tables.projects.id, projectId)))
        .returning({
          id: tables.projects.id,
          workspaceUri: tables.projects.workspaceUri,
        });
      if (deleted[0]) {
        await db
          .delete(tables.workspaces)
          .where(
            and(
              eq(tables.workspaces.userId, userId),
              eq(tables.workspaces.workspaceUri, deleted[0].workspaceUri),
            ),
          );
        return true;
      }
      return false;
    },

    async getWorkspaceSandboxId(userId, workspaceUri) {
      const rows = await db
        .select({ sandboxId: tables.workspaces.sandboxId })
        .from(tables.workspaces)
        .where(
          and(
            eq(tables.workspaces.userId, userId),
            eq(tables.workspaces.workspaceUri, workspaceUri),
          ),
        )
        .limit(1);
      return rows[0]?.sandboxId ?? null;
    },

    async setWorkspaceSandboxId(userId, workspaceUri, sandboxId) {
      const now = new Date().toISOString();
      await db
        .insert(tables.workspaces)
        .values({ userId, workspaceUri, sandboxId, updatedAt: now })
        .onConflictDoUpdate({
          target: [tables.workspaces.userId, tables.workspaces.workspaceUri],
          set: { sandboxId, updatedAt: now },
        });
    },

    async listSessions(userId, opts) {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
      const conditions = [eq(tables.sessions.userId, userId)];
      if (opts?.workspaceUri) {
        conditions.push(eq(tables.sessions.workspaceUri, opts.workspaceUri));
      }
      if (opts?.cursor) {
        conditions.push(lt(tables.sessions.updatedAt, opts.cursor));
      }
      const rows = await db
        .select()
        .from(tables.sessions)
        .where(and(...conditions))
        .orderBy(desc(tables.sessions.updatedAt))
        .limit(limit + 1);
      const hasMore = rows.length > limit;
      const sliced = rows.slice(0, limit);
      const nextCursor = hasMore ? sliced[sliced.length - 1]?.updatedAt ?? null : null;
      return {
        sessions: sliced.map((r) => toSessionSummary(r, isSessionRunning(r.id))),
        nextCursor,
      };
    },

    async getSession(userId, sessionId) {
      const rows = await db
        .select()
        .from(tables.sessions)
        .where(and(eq(tables.sessions.userId, userId), eq(tables.sessions.id, sessionId)))
        .limit(1);
      return rows[0] ?? null;
    },

    async upsertSession(record) {
      await db
        .insert(tables.sessions)
        .values(record)
        .onConflictDoUpdate({
          target: tables.sessions.id,
          set: {
            title: record.title,
            model: record.model,
            thinkingLevel: record.thinkingLevel,
            totalInputTokens: record.totalInputTokens,
            totalOutputTokens: record.totalOutputTokens,
            totalCostUsd: record.totalCostUsd,
            lastMessagePreview: record.lastMessagePreview,
            updatedAt: record.updatedAt,
          },
        });
    },

    async updateSessionMeta(userId, sessionId, patch) {
      const updated = await db
        .update(tables.sessions)
        .set(patch)
        .where(and(eq(tables.sessions.userId, userId), eq(tables.sessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async incrementSessionUsage(userId, sessionId, deltas) {
      const now = new Date().toISOString();
      const updated = await db
        .update(tables.sessions)
        .set({
          totalInputTokens: sql`${tables.sessions.totalInputTokens} + ${deltas.inputTokens}`,
          totalOutputTokens: sql`${tables.sessions.totalOutputTokens} + ${deltas.outputTokens}`,
          totalCostUsd: sql`${tables.sessions.totalCostUsd} + ${deltas.costUsd}`,
          ...(deltas.lastMessagePreview !== undefined && deltas.lastMessagePreview !== null
            ? { lastMessagePreview: deltas.lastMessagePreview }
            : {}),
          updatedAt: now,
        })
        .where(and(eq(tables.sessions.userId, userId), eq(tables.sessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async deleteSession(userId, sessionId) {
      const deleted = await db
        .delete(tables.sessions)
        .where(and(eq(tables.sessions.userId, userId), eq(tables.sessions.id, sessionId)))
        .returning({ id: tables.sessions.id });
      return deleted.length > 0;
    },

    async appendSessionEntry(sessionId, entry) {
      await db
        .insert(tables.sessionEntries)
        .values({
          sessionId,
          entryId: entry.id,
          parentId: entry.parentId,
          entryType: entry.type,
          entryJson: entry,
          createdAt: entry.timestamp ?? new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: [tables.sessionEntries.sessionId, tables.sessionEntries.entryId],
          set: { entryJson: entry },
        });
    },

    async loadSessionEntries(sessionId) {
      const rows = await db
        .select({ entryJson: tables.sessionEntries.entryJson })
        .from(tables.sessionEntries)
        .where(eq(tables.sessionEntries.sessionId, sessionId))
        .orderBy(asc(tables.sessionEntries.seq));
      return rows.map((r) => r.entryJson);
    },

    async getSessionHistorySlice(sessionId, limit, beforeSeq) {
      const safeLimit = Math.min(Math.max(limit, 1), 1000);
      const conds = [eq(tables.sessionEntries.sessionId, sessionId)];
      if (beforeSeq !== undefined) {
        conds.push(lt(tables.sessionEntries.seq, beforeSeq));
      }
      const rows = await db
        .select({
          seq: tables.sessionEntries.seq,
          entryJson: tables.sessionEntries.entryJson,
        })
        .from(tables.sessionEntries)
        .where(and(...conds))
        .orderBy(desc(tables.sessionEntries.seq))
        .limit(safeLimit + 1);

      const hasMore = rows.length > safeLimit;
      const sliced = rows.slice(0, safeLimit).reverse();
      return {
        entries: sliced.map((r) => r.entryJson),
        hasMore,
        nextBefore: sliced[0]?.seq ?? null,
      };
    },

    async upsertSessionDiff(sessionId, toolCallId, diff) {
      const now = new Date().toISOString();
      await db
        .insert(tables.sessionDiffs)
        .values({
          sessionId,
          toolCallId,
          diffJson: diff,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [tables.sessionDiffs.sessionId, tables.sessionDiffs.toolCallId],
          set: { diffJson: diff },
        });
    },

    async getSessionDiff(sessionId, toolCallId) {
      const rows = await db
        .select({ diffJson: tables.sessionDiffs.diffJson })
        .from(tables.sessionDiffs)
        .where(
          and(
            eq(tables.sessionDiffs.sessionId, sessionId),
            eq(tables.sessionDiffs.toolCallId, toolCallId),
          ),
        )
        .limit(1);
      return rows[0]?.diffJson ?? null;
    },
  };
}

export function createPgRepository(
  db: PostgresJsDatabase<Record<string, never>>,
  isSessionRunning: (sessionId: string) => boolean,
): OrchRepository {
  return createDrizzleRepository(
    db,
    {
      projects: pgProjects,
      workspaces: pgWorkspaces,
      sessions: pgSessions,
      sessionEntries: pgSessionEntries,
      sessionDiffs: pgSessionDiffs,
    },
    isSessionRunning,
  );
}

export function createSqliteRepository(
  db: BetterSQLite3Database<Record<string, never>>,
  isSessionRunning: (sessionId: string) => boolean,
): OrchRepository {
  return createDrizzleRepository(
    db,
    {
      projects: sqliteProjects,
      workspaces: sqliteWorkspaces,
      sessions: sqliteSessions,
      sessionEntries: sqliteSessionEntries,
      sessionDiffs: sqliteSessionDiffs,
    },
    isSessionRunning,
  );
}
