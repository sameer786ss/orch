import {
  DEFAULT_WORKSPACE_LABEL,
  type ApprovalDecision,
  type BudgetStatusDto,
  type InteractionDto,
  type PushPlatform,
  type RunInfoDto,
  type RunStatus,
  type ThinkingLevel,
  type TimelineBlockDto,
  type ToolPolicyDto,
} from "@orch/protocol";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import {
  pgAuthHandoffs,
  pgBudgetUsage,
  pgInteractions,
  pgLlmMessages,
  pgPushEndpoints,
  pgRuns,
  pgStreamEvents,
  pgThreads,
  pgTimelineBlocks,
  pgToolPolicies,
  pgVerifiedUsers,
  pgWorkspaceSandboxes,
} from "./schema-pg.ts";
import {
  applyInteractionResolution,
  buildInteractionRowData,
  computeBudgetStatus,
  matchesCommandPolicy,
  nowIso,
  parseBlockJson,
  toThreadRecord,
  toToolPolicyDto,
  toWorkspaceRecord,
} from "./shared.ts";
import type {
  CloudGatewayStorage,
  OrchStorage,
  StoredLlmMessage,
  StoredPushEndpoint,
  StoredStreamEvent,
  StoredThreadRecord,
  StoredWorkspaceRecord,
} from "./types.ts";

const ACTIVE_RUN_STATUSES: RunStatus[] = ["running", "waiting_interaction"];

export class PostgresOrchStorage implements OrchStorage, CloudGatewayStorage {
  readonly db: NodePgDatabase;

  constructor(private readonly pool: Pool) {
    this.db = drizzle(pool);
  }

  async init(): Promise<void> {
    await this.pool.query(`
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
        seq BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        thread_id TEXT,
        run_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stream_user_seq ON stream_events (user_id, seq);
      CREATE TABLE IF NOT EXISTS verified_users (
        phone_hash TEXT PRIMARY KEY,
        firebase_uid TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_handoffs (
        code TEXT PRIMARY KEY,
        code_challenge TEXT NOT NULL,
        firebase_uid TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS budget_usage (
        user_id TEXT NOT NULL,
        month_start TEXT NOT NULL,
        spent_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, month_start)
      );
      CREATE TABLE IF NOT EXISTS push_endpoints (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        fcm_token TEXT,
        web_subscription_json TEXT,
        device_label TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_push_user ON push_endpoints (user_id);
    `);
  }

  async close(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }

  async listWorkspaces(userId: string): Promise<StoredWorkspaceRecord[]> {
    const rows = await this.db
      .select()
      .from(pgWorkspaceSandboxes)
      .where(eq(pgWorkspaceSandboxes.userId, userId))
      .orderBy(desc(pgWorkspaceSandboxes.lastUsedAt));
    return rows.map(toWorkspaceRecord);
  }

