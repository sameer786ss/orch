import type { BudgetStatusDto, PushPlatform } from "@orch/protocol";
import { and, eq, lt, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import {
  pgAuthHandoffs,
  pgBudgetUsage,
  pgInteractions,
  pgLlmMessages,
  pgPushEndpoints,
  pgRuns,
  pgThreads,
  pgTimelineBlocks,
  pgToolPolicies,
  pgVerifiedUsers,
  pgWorkspaceSandboxes,
} from "./schema-pg.ts";
import {
  computeBudgetStatus,
  createDrizzleOrchMethods,
  nowIso,
  parseJsonValue,
  type DrizzleQueryExecutor,
} from "./shared.ts";
import type { CloudGatewayStorage, OrchStorage, StoredPushEndpoint } from "./types.ts";

export class PostgresOrchStorage implements OrchStorage, CloudGatewayStorage {
  readonly db: NodePgDatabase;
  private readonly core: Omit<OrchStorage, "init" | "close">;

  listWorkspaces: OrchStorage["listWorkspaces"];
  getWorkspace: OrchStorage["getWorkspace"];
  upsertWorkspace: OrchStorage["upsertWorkspace"];
  setWorkspaceSandboxId: OrchStorage["setWorkspaceSandboxId"];
  deleteWorkspace: OrchStorage["deleteWorkspace"];
  listThreads: OrchStorage["listThreads"];
  getThread: OrchStorage["getThread"];
  createThread: OrchStorage["createThread"];
  updateThread: OrchStorage["updateThread"];
  deleteThread: OrchStorage["deleteThread"];
  createRun: OrchStorage["createRun"];
  getRun: OrchStorage["getRun"];
  getActiveRunForThread: OrchStorage["getActiveRunForThread"];
  updateRunStatus: OrchStorage["updateRunStatus"];
  reconcileStaleRunsAndInteractions: OrchStorage["reconcileStaleRunsAndInteractions"];
  listBlocks: OrchStorage["listBlocks"];
  insertBlock: OrchStorage["insertBlock"];
  updateBlock: OrchStorage["updateBlock"];
  listLlmMessages: OrchStorage["listLlmMessages"];
  appendLlmMessage: OrchStorage["appendLlmMessage"];
  createInteraction: OrchStorage["createInteraction"];
  getInteraction: OrchStorage["getInteraction"];
  listPendingInteractions: OrchStorage["listPendingInteractions"];
  resolveInteraction: OrchStorage["resolveInteraction"];
  expirePendingInteractionsForRun: OrchStorage["expirePendingInteractionsForRun"];
  listToolPolicies: OrchStorage["listToolPolicies"];
  createToolPolicy: OrchStorage["createToolPolicy"];
  deleteToolPolicy: OrchStorage["deleteToolPolicy"];
  hasMatchingCommandPolicy: OrchStorage["hasMatchingCommandPolicy"];

  constructor(private readonly pool: Pool) {
    this.db = drizzle(pool);
    this.core = createDrizzleOrchMethods({
      db: this.db as unknown as DrizzleQueryExecutor,
      tables: {
        workspaceSandboxes: pgWorkspaceSandboxes,
        threads: pgThreads,
        runs: pgRuns,
        timelineBlocks: pgTimelineBlocks,
        llmMessages: pgLlmMessages,
        interactions: pgInteractions,
        toolPolicies: pgToolPolicies,
      },
      encodeJson: (val) => val,
      lockThread: async (tx, threadId) => {
        const pgTx = tx as unknown as NodePgDatabase;
        await pgTx
          .select({ id: pgThreads.id })
          .from(pgThreads)
          .where(eq(pgThreads.id, threadId))
          .for("update");
      },
    });

    this.listWorkspaces = this.core.listWorkspaces;
    this.getWorkspace = this.core.getWorkspace;
    this.upsertWorkspace = this.core.upsertWorkspace;
    this.setWorkspaceSandboxId = this.core.setWorkspaceSandboxId;
    this.deleteWorkspace = this.core.deleteWorkspace;
    this.listThreads = this.core.listThreads;
    this.getThread = this.core.getThread;
    this.createThread = this.core.createThread;
    this.updateThread = this.core.updateThread;
    this.deleteThread = this.core.deleteThread;
    this.createRun = this.core.createRun;
    this.getRun = this.core.getRun;
    this.getActiveRunForThread = this.core.getActiveRunForThread;
    this.updateRunStatus = this.core.updateRunStatus;
    this.reconcileStaleRunsAndInteractions = this.core.reconcileStaleRunsAndInteractions;
    this.listBlocks = this.core.listBlocks;
    this.insertBlock = this.core.insertBlock;
    this.updateBlock = this.core.updateBlock;
    this.listLlmMessages = this.core.listLlmMessages;
    this.appendLlmMessage = this.core.appendLlmMessage;
    this.createInteraction = this.core.createInteraction;
    this.getInteraction = this.core.getInteraction;
    this.listPendingInteractions = this.core.listPendingInteractions;
    this.resolveInteraction = this.core.resolveInteraction;
    this.expirePendingInteractionsForRun = this.core.expirePendingInteractionsForRun;
    this.listToolPolicies = this.core.listToolPolicies;
    this.createToolPolicy = this.core.createToolPolicy;
    this.deleteToolPolicy = this.core.deleteToolPolicy;
    this.hasMatchingCommandPolicy = this.core.hasMatchingCommandPolicy;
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
        task_status_json JSONB,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      ALTER TABLE threads ADD COLUMN IF NOT EXISTS task_status_json JSONB;
      CREATE INDEX IF NOT EXISTS idx_threads_user_updated ON threads (user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error_message TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_thread_status ON runs (thread_id, status);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_runs_thread_active ON runs (thread_id) WHERE status IN ('running', 'waiting_interaction');
      CREATE TABLE IF NOT EXISTS timeline_blocks (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_blocks_thread_seq ON timeline_blocks (thread_id, seq);
      CREATE TABLE IF NOT EXISTS llm_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        message_json JSONB NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_thread_seq ON llm_messages (thread_id, seq);
      CREATE TABLE IF NOT EXISTS interactions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        status TEXT NOT NULL,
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
        spent_usd NUMERIC(14, 6) NOT NULL DEFAULT 0,
        input_tokens BIGINT NOT NULL DEFAULT 0,
        output_tokens BIGINT NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, month_start)
      );
      CREATE TABLE IF NOT EXISTS push_endpoints (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        fcm_token TEXT,
        web_subscription_json JSONB,
        device_label TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_push_user ON push_endpoints (user_id);
    `);
  }

  async close(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }

  // CloudGatewayStorage
  async claimVerifiedUserPhone(
    phoneHash: string,
    firebaseUid: string,
  ): Promise<{ ok: true } | { ok: false; existingFirebaseUid: string }> {
    return this.db.transaction(async (tx) => {
      const byPhone = await tx
        .select()
        .from(pgVerifiedUsers)
        .where(eq(pgVerifiedUsers.phoneHash, phoneHash))
        .for("update")
        .limit(1);
      if (byPhone[0]) {
        if (byPhone[0].firebaseUid !== firebaseUid) {
          return { ok: false, existingFirebaseUid: byPhone[0].firebaseUid };
        }
        return { ok: true };
      }

      const byUid = await tx
        .select()
        .from(pgVerifiedUsers)
        .where(eq(pgVerifiedUsers.firebaseUid, firebaseUid))
        .for("update")
        .limit(1);
      if (byUid[0]) {
        await tx
          .update(pgVerifiedUsers)
          .set({ phoneHash })
          .where(eq(pgVerifiedUsers.firebaseUid, firebaseUid));
        return { ok: true };
      }

      const inserted = await tx
        .insert(pgVerifiedUsers)
        .values({
          phoneHash,
          firebaseUid,
          createdAt: nowIso(),
        })
        .onConflictDoNothing()
        .returning();
      if (inserted[0]) {
        return { ok: true };
      }

      const afterPhone = await tx
        .select()
        .from(pgVerifiedUsers)
        .where(eq(pgVerifiedUsers.phoneHash, phoneHash))
        .limit(1);
      if (afterPhone[0]) {
        if (afterPhone[0].firebaseUid !== firebaseUid) {
          return { ok: false, existingFirebaseUid: afterPhone[0].firebaseUid };
        }
        return { ok: true };
      }

      const afterUid = await tx
        .select()
        .from(pgVerifiedUsers)
        .where(eq(pgVerifiedUsers.firebaseUid, firebaseUid))
        .for("update")
        .limit(1);
      if (afterUid[0]) {
        await tx
          .update(pgVerifiedUsers)
          .set({ phoneHash })
          .where(eq(pgVerifiedUsers.firebaseUid, firebaseUid));
        return { ok: true };
      }

      return { ok: true };
    });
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
    return computeBudgetStatus(monthStart, Number(rows[0]?.spentUsd ?? 0), limitUsd);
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
    const rows = await this.db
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
      })
      .returning();
    return computeBudgetStatus(input.monthStart, Number(rows[0]?.spentUsd ?? 0), input.limitUsd);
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
    await this.db
      .insert(pgPushEndpoints)
      .values({
        id: input.id,
        userId: input.userId,
        platform: input.platform,
        fcmToken: input.fcmToken ?? null,
        webSubscriptionJson: input.webSubscriptionJson ?? null,
        deviceLabel: input.deviceLabel ?? null,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: pgPushEndpoints.id,
        set: {
          platform: input.platform,
          fcmToken: input.fcmToken ?? null,
          webSubscriptionJson: input.webSubscriptionJson ?? null,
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
      webSubscriptionJson: r.webSubscriptionJson ? parseJsonValue(r.webSubscriptionJson) : null,
      deviceLabel: r.deviceLabel,
      updatedAt: r.updatedAt,
    }));
  }

  async deletePushEndpoint(id: string): Promise<void> {
    await this.db.delete(pgPushEndpoints).where(eq(pgPushEndpoints.id, id));
  }
}
