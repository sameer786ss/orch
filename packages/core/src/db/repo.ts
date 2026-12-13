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

interface RepoTables {
  projects: typeof pgProjects | typeof sqliteProjects;
  workspaces: typeof pgWorkspaces | typeof sqliteWorkspaces;
  sessions: typeof pgSessions | typeof sqliteSessions;
  sessionEntries: typeof pgSessionEntries | typeof sqliteSessionEntries;
  sessionDiffs: typeof pgSessionDiffs | typeof sqliteSessionDiffs;
}

function createDrizzleRepository(
  db: any,
  tables: any,
  isSessionRunning: (sessionId: string) => boolean,
): OrchRepository {
  const { projects, workspaces, sessions, sessionEntries, sessionDiffs } = tables as RepoTables & {
    projects: any;
    workspaces: any;
    sessions: any;
    sessionEntries: any;
    sessionDiffs: any;
  };

  return {
    async listProjects(userId) {
      const rows = await db
        .select()
        .from(projects)
        .where(eq(projects.userId, userId))
        .orderBy(desc(projects.updatedAt));
      return rows.map(toProjectDto);
    },

    async getProject(userId, projectId) {
      const rows = await db
        .select()
        .from(projects)
        .where(and(eq(projects.userId, userId), eq(projects.id, projectId)))
        .limit(1);
      return rows[0] ? toProjectDto(rows[0]) : null;
    },

    async getProjectByWorkspaceUri(userId, workspaceUri) {
      const rows = await db
        .select()
        .from(projects)
        .where(
          and(
            eq(projects.userId, userId),
            eq(projects.workspaceUri, workspaceUri),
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
          .update(projects)
          .set({
            name: project.name,
            repoUrl: nextRepoUrl,
            updatedAt: now,
          })
          .where(and(eq(projects.userId, userId), eq(projects.id, existing.id)));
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
      await db.insert(projects).values(row);
      return toProjectDto(row);
    },

    async deleteProject(userId, projectId) {
      const deleted = await db
        .delete(projects)
        .where(and(eq(projects.userId, userId), eq(projects.id, projectId)))
        .returning({
          id: projects.id,
          workspaceUri: projects.workspaceUri,
        });
      if (deleted[0]) {
        await db
          .delete(workspaces)
          .where(
            and(
              eq(workspaces.userId, userId),
              eq(workspaces.workspaceUri, deleted[0].workspaceUri),
            ),
          );
        return true;
      }
      return false;
    },

    async getWorkspaceSandboxId(userId, workspaceUri) {
      const rows = await db
        .select({ sandboxId: workspaces.sandboxId })
        .from(workspaces)
        .where(
          and(
            eq(workspaces.userId, userId),
            eq(workspaces.workspaceUri, workspaceUri),
          ),
        )
        .limit(1);
      return rows[0]?.sandboxId ?? null;
    },

    async setWorkspaceSandboxId(userId, workspaceUri, sandboxId) {
      const now = new Date().toISOString();
      await db
        .insert(workspaces)
        .values({ userId, workspaceUri, sandboxId, updatedAt: now })
        .onConflictDoUpdate({
          target: [workspaces.userId, workspaces.workspaceUri],
          set: { sandboxId, updatedAt: now },
        });
    },

    async listSessions(userId, opts) {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
      const conditions = [eq(sessions.userId, userId)];
      if (opts?.workspaceUri) {
        conditions.push(eq(sessions.workspaceUri, opts.workspaceUri));
      }
      if (opts?.cursor) {
        conditions.push(lt(sessions.updatedAt, opts.cursor));
      }
      const rows = await db
        .select()
        .from(sessions)
        .where(and(...conditions))
        .orderBy(desc(sessions.updatedAt))
        .limit(limit + 1);
      const hasMore = rows.length > limit;
      const sliced = rows.slice(0, limit);
      const nextCursor = hasMore ? sliced[sliced.length - 1]?.updatedAt ?? null : null;
      return {
        sessions: sliced.map((r: StoredSessionRecord) => toSessionSummary(r, isSessionRunning(r.id))),
        nextCursor,
      };
    },

    async getSession(userId, sessionId) {
      const rows = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)))
        .limit(1);
      return rows[0] ?? null;
    },

    async upsertSession(record) {
      await db
        .insert(sessions)
        .values(record)
        .onConflictDoUpdate({
          target: sessions.id,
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
        .update(sessions)
        .set(patch)
        .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async incrementSessionUsage(userId, sessionId, deltas) {
      const now = new Date().toISOString();
      const updated = await db
        .update(sessions)
        .set({
          totalInputTokens: sql`${sessions.totalInputTokens} + ${deltas.inputTokens}`,
          totalOutputTokens: sql`${sessions.totalOutputTokens} + ${deltas.outputTokens}`,
          latestContextTokens: deltas.latestContextTokens,
          totalCostUsd: sql`${sessions.totalCostUsd} + ${deltas.costUsd}`,
          ...(deltas.lastMessagePreview !== undefined && deltas.lastMessagePreview !== null
            ? { lastMessagePreview: deltas.lastMessagePreview }
            : {}),
          updatedAt: now,
        })
        .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)))
        .returning();
      return updated[0] ?? null;
    },

    async deleteSession(userId, sessionId) {
      const deleted = await db
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)))
        .returning({ id: sessions.id });
      return deleted.length > 0;
    },

    async appendSessionEntry(sessionId, entry) {
      await db
        .insert(sessionEntries)
        .values({
          sessionId,
          entryId: entry.id,
          parentId: entry.parentId,
          entryType: entry.type,
          entryJson: entry,
          createdAt: entry.timestamp ?? new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: [sessionEntries.sessionId, sessionEntries.entryId],
          set: { entryJson: entry },
        });
    },

    async loadSessionEntries(sessionId) {
      const rows = await db
        .select({ entryJson: sessionEntries.entryJson })
        .from(sessionEntries)
        .where(eq(sessionEntries.sessionId, sessionId))
        .orderBy(asc(sessionEntries.seq));
      return rows.map((r: { entryJson: SessionEntry }) => r.entryJson);
    },

    async getSessionHistorySlice(sessionId, limit, beforeSeq) {
      const safeLimit = Math.min(Math.max(limit, 1), 1000);
      const conds = [eq(sessionEntries.sessionId, sessionId)];
      if (beforeSeq !== undefined) {
        conds.push(lt(sessionEntries.seq, beforeSeq));
      }
      const rows = await db
        .select({
          seq: sessionEntries.seq,
          entryJson: sessionEntries.entryJson,
        })
        .from(sessionEntries)
        .where(and(...conds))
        .orderBy(desc(sessionEntries.seq))
        .limit(safeLimit + 1);

      const hasMore = rows.length > safeLimit;
      const sliced = rows.slice(0, safeLimit).reverse();
      return {
        entries: sliced.map((r: { entryJson: SessionEntry }) => r.entryJson),
        hasMore,
        nextBefore: sliced[0]?.seq ?? null,
      };
    },

    async upsertSessionDiff(sessionId, toolCallId, diff) {
      const now = new Date().toISOString();
      await db
        .insert(sessionDiffs)
        .values({
          sessionId,
          toolCallId,
          diffJson: diff,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [sessionDiffs.sessionId, sessionDiffs.toolCallId],
          set: { diffJson: diff },
        });
    },

    async getSessionDiff(sessionId, toolCallId) {
      const rows = await db
        .select({ diffJson: sessionDiffs.diffJson })
        .from(sessionDiffs)
        .where(
          and(
            eq(sessionDiffs.sessionId, sessionId),
            eq(sessionDiffs.toolCallId, toolCallId),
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
  db: NodeSqliteDrizzleDb,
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