  async getWorkspace(userId: string, workspaceUri: string): Promise<StoredWorkspaceRecord | null> {
    const rows = await this.db
      .select()
      .from(pgWorkspaceSandboxes)
      .where(
        and(
          eq(pgWorkspaceSandboxes.userId, userId),
          eq(pgWorkspaceSandboxes.workspaceUri, workspaceUri),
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
      .insert(pgWorkspaceSandboxes)
      .values({
        userId: input.userId,
        workspaceUri: input.workspaceUri,
        label,
        repoUrl,
        sandboxId,
        lastUsedAt: now,
      })
      .onConflictDoUpdate({
        target: [pgWorkspaceSandboxes.userId, pgWorkspaceSandboxes.workspaceUri],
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
        .from(pgThreads)
        .where(eq(pgThreads.userId, userId))
        .orderBy(desc(pgThreads.updatedAt)),
      this.db
        .select()
        .from(pgRuns)
        .where(
          and(eq(pgRuns.userId, userId), inArray(pgRuns.status, ACTIVE_RUN_STATUSES)),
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
      .from(pgThreads)
      .where(and(eq(pgThreads.id, threadId), eq(pgThreads.userId, userId)))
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
    await this.db.insert(pgThreads).values(row);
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
      .update(pgThreads)
      .set({ ...patch, updatedAt })
      .where(and(eq(pgThreads.id, threadId), eq(pgThreads.userId, userId)));
    return this.getThread(userId, threadId);
  }

  async deleteThread(userId: string, threadId: string): Promise<boolean> {
    const existing = await this.getThread(userId, threadId);
    if (!existing) return false;
    await this.db.delete(pgInteractions).where(eq(pgInteractions.threadId, threadId));
    await this.db.delete(pgLlmMessages).where(eq(pgLlmMessages.threadId, threadId));
    await this.db.delete(pgTimelineBlocks).where(eq(pgTimelineBlocks.threadId, threadId));
    await this.db.delete(pgRuns).where(eq(pgRuns.threadId, threadId));
    await this.db.delete(pgThreads).where(and(eq(pgThreads.id, threadId), eq(pgThreads.userId, userId)));
    return true;
  }

  async createRun(input: { id: string; threadId: string; userId: string }): Promise<RunInfoDto> {
    const startedAt = nowIso();
    await this.db.insert(pgRuns).values({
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
      .from(pgRuns)
      .where(and(eq(pgRuns.id, runId), eq(pgRuns.userId, userId)))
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
      .from(pgRuns)
      .where(
        and(
          eq(pgRuns.userId, userId),
          eq(pgRuns.threadId, threadId),
          inArray(pgRuns.status, ACTIVE_RUN_STATUSES),
        ),
      )
      .orderBy(desc(pgRuns.startedAt))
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
      .update(pgRuns)
      .set({
        status,
        ...(patch?.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
        ...(patch?.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
      })
      .where(eq(pgRuns.id, runId));

    const rows = await this.db.select().from(pgRuns).where(eq(pgRuns.id, runId)).limit(1);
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
      .from(pgTimelineBlocks)
      .where(eq(pgTimelineBlocks.threadId, threadId))
      .orderBy(asc(pgTimelineBlocks.seq));
    return rows.map((r) => parseBlockJson(r.payloadJson));
  }

  async nextBlockSeq(threadId: string): Promise<number> {
    const rows = await this.db
      .select({ maxSeq: sql<number>`COALESCE(MAX(${pgTimelineBlocks.seq}), 0)` })
      .from(pgTimelineBlocks)
      .where(eq(pgTimelineBlocks.threadId, threadId));
    return Number(rows[0]?.maxSeq ?? 0) + 1;
  }

  async upsertBlock(block: TimelineBlockDto): Promise<void> {
    const startedAt = String(block.startedAt);
    const finishedAt = block.finishedAt != null ? String(block.finishedAt) : null;
    const durationMs = block.durationMs ?? null;
    const payloadJson = JSON.stringify(block);

    await this.db
      .insert(pgTimelineBlocks)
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
        target: pgTimelineBlocks.id,
        set: { payloadJson, finishedAt, durationMs },
      });
  }

  async listLlmMessages(threadId: string, afterSeq = 0): Promise<StoredLlmMessage[]> {
    const rows = await this.db
      .select()
      .from(pgLlmMessages)
      .where(and(eq(pgLlmMessages.threadId, threadId), gt(pgLlmMessages.seq, afterSeq)))
      .orderBy(asc(pgLlmMessages.seq));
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
      .select({ maxSeq: sql<number>`COALESCE(MAX(${pgLlmMessages.seq}), 0)` })
      .from(pgLlmMessages)
      .where(eq(pgLlmMessages.threadId, threadId));
    return Number(rows[0]?.maxSeq ?? 0) + 1;
  }

  async appendLlmMessage(msg: StoredLlmMessage): Promise<void> {
    await this.db.insert(pgLlmMessages).values({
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
      .insert(pgInteractions)
      .values(buildInteractionRowData(input.userId, input.interaction));
    return input.interaction;
  }

  async getInteraction(interactionId: string): Promise<(InteractionDto & { userId: string }) | null> {
    const rows = await this.db
      .select()
      .from(pgInteractions)
      .where(eq(pgInteractions.id, interactionId))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    const parsed = JSON.parse(r.payloadJson) as InteractionDto;
    return { ...parsed, userId: r.userId };
  }

  async listPendingInteractions(userId: string, threadId: string): Promise<InteractionDto[]> {
    const rows = await this.db
      .select()
      .from(pgInteractions)
      .where(
        and(
          eq(pgInteractions.userId, userId),
          eq(pgInteractions.threadId, threadId),
          eq(pgInteractions.status, "pending"),
        ),
      )
      .orderBy(asc(pgInteractions.createdAt));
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
      .update(pgInteractions)
      .set({
        status: "resolved",
        payloadJson: JSON.stringify(updated),
        resolutionJson: JSON.stringify(resolution),
        resolvedAt,
      })
      .where(eq(pgInteractions.id, interactionId));

    return { ...updated, userId };
  }

  async listToolPolicies(userId: string): Promise<ToolPolicyDto[]> {
    const rows = await this.db
      .select()
      .from(pgToolPolicies)
      .where(eq(pgToolPolicies.userId, userId))
      .orderBy(desc(pgToolPolicies.createdAt));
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
    await this.db.insert(pgToolPolicies).values(row);
    return toToolPolicyDto(row);
  }

  async deleteToolPolicy(userId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .select()
      .from(pgToolPolicies)
      .where(and(eq(pgToolPolicies.id, id), eq(pgToolPolicies.userId, userId)))
      .limit(1);
    if (!rows[0]) return false;
    await this.db
      .delete(pgToolPolicies)
      .where(and(eq(pgToolPolicies.id, id), eq(pgToolPolicies.userId, userId)));
    return true;
  }

  async hasMatchingCommandPolicy(
    userId: string,
    workspaceUri: string,
    command: string,
  ): Promise<boolean> {
    const rows = await this.db
      .select()
      .from(pgToolPolicies)
      .where(
        and(eq(pgToolPolicies.userId, userId), eq(pgToolPolicies.toolName, "run_command")),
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
      .insert(pgStreamEvents)
      .values({
        userId: input.userId,
        threadId: input.threadId ?? null,
        runId: input.runId ?? null,
        type: input.type,
        payloadJson: JSON.stringify(input.payload),
        createdAt: nowIso(),
      })
      .returning({ seq: pgStreamEvents.seq });
    return Number(rows[0]!.seq);
  }

  async replayStreamEventsSince(
    userId: string,
    afterSeq: number,
    limit = 500,
  ): Promise<StoredStreamEvent[]> {
    const rows = await this.db
      .select()
      .from(pgStreamEvents)
      .where(and(eq(pgStreamEvents.userId, userId), gt(pgStreamEvents.seq, afterSeq)))
      .orderBy(asc(pgStreamEvents.seq))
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
      .select({ maxSeq: sql<number>`COALESCE(MAX(${pgStreamEvents.seq}), 0)` })
      .from(pgStreamEvents)
      .where(eq(pgStreamEvents.userId, userId));
    return Number(rows[0]?.maxSeq ?? 0);
  }

  // CloudGatewayStorage
  async getVerifiedUserByPhoneHash(
    phoneHash: string,
  ): Promise<{ phoneHash: string; firebaseUid: string } | null> {
    const rows = await this.db
      .select()
      .from(pgVerifiedUsers)
      .where(eq(pgVerifiedUsers.phoneHash, phoneHash))
      .limit(1);
    return rows[0] ? { phoneHash: rows[0].phoneHash, firebaseUid: rows[0].firebaseUid } : null;
  }

  async insertVerifiedUser(phoneHash: string, firebaseUid: string): Promise<void> {
    await this.db
      .insert(pgVerifiedUsers)
      .values({ phoneHash, firebaseUid, createdAt: nowIso() })
      .onConflictDoNothing();
  }

  async cleanupExpiredHandoffs(nowIsoStr: string): Promise<void> {
    await this.db.delete(pgAuthHandoffs).where(lt(pgAuthHandoffs.expiresAt, nowIsoStr));
  }

  async createAuthHandoff(input: {
    code: string;
    codeChallenge: string;
    firebaseUid: string;
    expiresAt: string;
    createdAt: string;
  }): Promise<void> {
    await this.db.insert(pgAuthHandoffs).values(input);
  }

  async consumeAuthHandoff(code: string): Promise<{
    code: string;
    codeChallenge: string;
    firebaseUid: string;
    expiresAt: string;
  } | null> {
    const rows = await this.db
      .delete(pgAuthHandoffs)
      .where(eq(pgAuthHandoffs.code, code))
      .returning();
    return rows[0] ?? null;
  }

  async getBudgetStatus(
    userId: string,
    monthStart: string,
    limitUsd: number,
  ): Promise<BudgetStatusDto> {
    const rows = await this.db
      .select()
      .from(pgBudgetUsage)
      .where(
        and(eq(pgBudgetUsage.userId, userId), eq(pgBudgetUsage.monthStart, monthStart)),
      )
      .limit(1);
    return computeBudgetStatus(monthStart, rows[0]?.spentUsd ?? 0, limitUsd);
  }

  async addBudgetUsage(input: {
    userId: string;
    monthStart: string;
    deltaUsd: number;
    inputTokens: number;
    outputTokens: number;
    limitUsd: number;
  }): Promise<BudgetStatusDto> {
    const now = nowIso();
    await this.db
      .insert(pgBudgetUsage)
      .values({
        userId: input.userId,
        monthStart: input.monthStart,
        spentUsd: input.deltaUsd,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [pgBudgetUsage.userId, pgBudgetUsage.monthStart],
        set: {
          spentUsd: sql`${pgBudgetUsage.spentUsd} + ${input.deltaUsd}`,
          inputTokens: sql`${pgBudgetUsage.inputTokens} + ${input.inputTokens}`,
          outputTokens: sql`${pgBudgetUsage.outputTokens} + ${input.outputTokens}`,
          updatedAt: now,
        },
      });
    return this.getBudgetStatus(input.userId, input.monthStart, input.limitUsd);
  }

  async upsertPushEndpoint(input: {
    id: string;
    userId: string;
    platform: PushPlatform;
    fcmToken?: string | null;
    webSubscriptionJson?: unknown | null;
    deviceLabel?: string | null;
  }): Promise<void> {
    const updatedAt = nowIso();
    const webJson = input.webSubscriptionJson ? JSON.stringify(input.webSubscriptionJson) : null;
    await this.db
      .insert(pgPushEndpoints)
      .values({
        id: input.id,
        userId: input.userId,
        platform: input.platform,
        fcmToken: input.fcmToken ?? null,
        webSubscriptionJson: webJson,
        deviceLabel: input.deviceLabel ?? null,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: pgPushEndpoints.id,
        set: {
          userId: input.userId,
          platform: input.platform,
          fcmToken: input.fcmToken ?? null,
          webSubscriptionJson: webJson,
          deviceLabel: input.deviceLabel ?? null,
          updatedAt,
        },
      });
  }

  async listPushEndpoints(userId: string): Promise<StoredPushEndpoint[]> {
    const rows = await this.db
      .select()
      .from(pgPushEndpoints)
      .where(eq(pgPushEndpoints.userId, userId));
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      platform: r.platform as PushPlatform,
      fcmToken: r.fcmToken,
      webSubscriptionJson: r.webSubscriptionJson ? JSON.parse(r.webSubscriptionJson) : null,
      deviceLabel: r.deviceLabel,
      updatedAt: r.updatedAt,
    }));
  }

  async deletePushEndpoint(id: string): Promise<void> {
    await this.db.delete(pgPushEndpoints).where(eq(pgPushEndpoints.id, id));
  }
}
