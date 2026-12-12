import type {
  FileDiffDocumentDto,
  ProjectDto,
  SessionEntry,
  SessionPageResponseDto,
  SessionSummaryDto,
} from "@orch/protocol";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { NodeSqliteDrizzleDb } from "./node-sqlite.ts";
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
  latestContextTokens: number;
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
        | "latestContextTokens"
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
      latestContextTokens: number;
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
    latestContextTokens: row.latestContextTokens,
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

export function createPgRepository(
  db: PostgresJsDatabase<Record<string, never>>,
  isSessionRunning: (sessionId: string) => boolean,
): OrchRepository {
  return {
    async listProjects(userId) {
      const rows = await db
        .select()
        .from(pgProjects)
        .where(eq(pgProjects.userId, userId))
        .orderBy(desc(pgProjects.updatedAt));
      return rows.map(toProjectDto);
    },

    async getProject(userId, projectId) {
      const rows = await db
        .select()
        .from(pgProjects)
        .where(and(eq(pgProjects.userId, userId), eq(pgProjects.id, projectId)))
        .limit(1);
      return rows[0] ? toProjectDto(rows[0]) : null;
    },

    async getProjectByWorkspaceUri(userId, workspaceUri) {
      const rows = await db
        .select()
        .from(pgProjects)
        .where(
          and(
            eq(pgProjects.userId, userId),
            eq(pgProjects.workspaceUri, workspaceUri),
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
          .update(pgProjects)
          .set({
            name: project.name,
            repoUrl: nextRepoUrl,
            updatedAt: now,
          })
          .where(and(eq(pgProjects.userId, userId), eq(pgProjects.id, existing.id)));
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
      await db.insert(pgProjects).values(row);
      return toProjectDto(row);
    },

    async deleteProject(userId, projectId) {
      const deleted = await db
        .delete(pgProjects)
        .where(and(eq(pgProjects.userId, userId), eq(pgProjects.id, projectId)))
        .returning({
          id: pgProjects.id,
          workspaceUri: pgProjects.workspaceUri,
        });
      if (deleted[0]) {
        await db
          .delete(pgWorkspaces)
          .where(
            and(
              eq(pgWorkspaces.userId, userId),
              eq(pgWorkspaces.workspaceUri, deleted[0].workspaceUri),
            ),
          );
        return true;
      }
      return false;
    },

    async getWorkspaceSandboxId(userId, workspaceUri) {
      const rows = await db
        .select({ sandboxId: pgWorkspaces.sandboxId })
        .from(pgWorkspaces)
        .where(
          and(
            eq(pgWorkspaces.userId, userId),
            eq(pgWorkspaces.workspaceUri, workspaceUri),
          ),
        )
        .limit(1);
      return rows[0]?.sandboxId ?? null;
    },

    async setWorkspaceSandboxId(userId, workspaceUri, sandboxId) {
      const now = new Date().toISOString();
      await db
        .insert(pgWorkspaces)
        .values({ userId, workspaceUri, sandboxId, updatedAt: now })
        .onConflictDoUpdate({
          target: [pgWorkspaces.userId, pgWorkspaces.workspaceUri],
          set: { sandboxId, updatedAt: now },
        });
    },

    async listSessions(userId, opts) {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
      const conditions = [eq(pgSessions.userId, userId)];
      if (opts?.workspaceUri) {
        conditions.push(eq(pgSessions.workspaceUri, opts.workspaceUri));
      }
      if (opts?.cursor) {
        conditions.push(lt(pgSessions.updatedAt, opts.cursor));
      }
      const rows = await db
        .select()
        .from(pgSessions)
        .where(and(...conditions))
        .orderBy(desc(pgSessions.updatedAt))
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
        .from(pgSessions)
        .where(and(eq(pgSessions.userId, userId), eq(pgSessions.id, sessionId)))
        .limit(1);
      return rows[0] ?? null;
    },

    async upsertSession(record) {
      await db
        .insert(pgSessions)
        .values(record)
        .onConflictDoUpdate({
          target: pgSessions.id,
          set: {
            title: record.title,
            model: record.model,
            thinkingLevel: record.thinkingLevel,
            totalInputTokens: record.totalInputTokens,
            totalOutputTokens: record.totalOutputTokens,
            latestContextTokens: record.latestContextTokens,
            totalCostUsd: record.totalCostUsd,
            lastMessagePreview: record.lastMessagePreview,
            updatedAt: record.updatedAt,
          },
        });
    },

    async updateSessionMeta(userId, sessionId, patch) {
      const updated = await db
        .update(pgSessions)
        .set(patch)
        .where(and(eq(pgSessions.userId, userId), eq(pgSessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async incrementSessionUsage(userId, sessionId, deltas) {
      const now = new Date().toISOString();
      const updated = await db
        .update(pgSessions)
        .set({
          totalInputTokens: sql`${pgSessions.totalInputTokens} + ${deltas.inputTokens}`,
          totalOutputTokens: sql`${pgSessions.totalOutputTokens} + ${deltas.outputTokens}`,
          latestContextTokens: deltas.latestContextTokens,
          totalCostUsd: sql`${pgSessions.totalCostUsd} + ${deltas.costUsd}`,
          ...(deltas.lastMessagePreview !== undefined && deltas.lastMessagePreview !== null
            ? { lastMessagePreview: deltas.lastMessagePreview }
            : {}),
          updatedAt: now,
        })
        .where(and(eq(pgSessions.userId, userId), eq(pgSessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async deleteSession(userId, sessionId) {
      const deleted = await db
        .delete(pgSessions)
        .where(and(eq(pgSessions.userId, userId), eq(pgSessions.id, sessionId)))
        .returning({ id: pgSessions.id });
      return deleted.length > 0;
    },

    async appendSessionEntry(sessionId, entry) {
      await db
        .insert(pgSessionEntries)
        .values({
          sessionId,
          entryId: entry.id,
          parentId: entry.parentId,
          entryType: entry.type,
          entryJson: entry,
          createdAt: entry.timestamp ?? new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: [pgSessionEntries.sessionId, pgSessionEntries.entryId],
          set: { entryJson: entry },
        });
    },

    async loadSessionEntries(sessionId) {
      const rows = await db
        .select({ entryJson: pgSessionEntries.entryJson })
        .from(pgSessionEntries)
        .where(eq(pgSessionEntries.sessionId, sessionId))
        .orderBy(asc(pgSessionEntries.seq));
      return rows.map((r) => r.entryJson);
    },

    async getSessionHistorySlice(sessionId, limit, beforeSeq) {
      const safeLimit = Math.min(Math.max(limit, 1), 1000);
      const conds = [eq(pgSessionEntries.sessionId, sessionId)];
      if (beforeSeq !== undefined) {
        conds.push(lt(pgSessionEntries.seq, beforeSeq));
      }
      const rows = await db
        .select({
          seq: pgSessionEntries.seq,
          entryJson: pgSessionEntries.entryJson,
        })
        .from(pgSessionEntries)
        .where(and(...conds))
        .orderBy(desc(pgSessionEntries.seq))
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
        .insert(pgSessionDiffs)
        .values({
          sessionId,
          toolCallId,
          diffJson: diff,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [pgSessionDiffs.sessionId, pgSessionDiffs.toolCallId],
          set: { diffJson: diff },
        });
    },

    async getSessionDiff(sessionId, toolCallId) {
      const rows = await db
        .select({ diffJson: pgSessionDiffs.diffJson })
        .from(pgSessionDiffs)
        .where(
          and(
            eq(pgSessionDiffs.sessionId, sessionId),
            eq(pgSessionDiffs.toolCallId, toolCallId),
          ),
        )
        .limit(1);
      return rows[0]?.diffJson ?? null;
    },
  };
}

export function createSqliteRepository(
  db: NodeSqliteDrizzleDb,
  isSessionRunning: (sessionId: string) => boolean,
): OrchRepository {
  return {
    async listProjects(userId) {
      const rows = await db
        .select()
        .from(sqliteProjects)
        .where(eq(sqliteProjects.userId, userId))
        .orderBy(desc(sqliteProjects.updatedAt));
      return rows.map(toProjectDto);
    },

    async getProject(userId, projectId) {
      const rows = await db
        .select()
        .from(sqliteProjects)
        .where(and(eq(sqliteProjects.userId, userId), eq(sqliteProjects.id, projectId)))
        .limit(1);
      return rows[0] ? toProjectDto(rows[0]) : null;
    },

    async getProjectByWorkspaceUri(userId, workspaceUri) {
      const rows = await db
        .select()
        .from(sqliteProjects)
        .where(
          and(
            eq(sqliteProjects.userId, userId),
            eq(sqliteProjects.workspaceUri, workspaceUri),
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
          .update(sqliteProjects)
          .set({
            name: project.name,
            repoUrl: nextRepoUrl,
            updatedAt: now,
          })
          .where(and(eq(sqliteProjects.userId, userId), eq(sqliteProjects.id, existing.id)));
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
      await db.insert(sqliteProjects).values(row);
      return toProjectDto(row);
    },

    async deleteProject(userId, projectId) {
      const deleted = await db
        .delete(sqliteProjects)
        .where(and(eq(sqliteProjects.userId, userId), eq(sqliteProjects.id, projectId)))
        .returning({
          id: sqliteProjects.id,
          workspaceUri: sqliteProjects.workspaceUri,
        });
      if (deleted[0]) {
        await db
          .delete(sqliteWorkspaces)
          .where(
            and(
              eq(sqliteWorkspaces.userId, userId),
              eq(sqliteWorkspaces.workspaceUri, deleted[0].workspaceUri),
            ),
          );
        return true;
      }
      return false;
    },

    async getWorkspaceSandboxId(userId, workspaceUri) {
      const rows = await db
        .select({ sandboxId: sqliteWorkspaces.sandboxId })
        .from(sqliteWorkspaces)
        .where(
          and(
            eq(sqliteWorkspaces.userId, userId),
            eq(sqliteWorkspaces.workspaceUri, workspaceUri),
          ),
        )
        .limit(1);
      return rows[0]?.sandboxId ?? null;
    },

    async setWorkspaceSandboxId(userId, workspaceUri, sandboxId) {
      const now = new Date().toISOString();
      await db
        .insert(sqliteWorkspaces)
        .values({ userId, workspaceUri, sandboxId, updatedAt: now })
        .onConflictDoUpdate({
          target: [sqliteWorkspaces.userId, sqliteWorkspaces.workspaceUri],
          set: { sandboxId, updatedAt: now },
        });
    },

    async listSessions(userId, opts) {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
      const conditions = [eq(sqliteSessions.userId, userId)];
      if (opts?.workspaceUri) {
        conditions.push(eq(sqliteSessions.workspaceUri, opts.workspaceUri));
      }
      if (opts?.cursor) {
        conditions.push(lt(sqliteSessions.updatedAt, opts.cursor));
      }
      const rows = await db
        .select()
        .from(sqliteSessions)
        .where(and(...conditions))
        .orderBy(desc(sqliteSessions.updatedAt))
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
        .from(sqliteSessions)
        .where(and(eq(sqliteSessions.userId, userId), eq(sqliteSessions.id, sessionId)))
        .limit(1);
      return rows[0] ?? null;
    },

    async upsertSession(record) {
      await db
        .insert(sqliteSessions)
        .values(record)
        .onConflictDoUpdate({
          target: sqliteSessions.id,
          set: {
            title: record.title,
            model: record.model,
            thinkingLevel: record.thinkingLevel,
            totalInputTokens: record.totalInputTokens,
            totalOutputTokens: record.totalOutputTokens,
            latestContextTokens: record.latestContextTokens,
            totalCostUsd: record.totalCostUsd,
            lastMessagePreview: record.lastMessagePreview,
            updatedAt: record.updatedAt,
          },
        });
    },

    async updateSessionMeta(userId, sessionId, patch) {
      const updated = await db
        .update(sqliteSessions)
        .set(patch)
        .where(and(eq(sqliteSessions.userId, userId), eq(sqliteSessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async incrementSessionUsage(userId, sessionId, deltas) {
      const now = new Date().toISOString();
      const updated = await db
        .update(sqliteSessions)
        .set({
          totalInputTokens: sql`${sqliteSessions.totalInputTokens} + ${deltas.inputTokens}`,
          totalOutputTokens: sql`${sqliteSessions.totalOutputTokens} + ${deltas.outputTokens}`,
          latestContextTokens: deltas.latestContextTokens,
          totalCostUsd: sql`${sqliteSessions.totalCostUsd} + ${deltas.costUsd}`,
          ...(deltas.lastMessagePreview !== undefined && deltas.lastMessagePreview !== null
            ? { lastMessagePreview: deltas.lastMessagePreview }
            : {}),
          updatedAt: now,
        })
        .where(and(eq(sqliteSessions.userId, userId), eq(sqliteSessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async deleteSession(userId, sessionId) {
      const deleted = await db
        .delete(sqliteSessions)
        .where(and(eq(sqliteSessions.userId, userId), eq(sqliteSessions.id, sessionId)))
        .returning({ id: sqliteSessions.id });
      return deleted.length > 0;
    },

    async appendSessionEntry(sessionId, entry) {
      await db
        .insert(sqliteSessionEntries)
        .values({
          sessionId,
          entryId: entry.id,
          parentId: entry.parentId,
          entryType: entry.type,
          entryJson: entry,
          createdAt: entry.timestamp ?? new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: [sqliteSessionEntries.sessionId, sqliteSessionEntries.entryId],
          set: { entryJson: entry },
        });
    },

    async loadSessionEntries(sessionId) {
      const rows = await db
        .select({ entryJson: sqliteSessionEntries.entryJson })
        .from(sqliteSessionEntries)
        .where(eq(sqliteSessionEntries.sessionId, sessionId))
        .orderBy(asc(sqliteSessionEntries.seq));
      return rows.map((r) => r.entryJson);
    },

    async getSessionHistorySlice(sessionId, limit, beforeSeq) {
      const safeLimit = Math.min(Math.max(limit, 1), 1000);
      const conds = [eq(sqliteSessionEntries.sessionId, sessionId)];
      if (beforeSeq !== undefined) {
        conds.push(lt(sqliteSessionEntries.seq, beforeSeq));
      }
      const rows = await db
        .select({
          seq: sqliteSessionEntries.seq,
          entryJson: sqliteSessionEntries.entryJson,
        })
        .from(sqliteSessionEntries)
        .where(and(...conds))
        .orderBy(desc(sqliteSessionEntries.seq))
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
        .insert(sqliteSessionDiffs)
        .values({
          sessionId,
          toolCallId,
          diffJson: diff,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [sqliteSessionDiffs.sessionId, sqliteSessionDiffs.toolCallId],
          set: { diffJson: diff },
        });
    },

    async getSessionDiff(sessionId, toolCallId) {
      const rows = await db
        .select({ diffJson: sqliteSessionDiffs.diffJson })
        .from(sqliteSessionDiffs)
        .where(
          and(
            eq(sqliteSessionDiffs.sessionId, sessionId),
            eq(sqliteSessionDiffs.toolCallId, toolCallId),
          ),
        )
        .limit(1);
      return rows[0]?.diffJson ?? null;
    },
  };
}
