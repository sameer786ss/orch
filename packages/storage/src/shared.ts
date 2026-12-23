import {
  CLOUD_DEFAULT_WORKSPACE,
  DEFAULT_WORKSPACE_LABEL,
  LOCAL_DEFAULT_WORKSPACE,
  type ApprovalDecision,
  type BudgetStatusDto,
  type InteractionDto,
  type RunInfoDto,
  type RunStatus,
  type ThinkingLevel,
  type ThreadStatusDto,
  type ThreadSummaryDto,
  type TimelineBlockDto,
  type ToolPolicyDto,
  type WorkspaceRefDto,
} from "@orch/protocol";
import { and, asc, desc, eq, gt, inArray, sql, type Column, type SQL } from "drizzle-orm";
import type {
  NewTimelineBlockInput,
  OrchStorage,
  StoredLlmMessage,
  StoredThreadRecord,
  StoredWorkspaceRecord,
} from "./types.ts";

export const ACTIVE_RUN_STATUSES: RunStatus[] = ["running", "waiting_interaction"];

const SHELL_UNSAFE_RE = /[;|&`\n\r<>\\$()]|\$\(/;

export function nowIso(): string {
  return new Date().toISOString();
}

export function parseJsonValue<T>(raw: unknown): T {
  if (typeof raw === "string") {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

/** Check whether a saved run_command policy permits `command` in `workspaceUri`. */
export function matchesCommandPolicy(
  policies: readonly {
    scope: string;
    workspaceUri: string | null;
    pattern: string;
    decision: string;
  }[],
  workspaceUri: string,
  command: string,
): boolean {
  const normalizedCmd = command.trim();
  if (!normalizedCmd) return false;
  for (const p of policies) {
    if (p.decision !== "allow") continue;
    if (p.scope === "workspace" && p.workspaceUri !== workspaceUri) continue;
    const pat = p.pattern.trim();
    if (!pat) continue;
    if (pat === "*") return true;
    if (pat === normalizedCmd) return true;
    if (pat.endsWith("*")) {
      if (SHELL_UNSAFE_RE.test(normalizedCmd)) continue;
      const prefix = pat.slice(0, -1).trimEnd();
      if (!prefix) continue;
      if (normalizedCmd === prefix || normalizedCmd.startsWith(`${prefix} `)) {
        return true;
      }
    }
  }
  return false;
}

export function computeBudgetStatus(
  monthStart: string,
  spentUsd: number,
  limitUsd: number,
): BudgetStatusDto {
  const remainingUsd = Math.max(0, limitUsd - spentUsd);
  return {
    monthStart,
    spentUsd: Number(spentUsd.toFixed(6)),
    limitUsd,
    remainingUsd: Number(remainingUsd.toFixed(6)),
    exceeded: spentUsd >= limitUsd,
  };
}

export function buildInteractionRowData(
  userId: string,
  interaction: InteractionDto,
  encodeJson: (val: unknown) => unknown = (v) => JSON.stringify(v),
): {
  id: string;
  runId: string;
  threadId: string;
  userId: string;
  kind: string;
  toolCallId: string;
  payloadJson: unknown;
  status: string;
  createdAt: string;
  resolvedAt: string | null;
} {
  return {
    id: interaction.id,
    runId: interaction.runId,
    threadId: interaction.threadId,
    userId,
    kind: interaction.kind,
    toolCallId: interaction.toolCallId,
    payloadJson: encodeJson(interaction),
    status: interaction.status,
    createdAt: interaction.createdAt,
    resolvedAt: interaction.resolvedAt ?? null,
  };
}

export function applyInteractionResolution(
  base: InteractionDto,
  resolution: { decision?: ApprovalDecision; answer?: string },
  resolvedAt: string,
): InteractionDto {
  if (base.kind === "approval") {
    return {
      ...base,
      status: "resolved",
      decision: resolution.decision ?? "deny",
      resolvedAt,
    };
  }
  return {
    ...base,
    status: "resolved",
    answer: resolution.answer ?? "",
    resolvedAt,
  };
}

export function toThreadRecord(
  row: {
    id: string;
    userId: string;
    title: string;
    workspaceUri: string;
    workspaceLabel: string;
    modelId: string;
    thinkingLevel: string;
    lastPromptTokens: number;
    summary: string | null;
    summaryUpToSeq: number;
    taskStatusJson?: unknown;
    createdAt: string;
    updatedAt: string;
  },
  activeRun?: RunInfoDto | null,
): StoredThreadRecord {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    workspaceUri: row.workspaceUri,
    workspaceLabel: row.workspaceLabel,
    modelId: row.modelId,
    thinkingLevel: row.thinkingLevel as ThinkingLevel,
    activeRunId: activeRun?.id ?? null,
    activeRunStatus: activeRun?.status ?? null,
    taskStatus: row.taskStatusJson ? parseJsonValue<ThreadStatusDto>(row.taskStatusJson) : undefined,
    lastPromptTokens: row.lastPromptTokens,
    summary: row.summary,
    summaryUpToSeq: row.summaryUpToSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toThreadSummaryDto(row: StoredThreadRecord): ThreadSummaryDto {
  const { summary: _s, summaryUpToSeq: _u, userId: _uid, ...dto } = row;
  return dto;
}

export function toWorkspaceRefDto(row: StoredWorkspaceRecord): WorkspaceRefDto {
  const { userId: _uid, sandboxId: _sid, ...dto } = row;
  return dto;
}

export function toWorkspaceRecord(row: {
  userId: string;
  workspaceUri: string;
  label: string;
  repoUrl: string | null;
  sandboxId: string | null;
  lastUsedAt: string;
}): StoredWorkspaceRecord {
  return {
    userId: row.userId,
    workspaceUri: row.workspaceUri,
    label: row.label,
    repoUrl: row.repoUrl,
    sandboxId: row.sandboxId,
    lastUsedAt: row.lastUsedAt,
  };
}

export function toToolPolicyDto(row: {
  id: string;
  scope: string;
  workspaceUri: string | null;
  toolName: string;
  pattern: string;
  decision: string;
  createdAt: string;
}): ToolPolicyDto {
  return {
    id: row.id,
    scope: row.scope as "global" | "workspace",
    workspaceUri: row.workspaceUri,
    toolName: row.toolName as "run_command",
    pattern: row.pattern,
    decision: row.decision as "allow",
    createdAt: row.createdAt,
  };
}

export function parseBlockJson(raw: unknown): TimelineBlockDto {
  return parseJsonValue<TimelineBlockDto>(raw);
}

export function toRunInfo(row: {
  id: string;
  threadId: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}): RunInfoDto {
  return {
    id: row.id,
    threadId: row.threadId,
    status: row.status as RunStatus,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    errorMessage: row.errorMessage,
  };
}

export function toLlmMessage(row: {
  id: string;
  threadId: string;
  seq: number;
  role: string;
  messageJson: unknown;
  createdAt: string;
}): StoredLlmMessage {
  return {
    id: row.id,
    threadId: row.threadId,
    seq: row.seq,
    role: row.role,
    messageJson: parseJsonValue(row.messageJson),
    createdAt: row.createdAt,
  };
}

export function buildBlockRowData(
  block: TimelineBlockDto,
  encodeJson: (val: unknown) => unknown = (v) => JSON.stringify(v),
): {
  id: string;
  threadId: string;
  runId: string;
  seq: number;
  kind: string;
  payloadJson: unknown;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
} {
  return {
    id: block.id,
    threadId: block.threadId,
    runId: block.runId,
    seq: block.seq,
    kind: block.kind,
    payloadJson: encodeJson(block),
    startedAt: new Date(block.startedAt).toISOString(),
    finishedAt: block.finishedAt != null ? new Date(block.finishedAt).toISOString() : null,
    durationMs: block.durationMs ?? null,
  };
}

export interface DrizzleSelectBuilder {
  from(table: unknown): {
    where(cond: SQL | undefined): {
      orderBy(...cols: unknown[]): Promise<Record<string, unknown>[]> & {
        limit(n: number): Promise<Record<string, unknown>[]>;
      };
      limit(n: number): Promise<Record<string, unknown>[]>;
      then: Promise<Record<string, unknown>[]>["then"];
    };
  };
}

export interface DrizzleQueryExecutor {
  select(fields?: Record<string, unknown>): DrizzleSelectBuilder;
  insert(table: unknown): {
    values(val: Record<string, unknown>): {
      onConflictDoUpdate(opts: {
        target: unknown;
        set: Record<string, unknown>;
      }): {
        returning(): Promise<Record<string, unknown>[]>;
        then: Promise<unknown>["then"];
      };
      returning(): Promise<Record<string, unknown>[]>;
      then: Promise<unknown>["then"];
    };
  };
  update(table: unknown): {
    set(val: Record<string, unknown>): {
      where(cond: SQL | undefined): {
        returning(): Promise<Record<string, unknown>[]>;
        then: Promise<unknown>["then"];
      };
    };
  };
  delete(table: unknown): {
    where(cond: SQL | undefined): {
      returning(): Promise<Record<string, unknown>[]>;
      then: Promise<unknown>["then"];
    };
  };
  transaction<T>(fn: (tx: DrizzleQueryExecutor) => Promise<T>): Promise<T>;
}

export interface OrchSchemaTables {
  workspaceSandboxes: {
    userId: Column;
    workspaceUri: Column;
    label: Column;
    repoUrl: Column;
    sandboxId: Column;
    lastUsedAt: Column;
  };
  threads: {
    id: Column;
    userId: Column;
    title: Column;
    workspaceUri: Column;
    workspaceLabel: Column;
    modelId: Column;
    thinkingLevel: Column;
    lastPromptTokens: Column;
    summary: Column;
    summaryUpToSeq: Column;
    taskStatusJson: Column;
    createdAt: Column;
    updatedAt: Column;
  };
  runs: {
    id: Column;
    threadId: Column;
    userId: Column;
    status: Column;
    startedAt: Column;
    finishedAt: Column;
    errorMessage: Column;
  };
  timelineBlocks: {
    id: Column;
    threadId: Column;
    runId: Column;
    seq: Column;
    kind: Column;
    payloadJson: Column;
    startedAt: Column;
    finishedAt: Column;
    durationMs: Column;
  };
  llmMessages: {
    id: Column;
    threadId: Column;
    seq: Column;
    role: Column;
    messageJson: Column;
    createdAt: Column;
  };
  interactions: {
    id: Column;
    runId: Column;
    threadId: Column;
    userId: Column;
    kind: Column;
    toolCallId: Column;
    payloadJson: Column;
    status: Column;
    createdAt: Column;
    resolvedAt: Column;
  };
  toolPolicies: {
    id: Column;
    userId: Column;
    scope: Column;
    workspaceUri: Column;
    toolName: Column;
    pattern: Column;
    decision: Column;
    createdAt: Column;
  };
}

export interface DrizzleCoreOptions {
  db: DrizzleQueryExecutor;
  tables: OrchSchemaTables;
  encodeJson: (val: unknown) => unknown;
  lockThread?: (tx: DrizzleQueryExecutor, threadId: string) => Promise<void>;
}

export function createDrizzleOrchMethods(
  opts: DrizzleCoreOptions,
): Omit<OrchStorage, "init" | "close"> {
  const { db, tables: t, encodeJson, lockThread } = opts;

  const getActiveRunForThread = async (
    userId: string,
    threadId: string,
  ): Promise<RunInfoDto | null> => {
    const rows = await db
      .select()
      .from(t.runs)
      .where(
        and(
          eq(t.runs.userId, userId),
          eq(t.runs.threadId, threadId),
          inArray(t.runs.status, ACTIVE_RUN_STATUSES),
        ),
      )
      .orderBy(desc(t.runs.startedAt))
      .limit(1);
    const r = rows[0] as Parameters<typeof toRunInfo>[0] | undefined;
    return r ? toRunInfo(r) : null;
  };

  const getThread = async (
    userId: string,
    threadId: string,
  ): Promise<StoredThreadRecord | null> => {
    const rows = await db
      .select()
      .from(t.threads)
      .where(and(eq(t.threads.id, threadId), eq(t.threads.userId, userId)))
      .limit(1);
    const row = rows[0] as Parameters<typeof toThreadRecord>[0] | undefined;
    if (!row) return null;
    const activeRun = await getActiveRunForThread(userId, threadId);
    return toThreadRecord(row, activeRun);
  };

  return {
    async listWorkspaces(userId: string): Promise<StoredWorkspaceRecord[]> {
      const rows = await db
        .select()
        .from(t.workspaceSandboxes)
        .where(eq(t.workspaceSandboxes.userId, userId))
        .orderBy(desc(t.workspaceSandboxes.lastUsedAt));
      return rows.map((r) => toWorkspaceRecord(r as Parameters<typeof toWorkspaceRecord>[0]));
    },

    async getWorkspace(
      userId: string,
      workspaceUri: string,
    ): Promise<StoredWorkspaceRecord | null> {
      const rows = await db
        .select()
        .from(t.workspaceSandboxes)
        .where(
          and(
            eq(t.workspaceSandboxes.userId, userId),
            eq(t.workspaceSandboxes.workspaceUri, workspaceUri),
          ),
        )
        .limit(1);
      return rows[0]
        ? toWorkspaceRecord(rows[0] as Parameters<typeof toWorkspaceRecord>[0])
        : null;
    },

    async upsertWorkspace(input): Promise<StoredWorkspaceRecord> {
      const now = nowIso();
      const trimmedLabel = input.label.trim();
      const insertLabel = trimmedLabel || DEFAULT_WORKSPACE_LABEL;
      const setPatch: Record<string, unknown> = { lastUsedAt: now };
      if (trimmedLabel) setPatch.label = trimmedLabel;
      if (input.repoUrl !== undefined) setPatch.repoUrl = input.repoUrl;
      if (input.sandboxId !== undefined) setPatch.sandboxId = input.sandboxId;

      const rows = await db
        .insert(t.workspaceSandboxes)
        .values({
          userId: input.userId,
          workspaceUri: input.workspaceUri,
          label: insertLabel,
          repoUrl: input.repoUrl ?? null,
          sandboxId: input.sandboxId ?? null,
          lastUsedAt: now,
        })
        .onConflictDoUpdate({
          target: [t.workspaceSandboxes.userId, t.workspaceSandboxes.workspaceUri],
          set: setPatch,
        })
        .returning();

      return toWorkspaceRecord(rows[0] as Parameters<typeof toWorkspaceRecord>[0]);
    },

    async setWorkspaceSandboxId(
      userId: string,
      workspaceUri: string,
      sandboxId: string,
    ): Promise<boolean> {
      const now = nowIso();
      if (workspaceUri === CLOUD_DEFAULT_WORKSPACE || workspaceUri === LOCAL_DEFAULT_WORKSPACE) {
        await db
          .insert(t.workspaceSandboxes)
          .values({
            userId,
            workspaceUri,
            label: DEFAULT_WORKSPACE_LABEL,
            repoUrl: null,
            sandboxId,
            lastUsedAt: now,
          })
          .onConflictDoUpdate({
            target: [t.workspaceSandboxes.userId, t.workspaceSandboxes.workspaceUri],
            set: { sandboxId, lastUsedAt: now },
          });
        return true;
      }
      const updated = await db
        .update(t.workspaceSandboxes)
        .set({ sandboxId, lastUsedAt: now })
        .where(
          and(
            eq(t.workspaceSandboxes.userId, userId),
            eq(t.workspaceSandboxes.workspaceUri, workspaceUri),
          ),
        )
        .returning();
      return updated.length > 0;
    },

    async deleteWorkspace(userId: string, workspaceUri: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const deleted = await tx
          .delete(t.workspaceSandboxes)
          .where(
            and(
              eq(t.workspaceSandboxes.userId, userId),
              eq(t.workspaceSandboxes.workspaceUri, workspaceUri),
            ),
          )
          .returning();

        const threadRows = await tx
          .select({ id: t.threads.id })
          .from(t.threads)
          .where(and(eq(t.threads.userId, userId), eq(t.threads.workspaceUri, workspaceUri)));
        const threadIds = threadRows.map((r) => (r as { id: string }).id);

        if (deleted.length === 0 && threadIds.length === 0) {
          return false;
        }

        if (threadIds.length > 0) {
          // Explicit cascade deletes for drivers/schemas without ON DELETE CASCADE enforcement
          await tx.delete(t.interactions).where(inArray(t.interactions.threadId, threadIds));
          await tx.delete(t.llmMessages).where(inArray(t.llmMessages.threadId, threadIds));
          await tx.delete(t.timelineBlocks).where(inArray(t.timelineBlocks.threadId, threadIds));
          await tx.delete(t.runs).where(inArray(t.runs.threadId, threadIds));
          await tx
            .delete(t.threads)
            .where(and(eq(t.threads.userId, userId), inArray(t.threads.id, threadIds)));
        }

        await tx
          .delete(t.toolPolicies)
          .where(
            and(
              eq(t.toolPolicies.userId, userId),
              eq(t.toolPolicies.scope, "workspace"),
              eq(t.toolPolicies.workspaceUri, workspaceUri),
            ),
          );

        return true;
      });
    },

    async listThreads(userId: string): Promise<StoredThreadRecord[]> {
      const [threadRows, activeRunRows] = await Promise.all([
        db
          .select()
          .from(t.threads)
          .where(eq(t.threads.userId, userId))
          .orderBy(desc(t.threads.updatedAt)),
        db
          .select()
          .from(t.runs)
          .where(and(eq(t.runs.userId, userId), inArray(t.runs.status, ACTIVE_RUN_STATUSES)))
          .orderBy(asc(t.runs.startedAt)),
      ]);

      const activeByThread = new Map<string, RunInfoDto>();
      for (const r of activeRunRows) {
        const run = toRunInfo(r as Parameters<typeof toRunInfo>[0]);
        activeByThread.set(run.threadId, run);
      }

      return threadRows.map((row) => {
        const rec = row as Parameters<typeof toThreadRecord>[0];
        return toThreadRecord(rec, activeByThread.get(rec.id) ?? null);
      });
    },

    getThread,

    async createThread(input): Promise<StoredThreadRecord> {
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
        taskStatusJson: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(t.threads).values(row);
      return toThreadRecord(row, null);
    },

    async updateThread(userId, threadId, patch): Promise<StoredThreadRecord | null> {
      const updatedAt = patch.updatedAt ?? nowIso();
      const { taskStatus, ...restPatch } = patch;
      const setValues: Record<string, unknown> = { ...restPatch, updatedAt };
      if (taskStatus !== undefined) {
        setValues.taskStatusJson = taskStatus ? encodeJson(taskStatus) : null;
      }
      const rows = await db
        .update(t.threads)
        .set(setValues)
        .where(and(eq(t.threads.id, threadId), eq(t.threads.userId, userId)))
        .returning();
      const row = rows[0] as Parameters<typeof toThreadRecord>[0] | undefined;
      if (!row) return null;
      const activeRun = await getActiveRunForThread(userId, threadId);
      return toThreadRecord(row, activeRun);
    },

    async deleteThread(userId: string, threadId: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const deleted = await tx
          .delete(t.threads)
          .where(and(eq(t.threads.id, threadId), eq(t.threads.userId, userId)))
          .returning();
        if (deleted.length === 0) return false;
        // Explicit cascade deletes for drivers/schemas without ON DELETE CASCADE enforcement
        await tx.delete(t.interactions).where(eq(t.interactions.threadId, threadId));
        await tx.delete(t.llmMessages).where(eq(t.llmMessages.threadId, threadId));
        await tx.delete(t.timelineBlocks).where(eq(t.timelineBlocks.threadId, threadId));
        await tx.delete(t.runs).where(eq(t.runs.threadId, threadId));
        return true;
      });
    },

    async createRun(input): Promise<RunInfoDto> {
      const startedAt = nowIso();
      await db.insert(t.runs).values({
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
    },

    async getRun(userId: string, runId: string): Promise<RunInfoDto | null> {
      const rows = await db
        .select()
        .from(t.runs)
        .where(and(eq(t.runs.id, runId), eq(t.runs.userId, userId)))
        .limit(1);
      const r = rows[0] as Parameters<typeof toRunInfo>[0] | undefined;
      return r ? toRunInfo(r) : null;
    },

    getActiveRunForThread,

    async updateRunStatus(runId, status, patch): Promise<RunInfoDto | null> {
      const rows = await db
        .update(t.runs)
        .set({
          status,
          ...(patch?.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
          ...(patch?.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
        })
        .where(eq(t.runs.id, runId))
        .returning();
      const r = rows[0] as Parameters<typeof toRunInfo>[0] | undefined;
      return r ? toRunInfo(r) : null;
    },

    async reconcileStaleRunsAndInteractions(errorMessage: string): Promise<void> {
      const nowMs = Date.now();
      const resolvedAt = new Date(nowMs).toISOString();
      await db.transaction(async (tx) => {
        await tx
          .update(t.runs)
          .set({ status: "failed", finishedAt: resolvedAt, errorMessage })
          .where(inArray(t.runs.status, ACTIVE_RUN_STATUSES));

        const openBlockRows = await tx
          .select()
          .from(t.timelineBlocks)
          .where(inArray(t.timelineBlocks.kind, ["compaction", "worked", "response"]));
        for (const r of openBlockRows) {
          if (r.finishedAt !== null) continue;
          const parsed = parseBlockJson(r.payloadJson);
          const durationMs = Math.max(0, nowMs - parsed.startedAt);
          let closed: TimelineBlockDto;
          if (parsed.kind === "compaction") {
            closed = { ...parsed, status: "failed", finishedAt: nowMs, durationMs };
          } else if (parsed.kind === "worked") {
            const items = parsed.items.map((item) => {
              if (item.type === "thought" && item.finishedAt == null) {
                return {
                  ...item,
                  finishedAt: nowMs,
                  durationMs: Math.max(0, nowMs - item.startedAt),
                };
              }
              if (
                item.type === "tool_call" &&
                (item.status === "running" || item.status === "waiting_approval")
              ) {
                return {
                  ...item,
                  status: "error" as const,
                  isError: true,
                  result: { error: errorMessage },
                };
              }
              return item;
            });
            closed = { ...parsed, items, finishedAt: nowMs, durationMs };
          } else {
            closed = { ...parsed, finishedAt: nowMs, durationMs };
          }
          await tx
            .update(t.timelineBlocks)
            .set({
              payloadJson: encodeJson(closed),
              finishedAt: resolvedAt,
              durationMs,
            })
            .where(eq(t.timelineBlocks.id, r.id as string));
        }

        const pendingRows = await tx
          .select()
          .from(t.interactions)
          .where(eq(t.interactions.status, "pending"));
        for (const r of pendingRows) {
          const parsed = parseJsonValue<InteractionDto>(r.payloadJson);
          const expired: InteractionDto = { ...parsed, status: "expired", resolvedAt };
          await tx
            .update(t.interactions)
            .set({ status: "expired", payloadJson: encodeJson(expired), resolvedAt })
            .where(eq(t.interactions.id, r.id as string));
        }
      });
    },

    async listBlocks(threadId: string): Promise<TimelineBlockDto[]> {
      const rows = await db
        .select()
        .from(t.timelineBlocks)
        .where(eq(t.timelineBlocks.threadId, threadId))
        .orderBy(asc(t.timelineBlocks.seq));
      return rows.map((r) => parseBlockJson(r.payloadJson));
    },

    async insertBlock(block: NewTimelineBlockInput): Promise<TimelineBlockDto> {
      return db.transaction(async (tx) => {
        await lockThread?.(tx, block.threadId);
        const rows = await tx
          .select({ maxSeq: sql<number>`COALESCE(MAX(${t.timelineBlocks.seq}), 0)` })
          .from(t.timelineBlocks)
          .where(eq(t.timelineBlocks.threadId, block.threadId));
        const nextSeq = Number(rows[0]?.maxSeq ?? 0) + 1;
        const fullBlock = { ...block, seq: nextSeq } as TimelineBlockDto;
        await tx.insert(t.timelineBlocks).values(buildBlockRowData(fullBlock, encodeJson));
        return fullBlock;
      });
    },

    async updateBlock(block: TimelineBlockDto): Promise<void> {
      const row = buildBlockRowData(block, encodeJson);
      await db
        .update(t.timelineBlocks)
        .set({
          payloadJson: row.payloadJson,
          finishedAt: row.finishedAt,
          durationMs: row.durationMs,
        })
        .where(eq(t.timelineBlocks.id, block.id));
    },

    async listLlmMessages(threadId: string, afterSeq = 0): Promise<StoredLlmMessage[]> {
      const rows = await db
        .select()
        .from(t.llmMessages)
        .where(and(eq(t.llmMessages.threadId, threadId), gt(t.llmMessages.seq, afterSeq)))
        .orderBy(asc(t.llmMessages.seq));
      return rows.map((r) => toLlmMessage(r as Parameters<typeof toLlmMessage>[0]));
    },

    async appendLlmMessage(msg: Omit<StoredLlmMessage, "seq">): Promise<StoredLlmMessage> {
      return db.transaction(async (tx) => {
        await lockThread?.(tx, msg.threadId);
        const rows = await tx
          .select({ maxSeq: sql<number>`COALESCE(MAX(${t.llmMessages.seq}), 0)` })
          .from(t.llmMessages)
          .where(eq(t.llmMessages.threadId, msg.threadId));
        const seq = Number(rows[0]?.maxSeq ?? 0) + 1;
        await tx.insert(t.llmMessages).values({
          id: msg.id,
          threadId: msg.threadId,
          seq,
          role: msg.role,
          messageJson: encodeJson(msg.messageJson),
          createdAt: msg.createdAt,
        });
        return { ...msg, seq };
      });
    },

    async createInteraction(input): Promise<InteractionDto> {
      await db
        .insert(t.interactions)
        .values(buildInteractionRowData(input.userId, input.interaction, encodeJson));
      return input.interaction;
    },

    async getInteraction(
      interactionId: string,
    ): Promise<(InteractionDto & { userId: string }) | null> {
      const rows = await db
        .select()
        .from(t.interactions)
        .where(eq(t.interactions.id, interactionId))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      const parsed = parseJsonValue<InteractionDto>(r.payloadJson);
      return { ...parsed, userId: r.userId as string };
    },

    async listPendingInteractions(userId: string, threadId: string): Promise<InteractionDto[]> {
      const rows = await db
        .select()
        .from(t.interactions)
        .where(
          and(
            eq(t.interactions.userId, userId),
            eq(t.interactions.threadId, threadId),
            eq(t.interactions.status, "pending"),
          ),
        )
        .orderBy(asc(t.interactions.createdAt));
      return rows.map((r) => parseJsonValue<InteractionDto>(r.payloadJson));
    },

    async resolveInteraction(
      interactionId: string,
      resolution: { decision?: ApprovalDecision; answer?: string },
    ): Promise<(InteractionDto & { userId: string }) | null> {
      return db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(t.interactions)
          .where(and(eq(t.interactions.id, interactionId), eq(t.interactions.status, "pending")))
          .limit(1);
        const r = rows[0];
        if (!r) return null;
        const resolvedAt = nowIso();
        const base = parseJsonValue<InteractionDto>(r.payloadJson);
        const updated = applyInteractionResolution(base, resolution, resolvedAt);

        const updatedRows = await tx
          .update(t.interactions)
          .set({
            status: "resolved",
            payloadJson: encodeJson(updated),
            resolvedAt,
          })
          .where(and(eq(t.interactions.id, interactionId), eq(t.interactions.status, "pending")))
          .returning();

        if (updatedRows.length === 0) return null;
        return { ...updated, userId: r.userId as string };
      });
    },

    async expirePendingInteractionsForRun(
      runId: string,
    ): Promise<Array<InteractionDto & { userId: string }>> {
      return db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(t.interactions)
          .where(and(eq(t.interactions.runId, runId), eq(t.interactions.status, "pending")));
        if (rows.length === 0) return [];
        const resolvedAt = nowIso();
        const expiredList: Array<InteractionDto & { userId: string }> = [];
        for (const r of rows) {
          const parsed = parseJsonValue<InteractionDto>(r.payloadJson);
          const expired: InteractionDto = { ...parsed, status: "expired", resolvedAt };
          const updated = await tx
            .update(t.interactions)
            .set({ status: "expired", payloadJson: encodeJson(expired), resolvedAt })
            .where(and(eq(t.interactions.id, r.id as string), eq(t.interactions.status, "pending")))
            .returning();
          if (updated.length > 0) {
            expiredList.push({ ...expired, userId: r.userId as string });
          }
        }
        return expiredList;
      });
    },

    async listToolPolicies(userId: string): Promise<ToolPolicyDto[]> {
      const rows = await db
        .select()
        .from(t.toolPolicies)
        .where(eq(t.toolPolicies.userId, userId))
        .orderBy(desc(t.toolPolicies.createdAt));
      return rows.map((r) => toToolPolicyDto(r as Parameters<typeof toToolPolicyDto>[0]));
    },

    async createToolPolicy(input): Promise<ToolPolicyDto> {
      const existingRows = await db
        .select()
        .from(t.toolPolicies)
        .where(
          and(
            eq(t.toolPolicies.userId, input.userId),
            eq(t.toolPolicies.scope, input.scope),
            eq(t.toolPolicies.toolName, "run_command"),
            eq(t.toolPolicies.pattern, input.pattern),
          ),
        );
      const duplicate = existingRows.find(
        (r) => (r.workspaceUri ?? null) === (input.workspaceUri ?? null),
      );
      if (duplicate) {
        return toToolPolicyDto(duplicate as Parameters<typeof toToolPolicyDto>[0]);
      }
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
      await db.insert(t.toolPolicies).values(row);
      return toToolPolicyDto(row);
    },

    async deleteToolPolicy(userId: string, id: string): Promise<boolean> {
      const deleted = await db
        .delete(t.toolPolicies)
        .where(and(eq(t.toolPolicies.id, id), eq(t.toolPolicies.userId, userId)))
        .returning();
      return deleted.length > 0;
    },

    async hasMatchingCommandPolicy(
      userId: string,
      workspaceUri: string,
      command: string,
    ): Promise<boolean> {
      const rows = await db
        .select()
        .from(t.toolPolicies)
        .where(and(eq(t.toolPolicies.userId, userId), eq(t.toolPolicies.toolName, "run_command")));
      return matchesCommandPolicy(
        rows as Array<{
          scope: string;
          workspaceUri: string | null;
          pattern: string;
          decision: string;
        }>,
        workspaceUri,
        command,
      );
    },
  };
}
