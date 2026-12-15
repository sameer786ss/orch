import { createClient, type Client } from "@libsql/client";
import {
  DEFAULT_WORKSPACE_LABEL,
  type ApprovalDecision,
  type InteractionDto,
  type RunInfoDto,
  type RunStatus,
  type ThinkingLevel,
  type TimelineBlockDto,
  type ToolPolicyDto,
} from "@orch/protocol";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import {
  sqInteractions,
  sqLlmMessages,
  sqRuns,
  sqStreamEvents,
  sqThreads,
  sqTimelineBlocks,
  sqToolPolicies,
  sqWorkspaceSandboxes,
} from "./schema-sqlite.ts";
import {
  applyInteractionResolution,
  buildInteractionRowData,
  matchesCommandPolicy,
  nowIso,
  parseBlockJson,
  toThreadRecord,
  toToolPolicyDto,
  toWorkspaceRecord,
} from "./shared.ts";
import type {
  OrchStorage,
  StoredLlmMessage,
  StoredStreamEvent,
  StoredThreadRecord,
  StoredWorkspaceRecord,
} from "./types.ts";

const ACTIVE_RUN_STATUSES: RunStatus[] = ["running", "waiting_interaction"];

export class SqliteOrchStorage implements OrchStorage {
  readonly client: Client;
  readonly db: LibSQLDatabase;

  constructor(dbPath: string) {
    this.client = createClient({ url: `file:${dbPath}` });
    this.db = drizzle(this.client);
  }

  async init(): Promise<void> {
    await this.client.executeMultiple(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS workspace_sandboxes (
        user_id TEXT NOT NULL,
        workspace_uri TEXT NOT NULL,
        label TEXT NOT NULL,
        repo_url TEXT,
        sandbox_id TEXT,
        last_used_at TEXT NOT NULL,
        PRIMARY KEY (user_id, workspace_uri)
      );
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        workspace_uri TEXT NOT NULL,
        workspace_label TEXT NOT NULL,
        model_id TEXT NOT NULL,
        thinking_level TEXT NOT NULL,
        last_prompt_tokens INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        summary_up_to_seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_threads_user_updated ON threads (user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error_message TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_thread_status ON runs (thread_id, status);
      CREATE TABLE IF NOT EXISTS timeline_blocks (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_blocks_thread_seq ON timeline_blocks (thread_id, seq);
      CREATE TABLE IF NOT EXISTS llm_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        message_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_llm_thread_seq ON llm_messages (thread_id, seq);
      CREATE TABLE IF NOT EXISTS interactions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        resolution_json TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_interactions_thread_status ON interactions (thread_id, status);
      CREATE TABLE IF NOT EXISTS tool_policies (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        workspace_uri TEXT,
        tool_name TEXT NOT NULL,
        pattern TEXT NOT NULL,
        decision TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_policies_user ON tool_policies (user_id);
      CREATE TABLE IF NOT EXISTS stream_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        thread_id TEXT,
        run_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stream_user_seq ON stream_events (user_id, seq);
    `);
  }

  async close(): Promise<void> {
    this.client.close();
  }

  async listWorkspaces(userId: string): Promise<StoredWorkspaceRecord[]> {
    const rows = await this.db
      .select()
      .from(sqWorkspaceSandboxes)
      .where(eq(sqWorkspaceSandboxes.userId, userId))
      .orderBy(desc(sqWorkspaceSandboxes.lastUsedAt));
    return rows.map(toWorkspaceRecord);
  }

  async getWorkspace(userId: string, workspaceUri: string): Promise<StoredWorkspaceRecord | null> {
    const rows = await this.db
      .select()
      .from(sqWorkspaceSandboxes)
      .where(
        and(
          eq(sqWorkspaceSandboxes.userId, userId),
          eq(sqWorkspaceSandboxes.workspaceUri, workspaceUri),
        ),
      )
      .limit(1);
    return rows[0] ? toWorkspaceRecord(rows[0]) : null;
  }

  async upsertWorkspace(input: {
    userId: string;
    workspaceUri: string;
    label: string;
    repoUrl?: string | null;
    sandboxId?: string | null;
  }): Promise<StoredWorkspaceRecord> {
    const now = nowIso();
    const existing = await this.getWorkspace(input.userId, input.workspaceUri);
    const label = input.label.trim() || existing?.label || DEFAULT_WORKSPACE_LABEL;
    const repoUrl = input.repoUrl !== undefined ? input.repoUrl : (existing?.repoUrl ?? null);
    const sandboxId = input.sandboxId !== undefined ? input.sandboxId : (existing?.sandboxId ?? null);

    await this.db
      .insert(sqWorkspaceSandboxes)
      .values({
        userId: input.userId,
        workspaceUri: input.workspaceUri,
        label,
        repoUrl,
        sandboxId,
        lastUsedAt: now,
      })
      .onConflictDoUpdate({
        target: [sqWorkspaceSandboxes.userId, sqWorkspaceSandboxes.workspaceUri],
        set: { label, repoUrl, sandboxId, lastUsedAt: now },
      });

    return {
      userId: input.userId,
      workspaceUri: input.workspaceUri,
      label,
      repoUrl,
      sandboxId,
      lastUsedAt: now,
    };
  }

  async setWorkspaceSandboxId(userId: string, workspaceUri: string, sandboxId: string): Promise<void> {
    const existing = await this.getWorkspace(userId, workspaceUri);
    await this.upsertWorkspace({
      userId,
      workspaceUri,
      label: existing?.label ?? DEFAULT_WORKSPACE_LABEL,
      repoUrl: existing?.repoUrl ?? null,
      sandboxId,
    });
  }

  async listThreads(userId: string): Promise<StoredThreadRecord[]> {
    const [threadRows, activeRunRows] = await Promise.all([
      this.db
        .select()
        .from(sqThreads)
        .where(eq(sqThreads.userId, userId))
        .orderBy(desc(sqThreads.updatedAt)),
      this.db
        .select()
        .from(sqRuns)
        .where(
          and(eq(sqRuns.userId, userId), inArray(sqRuns.status, ACTIVE_RUN_STATUSES)),
        ),
    ]);

    const activeByThread = new Map<string, RunInfoDto>();
    for (const r of activeRunRows) {
      activeByThread.set(r.threadId, {
        id: r.id,
        threadId: r.threadId,
        status: r.status as RunStatus,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        errorMessage: r.errorMessage,
      });
    }

    return threadRows.map((row) => toThreadRecord(row, activeByThread.get(row.id) ?? null));
  }

  async getThread(userId: string, threadId: string): Promise<StoredThreadRecord | null> {
    const rows = await this.db
      .select()
      .from(sqThreads)
      .where(and(eq(sqThreads.id, threadId), eq(sqThreads.userId, userId)))
      .limit(1);
    if (!rows[0]) return null;
    const activeRun = await this.getActiveRunForThread(userId, threadId);
    return toThreadRecord(rows[0], activeRun);
  }

  async createThread(input: {
    id: string;
    userId: string;
    title: string;
    workspaceUri: string;
    workspaceLabel: string;
    modelId: string;
    thinkingLevel: ThinkingLevel;
  }): Promise<StoredThreadRecord> {
    const now = nowIso();
    const row = {
      id: input.id,
      userId: input.userId,
      title: input.title,
      workspaceUri: input.workspaceUri,
      workspaceLabel: input.workspaceLabel,
      modelId: input.modelId,
      thinkingLevel: input.thinkingLevel,
      lastPromptTokens: 0,
      summary: null,
      summaryUpToSeq: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.db.insert(sqThreads).values(row);
    return toThreadRecord(row, null);
  }

  async updateThread(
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
  ): Promise<StoredThreadRecord | null> {
    const updatedAt = patch.updatedAt ?? nowIso();
    await this.db
      .update(sqThreads)
      .set({ ...patch, updatedAt })
      .where(and(eq(sqThreads.id, threadId), eq(sqThreads.userId, userId)));
    return this.getThread(userId, threadId);
  }

  async deleteThread(userId: string, threadId: string): Promise<boolean> {
    const existing = await this.getThread(userId, threadId);
    if (!existing) return false;
    await this.db.delete(sqInteractions).where(eq(sqInteractions.threadId, threadId));
    await this.db.delete(sqLlmMessages).where(eq(sqLlmMessages.threadId, threadId));
    await this.db.delete(sqTimelineBlocks).where(eq(sqTimelineBlocks.threadId, threadId));
    await this.db.delete(sqRuns).where(eq(sqRuns.threadId, threadId));
    await this.db.delete(sqThreads).where(and(eq(sqThreads.id, threadId), eq(sqThreads.userId, userId)));
    return true;
  }

  async createRun(input: { id: string; threadId: string; userId: string }): Promise<RunInfoDto> {
    const startedAt = nowIso();
    await this.db.insert(sqRuns).values({
      id: input.id,
      threadId: input.threadId,
      userId: input.userId,
      status: "running",
      startedAt,
      finishedAt: null,
      errorMessage: null,
    });
    return {
      id: input.id,
      threadId: input.threadId,
      status: "running",
      startedAt,
      finishedAt: null,
      errorMessage: null,
    };
  }

  async getRun(userId: string, runId: string): Promise<RunInfoDto | null> {
    const rows = await this.db
      .select()
      .from(sqRuns)
      .where(and(eq(sqRuns.id, runId), eq(sqRuns.userId, userId)))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      threadId: r.threadId,
      status: r.status as RunStatus,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      errorMessage: r.errorMessage,
    };
  }

  async getActiveRunForThread(userId: string, threadId: string): Promise<RunInfoDto | null> {
    const rows = await this.db
      .select()
      .from(sqRuns)
      .where(
        and(
          eq(sqRuns.userId, userId),
          eq(sqRuns.threadId, threadId),
          inArray(sqRuns.status, ACTIVE_RUN_STATUSES),
        ),
      )
      .orderBy(desc(sqRuns.startedAt))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      threadId: r.threadId,
      status: r.status as RunStatus,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      errorMessage: r.errorMessage,
    };
  }

  async updateRunStatus(
    runId: string,
    status: RunStatus,
    patch?: { finishedAt?: string | null; errorMessage?: string | null },
  ): Promise<RunInfoDto | null> {
    await this.db
      .update(sqRuns)
      .set({
        status,
        ...(patch?.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
        ...(patch?.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
      })
      .where(eq(sqRuns.id, runId));

    const rows = await this.db.select().from(sqRuns).where(eq(sqRuns.id, runId)).limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      threadId: r.threadId,
      status: r.status as RunStatus,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      errorMessage: r.errorMessage,
    };
  }

  async listBlocks(threadId: string): Promise<TimelineBlockDto[]> {
    const rows = await this.db
      .select()
      .from(sqTimelineBlocks)
      .where(eq(sqTimelineBlocks.threadId, threadId))
      .orderBy(asc(sqTimelineBlocks.seq));
    return rows.map((r) => parseBlockJson(r.payloadJson));
  }

  async nextBlockSeq(threadId: string): Promise<number> {
    const rows = await this.db
      .select({ maxSeq: sql<number>`COALESCE(MAX(${sqTimelineBlocks.seq}), 0)` })
      .from(sqTimelineBlocks)
      .where(eq(sqTimelineBlocks.threadId, threadId));
    return Number(rows[0]?.maxSeq ?? 0) + 1;
  }

  async upsertBlock(block: TimelineBlockDto): Promise<void> {
    const startedAt = String(block.startedAt);
    const finishedAt = block.finishedAt != null ? String(block.finishedAt) : null;
    const durationMs = block.durationMs ?? null;
    const payloadJson = JSON.stringify(block);

    await this.db
      .insert(sqTimelineBlocks)
      .values({
        id: block.id,
        threadId: block.threadId,
        runId: block.runId,
        seq: block.seq,
        kind: block.kind,
        payloadJson,
        startedAt,
        finishedAt,
        durationMs,
      })
      .onConflictDoUpdate({
        target: sqTimelineBlocks.id,
        set: { payloadJson, finishedAt, durationMs },
      });
  }

  async listLlmMessages(threadId: string, afterSeq = 0): Promise<StoredLlmMessage[]> {
    const rows = await this.db
      .select()
      .from(sqLlmMessages)
      .where(and(eq(sqLlmMessages.threadId, threadId), gt(sqLlmMessages.seq, afterSeq)))
      .orderBy(asc(sqLlmMessages.seq));
    return rows.map((r) => ({
      id: r.id,
      threadId: r.threadId,
      seq: r.seq,
      role: r.role,
      messageJson: JSON.parse(r.messageJson),
      createdAt: r.createdAt,
    }));
  }

  async nextLlmSeq(threadId: string): Promise<number> {
    const rows = await this.db
      .select({ maxSeq: sql<number>`COALESCE(MAX(${sqLlmMessages.seq}), 0)` })
      .from(sqLlmMessages)
      .where(eq(sqLlmMessages.threadId, threadId));
    return Number(rows[0]?.maxSeq ?? 0) + 1;
  }

  async appendLlmMessage(msg: StoredLlmMessage): Promise<void> {
    await this.db.insert(sqLlmMessages).values({
      id: msg.id,
      threadId: msg.threadId,
      seq: msg.seq,
      role: msg.role,
      messageJson: JSON.stringify(msg.messageJson),
      createdAt: msg.createdAt,
    });
  }

  async createInteraction(input: {
    userId: string;
    interaction: InteractionDto;
  }): Promise<InteractionDto> {
    await this.db
      .insert(sqInteractions)
      .values(buildInteractionRowData(input.userId, input.interaction));
    return input.interaction;
  }

  async getInteraction(interactionId: string): Promise<(InteractionDto & { userId: string }) | null> {
    const rows = await this.db
      .select()
      .from(sqInteractions)
      .where(eq(sqInteractions.id, interactionId))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    const parsed = JSON.parse(r.payloadJson) as InteractionDto;
    return { ...parsed, userId: r.userId };
  }

  async listPendingInteractions(userId: string, threadId: string): Promise<InteractionDto[]> {
    const rows = await this.db
      .select()
      .from(sqInteractions)
      .where(
        and(
          eq(sqInteractions.userId, userId),
          eq(sqInteractions.threadId, threadId),
          eq(sqInteractions.status, "pending"),
        ),
      )
      .orderBy(asc(sqInteractions.createdAt));
    return rows.map((r) => JSON.parse(r.payloadJson) as InteractionDto);
  }

  async resolveInteraction(
    interactionId: string,
    resolution: { decision?: ApprovalDecision; answer?: string },
  ): Promise<(InteractionDto & { userId: string }) | null> {
    const existing = await this.getInteraction(interactionId);
    if (!existing) return null;
    const resolvedAt = nowIso();
    const { userId, ...base } = existing;
    const updated = applyInteractionResolution(base, resolution, resolvedAt);

    await this.db
      .update(sqInteractions)
      .set({
        status: "resolved",
        payloadJson: JSON.stringify(updated),
        resolutionJson: JSON.stringify(resolution),
        resolvedAt,
      })
      .where(eq(sqInteractions.id, interactionId));

    return { ...updated, userId };
  }

  async listToolPolicies(userId: string): Promise<ToolPolicyDto[]> {
    const rows = await this.db
      .select()
      .from(sqToolPolicies)
      .where(eq(sqToolPolicies.userId, userId))
      .orderBy(desc(sqToolPolicies.createdAt));
    return rows.map(toToolPolicyDto);
  }

  async createToolPolicy(input: {
    id: string;
    userId: string;
    scope: "global" | "workspace";
    workspaceUri: string | null;
    pattern: string;
  }): Promise<ToolPolicyDto> {
    const createdAt = nowIso();
    const row = {
      id: input.id,
      userId: input.userId,
      scope: input.scope,
      workspaceUri: input.workspaceUri,
      toolName: "run_command",
      pattern: input.pattern,
      decision: "allow",
      createdAt,
    };
    await this.db.insert(sqToolPolicies).values(row);
    return toToolPolicyDto(row);
  }

  async deleteToolPolicy(userId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .select()
      .from(sqToolPolicies)
      .where(and(eq(sqToolPolicies.id, id), eq(sqToolPolicies.userId, userId)))
      .limit(1);
    if (!rows[0]) return false;
    await this.db
      .delete(sqToolPolicies)
      .where(and(eq(sqToolPolicies.id, id), eq(sqToolPolicies.userId, userId)));
    return true;
  }

  async hasMatchingCommandPolicy(
    userId: string,
    workspaceUri: string,
    command: string,
  ): Promise<boolean> {
    const rows = await this.db
      .select()
      .from(sqToolPolicies)
      .where(
        and(eq(sqToolPolicies.userId, userId), eq(sqToolPolicies.toolName, "run_command")),
      );
    return matchesCommandPolicy(rows, workspaceUri, command);
  }

  async appendStreamEvent(input: {
    userId: string;
    threadId?: string | null;
    runId?: string | null;
    type: string;
    payload: unknown;
  }): Promise<number> {
    const rows = await this.db
      .insert(sqStreamEvents)
      .values({
        userId: input.userId,
        threadId: input.threadId ?? null,
        runId: input.runId ?? null,
        type: input.type,
        payloadJson: JSON.stringify(input.payload),
        createdAt: nowIso(),
      })
      .returning({ seq: sqStreamEvents.seq });
    return Number(rows[0]!.seq);
  }

  async replayStreamEventsSince(
    userId: string,
    afterSeq: number,
    limit = 500,
  ): Promise<StoredStreamEvent[]> {
    const rows = await this.db
      .select()
      .from(sqStreamEvents)
      .where(and(eq(sqStreamEvents.userId, userId), gt(sqStreamEvents.seq, afterSeq)))
      .orderBy(asc(sqStreamEvents.seq))
      .limit(limit);
    return rows.map((r) => ({
      seq: Number(r.seq),
      userId: r.userId,
      threadId: r.threadId,
      runId: r.runId,
      type: r.type,
      payload: JSON.parse(r.payloadJson),
      createdAt: r.createdAt,
    }));
  }

  async getLatestEventSeq(userId: string): Promise<number> {
    const rows = await this.db
      .select({ maxSeq: sql<number>`COALESCE(MAX(${sqStreamEvents.seq}), 0)` })
      .from(sqStreamEvents)
      .where(eq(sqStreamEvents.userId, userId));
    return Number(rows[0]?.maxSeq ?? 0);
  }
}
