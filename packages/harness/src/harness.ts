import type { ExecutionDriver } from "@orch/exec";
import {
  COMPACTION_THRESHOLD_PCT,
  COMPACTION_THRESHOLD_RATIO,
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  DEFAULT_WORKSPACE_LABEL,
  MAX_ATTACHMENT_COUNT,
  OrchError,
  createWorkspacePathNormalizer,
  findModelDefinition,
  inferToolDisplay,
  isValidModelId,
  type ApprovalDecision,
  type AttachmentInputDto,
  type InteractionDto,
  type RunInfoDto,
  type SendPromptRequestDto,
  type SteerRunRequestDto,
  type ThinkingLevel,
  type ThreadSnapshotResponseDto,
  type ThreadStatusDto,
  type ThreadSummaryDto,
  type TimelineBlockDto,
  type WorkedItemDto,
} from "@orch/protocol";
import {
  toThreadSummaryDto,
  type OrchStorage,
  type StoredLlmMessage,
  type StoredThreadRecord,
} from "@orch/storage";
import { randomUUID } from "node:crypto";
import type OpenAI from "openai";
import type {
  ChatCompletionContentPart,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import type { UserEventHub } from "./events.ts";
import {
  AskUserParamsSchema,
  RunCommandParamsSchema,
  UpdateStatusParamsSchema,
  WebSearchToolParamsSchema,
  appendMultimodalFollowup,
  applyStatusUpdate,
  buildCoreToolDefinitions,
  executeDirectExecutionTool,
  normalizeComposioToolsForOpenAi,
  parseToolCallArguments,
  type HarnessGatewayClient,
} from "./tools.ts";
import {
  authHeaders,
  compactMessagesWithUtilityModel,
  generateThreadTitle,
  getOpenAiClient,
  type LlmEndpointConfig,
} from "./utility-ai.ts";

const CHECKPOINT_FLUSH_MS = 750;
const MAX_MAIN_STEPS = 40;
const MAX_STEER_QUEUE = 10;
const UNSAFE_PREFIX_COMMANDS = new Set([
  "node",
  "python",
  "python3",
  "ruby",
  "perl",
  "bash",
  "sh",
  "zsh",
  "pwsh",
  "powershell",
  "env",
  "eval",
  "exec",
  "xargs",
  "sudo",
  "curl",
  "wget",
  "npm",
  "pnpm",
  "yarn",
  "bun",
]);
const SHELL_META_RE = /[;|&`\n\r<>\\$()]/;

const BASE_SYSTEM_PROMPT = `You are Orch, an expert AI software engineering assistant.
Work carefully inside the active workspace, inspect relevant files before editing, use run_command (e.g. rg/grep/find) to search across files, verify changes with relevant commands when appropriate, use update_status when working on multi-step tasks (and clear it when finished or no longer needed), and communicate concisely.`;

type StreamingParamsWithReasoning = ChatCompletionCreateParamsStreaming & {
  reasoning_effort?: ThinkingLevel;
};

export interface OrchHarnessDeps {
  storage: OrchStorage;
  events: UserEventHub;
  defaultWorkspaceUri: string;
  resolveExecutionDriver: (input: {
    userId: string;
    workspaceUri: string;
  }) => Promise<ExecutionDriver>;
  resolveMainLlmEndpoint: () => Promise<LlmEndpointConfig>;
  resolveUtilityLlmEndpoint: () => Promise<LlmEndpointConfig>;
  gateway: HarnessGatewayClient;
  checkBudgetBeforeRun?: (userId: string) => Promise<void>;
  onTurnUsage?: (
    userId: string,
    threadId: string,
    usage: { promptTokens: number; completionTokens: number },
    modelId: string,
  ) => Promise<void>;
  onInteractionCreated?: (
    userId: string,
    thread: StoredThreadRecord,
    interaction: InteractionDto,
  ) => Promise<void>;
  onInteractionResolved?: (userId: string, interaction: InteractionDto) => Promise<void>;
  onRunFinished?: (
    userId: string,
    thread: StoredThreadRecord,
    run: RunInfoDto,
  ) => Promise<void>;
  onStatusUpdated?: (
    userId: string,
    thread: StoredThreadRecord,
    status: ThreadStatusDto | null,
  ) => Promise<void>;
  onError?: (err: unknown, context: string) => void;
}

interface PendingWaiter {
  resolve: (resolution: { decision?: ApprovalDecision; answer?: string }) => void;
  reject: (err: Error) => void;
}

interface ActiveRunState {
  run: RunInfoDto;
  userId: string;
  threadId: string;
  workspaceUri: string;
  abortController: AbortController;
  steerQueue: Array<{ text: string; attachments: AttachmentInputDto[] }>;
  liveBlocks: Map<string, TimelineBlockDto>;
  interactionWaiters: Map<string, PendingWaiter>;
  lastFlushAt: number;
  flushTimer: NodeJS.Timeout | null;
  flushChain: Promise<void>;
  closing: boolean;
  runPromise: Promise<void>;
}

function toUserOpenAiMessage(
  text: string,
  attachments: AttachmentInputDto[],
  allowVision: boolean,
): ChatCompletionMessageParam {
  const imageAtts = allowVision
    ? attachments.filter((a) => a.mime.startsWith("image/") && a.dataUrl.startsWith("data:"))
    : [];
  if (imageAtts.length === 0) {
    return { role: "user", content: text };
  }
  const parts: ChatCompletionContentPart[] = [];
  if (text.trim()) {
    parts.push({ type: "text", text });
  }
  for (const img of imageAtts) {
    parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
  }
  return { role: "user", content: parts };
}

function extractCommandPrefixPattern(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) return "*";
  if (SHELL_META_RE.test(trimmed)) return trimmed;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "*";
  const bin = tokens[0]!.toLowerCase();
  if (UNSAFE_PREFIX_COMMANDS.has(bin)) return trimmed;
  if (tokens.length === 1) return tokens[0]!;
  return `${tokens[0]} ${tokens[1]}*`;
}

export class OrchHarness {
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly activeRunByThread = new Map<string, ActiveRunState>();
  private readonly startingThreads = new Set<string>();

  constructor(readonly deps: OrchHarnessDeps) {}

  async reconcileStaleState(): Promise<void> {
    await this.deps.storage.reconcileStaleRunsAndInteractions("Interrupted by server restart");
  }

  isWorkspaceActive(userId: string, workspaceUri: string): boolean {
    for (const run of this.activeRuns.values()) {
      if (
        run.userId === userId &&
        run.workspaceUri === workspaceUri &&
        run.run.status === "running"
      ) {
        return true;
      }
    }
    return false;
  }

  async getThreadSnapshot(userId: string, threadId: string): Promise<ThreadSnapshotResponseDto> {
    const thread = await this.deps.storage.getThread(userId, threadId);
    if (!thread) throw OrchError.notFound(`Thread not found: ${threadId}`);

    const [persistedBlocks, pendingInteractions] = await Promise.all([
      this.deps.storage.listBlocks(threadId),
      this.deps.storage.listPendingInteractions(userId, threadId),
    ]);

    const active = this.activeRunByThread.get(threadId) ?? null;
    const mergedMap = new Map<string, TimelineBlockDto>();
    for (const b of persistedBlocks) mergedMap.set(b.id, b);
    if (active) {
      for (const [id, live] of active.liveBlocks) {
        mergedMap.set(id, live);
      }
    }

    const blocks = Array.from(mergedMap.values()).sort((a, b) => a.seq - b.seq);
    const snapshotSeq = this.deps.events.currentSeq(userId);
    const activeRun =
      active?.run ??
      (thread.activeRunId
        ? await this.deps.storage.getActiveRunForThread(userId, threadId)
        : null);

    return {
      thread: toThreadSummaryDto(thread),
      activeRun,
      blocks,
      pendingInteractions,
      snapshotSeq,
    };
  }

  async createThread(
    userId: string,
    input: {
      workspaceUri?: string | null;
      workspaceLabel?: string | null;
      modelId?: string;
      thinkingLevel?: ThinkingLevel;
      title?: string;
    },
  ): Promise<ThreadSummaryDto> {
    const workspaceUri = input.workspaceUri?.trim() || this.deps.defaultWorkspaceUri;
    const existingWs = await this.deps.storage.getWorkspace(userId, workspaceUri);
    const workspaceLabel =
      input.workspaceLabel?.trim() || existingWs?.label || DEFAULT_WORKSPACE_LABEL;

    await this.deps.storage.upsertWorkspace({
      userId,
      workspaceUri,
      label: workspaceLabel,
    });

    const modelId = input.modelId ?? DEFAULT_MODEL_ID;
    if (!isValidModelId(modelId)) {
      throw OrchError.badRequest(`Unsupported model: ${modelId}`);
    }

    const created = await this.deps.storage.createThread({
      id: `thr_${randomUUID()}`,
      userId,
      title: input.title?.trim() || "New conversation",
      workspaceUri,
      workspaceLabel,
      modelId,
      thinkingLevel: input.thinkingLevel || DEFAULT_THINKING_LEVEL,
    });

    const summary = toThreadSummaryDto(created);
    this.deps.events.publishUser(userId, { type: "thread_created", thread: summary });
    return summary;
  }

  async deleteThread(userId: string, threadId: string): Promise<boolean> {
    const active = this.activeRunByThread.get(threadId);
    if (active && active.userId === userId) {
      await this.cancelRun(userId, active.run.id);
      await active.runPromise.catch(() => undefined);
    }
    const ok = await this.deps.storage.deleteThread(userId, threadId);
    if (ok) {
      this.deps.events.publishUser(userId, { type: "thread_deleted", threadId });
    }
    return ok;
  }

  async cancelRunsForWorkspace(userId: string, workspaceUri: string): Promise<void> {
    const matching = Array.from(this.activeRuns.values()).filter(
      (state) => state.userId === userId && state.workspaceUri === workspaceUri,
    );
    if (matching.length === 0) return;
    await Promise.allSettled(matching.map((state) => this.cancelRun(userId, state.run.id)));
    await Promise.allSettled(matching.map((state) => state.runPromise));
  }

  async startRun(
    userId: string,
    threadId: string,
    req: SendPromptRequestDto,
  ): Promise<{ run: RunInfoDto; userBlock: TimelineBlockDto }> {
    if (this.activeRunByThread.has(threadId) || this.startingThreads.has(threadId)) {
      throw OrchError.conflict("A run is already active on this thread; use steer instead.");
    }
    this.startingThreads.add(threadId);
    let createdRunId: string | null = null;

    try {
      const thread = await this.deps.storage.getThread(userId, threadId);
      if (!thread) throw OrchError.notFound(`Thread not found: ${threadId}`);

      await this.deps.checkBudgetBeforeRun?.(userId);

      const nextModelId = req.modelId ?? thread.modelId;
      if (!isValidModelId(nextModelId)) {
        throw OrchError.badRequest(`Unsupported model: ${nextModelId}`);
      }
      const nextThinking = req.thinkingLevel || thread.thinkingLevel || DEFAULT_THINKING_LEVEL;
      if (nextModelId !== thread.modelId || nextThinking !== thread.thinkingLevel) {
        await this.deps.storage.updateThread(userId, threadId, {
          modelId: nextModelId,
          thinkingLevel: nextThinking,
        });
      }

      const run = await this.deps.storage.createRun({
        id: `run_${randomUUID()}`,
        threadId,
        userId,
      });
      createdRunId = run.id;

      const now = Date.now();
      const userBlock = await this.deps.storage.insertBlock({
        kind: "user",
        id: `blk_${randomUUID()}`,
        threadId,
        runId: run.id,
        text: req.text,
        ...(req.attachments.length > 0 ? { attachments: req.attachments } : {}),
        startedAt: now,
        finishedAt: now,
        durationMs: 0,
      });

      const modelDef = findModelDefinition(nextModelId);
      await this.deps.storage.appendLlmMessage({
        id: `msg_${randomUUID()}`,
        threadId,
        role: "user",
        messageJson: toUserOpenAiMessage(req.text, req.attachments, modelDef.vision),
        createdAt: new Date(now).toISOString(),
      });

      const updatedThread = (await this.deps.storage.updateThread(userId, threadId, {
        updatedAt: new Date(now).toISOString(),
      }))!;
      this.deps.events.publishUser(userId, { type: "run_started", threadId, run });
      this.deps.events.publishUser(userId, { type: "block_started", threadId, block: userBlock });
      this.deps.events.publishUser(userId, { type: "block_finished", threadId, block: userBlock });
      this.deps.events.publishUser(userId, {
        type: "thread_updated",
        thread: toThreadSummaryDto(updatedThread),
      });

      const state: ActiveRunState = {
        run,
        userId,
        threadId,
        workspaceUri: updatedThread.workspaceUri,
        abortController: new AbortController(),
        steerQueue: [],
        liveBlocks: new Map(),
        interactionWaiters: new Map(),
        lastFlushAt: 0,
        flushTimer: null,
        flushChain: Promise.resolve(),
        closing: false,
        runPromise: Promise.resolve(),
      };
      this.activeRuns.set(run.id, state);
      this.activeRunByThread.set(threadId, state);

      if (updatedThread.title === "New conversation" && req.text.trim()) {
        void this.autoGenerateTitle(userId, threadId, req.text, state.abortController.signal);
      }

      state.runPromise = this.executeRunLoop(state, updatedThread).catch((err) => {
        this.deps.onError?.(err, `run:${run.id}`);
      });

      return { run, userBlock };
    } catch (err) {
      if (createdRunId && !this.activeRuns.has(createdRunId)) {
        await this.deps.storage
          .updateRunStatus(createdRunId, "failed", {
            finishedAt: new Date().toISOString(),
            errorMessage: err instanceof Error ? err.message : "Failed to initialize run",
          })
          .catch(() => undefined);
      }
      throw err;
    } finally {
      this.startingThreads.delete(threadId);
    }
  }

  async steerThread(
    userId: string,
    threadId: string,
    req: SteerRunRequestDto,
  ): Promise<void> {
    const active = this.activeRunByThread.get(threadId);
    if (!active || active.userId !== userId) {
      throw OrchError.notFound("No active run on this thread to steer");
    }
    if (active.closing || active.abortController.signal.aborted) {
      throw OrchError.conflict("Run is finishing; start a new prompt instead.");
    }
    if (req.attachments.length > MAX_ATTACHMENT_COUNT) {
      throw OrchError.badRequest(`Too many attachments (max ${MAX_ATTACHMENT_COUNT})`);
    }
    if (active.steerQueue.length >= MAX_STEER_QUEUE) {
      throw OrchError.conflict("Too many queued steering messages on this run.");
    }
    active.steerQueue.push({ text: req.text, attachments: req.attachments });
  }

  async cancelRun(userId: string, runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active || active.userId !== userId) {
      const stored = await this.deps.storage.getRun(userId, runId);
      if (!stored) return false;
      if (stored.status === "running" || stored.status === "waiting_interaction") {
        await this.expireRunInteractions(userId, runId);
        const finished = await this.deps.storage.updateRunStatus(runId, "cancelled", {
          finishedAt: new Date().toISOString(),
        });
        if (finished) {
          this.deps.events.publishUser(userId, {
            type: "run_finished",
            threadId: stored.threadId,
            run: finished,
          });
        }
      }
      return true;
    }

    active.abortController.abort(new Error("Cancelled by user"));
    for (const waiter of active.interactionWaiters.values()) {
      waiter.reject(new Error("Run cancelled by user"));
    }
    active.interactionWaiters.clear();
    return true;
  }

  async respondInteraction(
    userId: string,
    interactionId: string,
    input: { decision?: ApprovalDecision; answer?: string },
  ): Promise<InteractionDto> {
    const existing = await this.deps.storage.getInteraction(interactionId);
    if (!existing || existing.userId !== userId) {
      throw OrchError.notFound(`Interaction not found: ${interactionId}`);
    }
    if (existing.status !== "pending") {
      return existing;
    }

    const thread = await this.deps.storage.getThread(userId, existing.threadId);
    if (!thread) throw OrchError.notFound(`Thread not found: ${existing.threadId}`);

    const resolved = await this.deps.storage.resolveInteraction(interactionId, input);
    if (!resolved) {
      const latest = await this.deps.storage.getInteraction(interactionId);
      if (!latest) throw OrchError.notFound(`Interaction not found: ${interactionId}`);
      return latest;
    }

    if (existing.kind === "approval" && input.decision) {
      if (input.decision === "always_allow_command") {
        await this.deps.storage.createToolPolicy({
          id: `pol_${randomUUID()}`,
          userId,
          scope: "workspace",
          workspaceUri: thread.workspaceUri,
          pattern: extractCommandPrefixPattern(existing.command),
        });
      } else if (input.decision === "always_allow_workspace") {
        await this.deps.storage.createToolPolicy({
          id: `pol_${randomUUID()}`,
          userId,
          scope: "workspace",
          workspaceUri: thread.workspaceUri,
          pattern: "*",
        });
      }
    }

    const { userId: _uid, ...dto } = resolved;

    this.deps.events.publishUser(userId, {
      type: "interaction_resolved",
      threadId: existing.threadId,
      interaction: dto,
    });
    void this.deps.onInteractionResolved?.(userId, dto).catch(() => undefined);

    const active = this.activeRuns.get(existing.runId);
    const waiter = active?.interactionWaiters.get(interactionId);
    if (waiter) {
      active!.interactionWaiters.delete(interactionId);
      waiter.resolve(input);
    }

    return dto;
  }

  async disposeAll(): Promise<void> {
    const pendingRuns: Promise<void>[] = [];
    for (const active of this.activeRuns.values()) {
      active.abortController.abort(new Error("Server shutting down"));
      for (const w of active.interactionWaiters.values()) {
        w.reject(new Error("Server shutting down"));
      }
      active.interactionWaiters.clear();
      pendingRuns.push(active.runPromise);
    }
    await Promise.allSettled(pendingRuns);
    this.activeRuns.clear();
    this.activeRunByThread.clear();
  }

  private async expireRunInteractions(userId: string, runId: string): Promise<void> {
    const expiredList = await this.deps.storage.expirePendingInteractionsForRun(runId);
    for (const item of expiredList) {
      const { userId: _uid, ...dto } = item;
      this.deps.events.publishUser(userId, {
        type: "interaction_resolved",
        threadId: dto.threadId,
        interaction: dto,
      });
      void this.deps.onInteractionResolved?.(userId, dto).catch(() => undefined);
    }
  }

  private async autoGenerateTitle(
    userId: string,
    threadId: string,
    userPrompt: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      if (signal.aborted) return;
      const endpoint = await this.deps.resolveUtilityLlmEndpoint();
      const title = await generateThreadTitle({
        endpoint,
        userPrompt,
        signal,
      });
      if (signal.aborted) return;
      const updated = await this.deps.storage.updateThread(userId, threadId, { title });
      if (updated) {
        this.deps.events.publishUser(userId, {
          type: "thread_updated",
          thread: toThreadSummaryDto(updated),
        });
      }
    } catch (err) {
      if (signal.aborted) return;
      this.deps.onError?.(err, `autoTitle:${threadId}`);
    }
  }

  private async executeRunLoop(state: ActiveRunState, thread: StoredThreadRecord): Promise<void> {
    const { userId, threadId, run } = state;
    const signal = state.abortController.signal;
    let currentThread = thread;
    let currentWorkedBlock: Extract<TimelineBlockDto, { kind: "worked" }> | null = null;
    let currentResponseBlock: Extract<TimelineBlockDto, { kind: "response" }> | null = null;
    let compactionSkippedAtLlmCount = -1;

    const cloneBlock = <T extends TimelineBlockDto>(block: T): T => structuredClone(block);

    const clearFlushTimer = () => {
      if (state.flushTimer) {
        clearTimeout(state.flushTimer);
        state.flushTimer = null;
      }
    };

    const flushBlock = (block: TimelineBlockDto, force = false): Promise<void> => {
      const snapshot = cloneBlock(block);
      state.liveBlocks.set(block.id, snapshot);
      const now = Date.now();
      if (!force && now - state.lastFlushAt < CHECKPOINT_FLUSH_MS) {
        if (!state.flushTimer) {
          const delayMs = Math.max(50, CHECKPOINT_FLUSH_MS - (now - state.lastFlushAt));
          state.flushTimer = setTimeout(() => {
            state.flushTimer = null;
            const latest = state.liveBlocks.get(block.id);
            if (!latest || state.closing) return;
            state.lastFlushAt = Date.now();
            const trailing = cloneBlock(latest);
            state.flushChain = state.flushChain
              .then(() => this.deps.storage.updateBlock(trailing))
              .catch((err) => {
                this.deps.onError?.(err, `flushBlock:${block.id}`);
              });
          }, delayMs);
          state.flushTimer.unref?.();
        }
        return Promise.resolve();
      }
      clearFlushTimer();
      state.lastFlushAt = now;
      state.flushChain = state.flushChain
        .then(() => this.deps.storage.updateBlock(snapshot))
        .catch((err) => {
          this.deps.onError?.(err, `flushBlock:${block.id}`);
        });
      return force ? state.flushChain : Promise.resolve();
    };

    const ensureWorkedBlock = async (): Promise<Extract<TimelineBlockDto, { kind: "worked" }>> => {
      if (currentResponseBlock) {
        await closeResponseBlock();
      }
      if (currentWorkedBlock) return currentWorkedBlock;
      const now = Date.now();
      await state.flushChain;
      const inserted = (await this.deps.storage.insertBlock({
        kind: "worked",
        id: `blk_${randomUUID()}`,
        threadId,
        runId: run.id,
        items: [],
        startedAt: now,
        finishedAt: null,
        durationMs: null,
      })) as Extract<TimelineBlockDto, { kind: "worked" }>;
      currentWorkedBlock = inserted;
      state.liveBlocks.set(inserted.id, cloneBlock(inserted));
      this.deps.events.publishUser(userId, {
        type: "block_started",
        threadId,
        block: cloneBlock(inserted),
      });
      return inserted;
    };

    const closeWorkedBlock = async () => {
      const prev = currentWorkedBlock;
      if (!prev) return;
      currentWorkedBlock = null;
      const now = Date.now();
      const finished = cloneBlock({
        ...prev,
        finishedAt: now,
        durationMs: Math.max(0, now - prev.startedAt),
      });
      await flushBlock(finished, true);
      this.deps.events.publishUser(userId, {
        type: "block_finished",
        threadId,
        block: cloneBlock(finished),
      });
    };

    const ensureResponseBlock = async (): Promise<Extract<TimelineBlockDto, { kind: "response" }>> => {
      if (currentWorkedBlock) {
        await closeWorkedBlock();
      }
      if (currentResponseBlock) return currentResponseBlock;
      const now = Date.now();
      await state.flushChain;
      const inserted = (await this.deps.storage.insertBlock({
        kind: "response",
        id: `blk_${randomUUID()}`,
        threadId,
        runId: run.id,
        text: "",
        startedAt: now,
        finishedAt: null,
        durationMs: null,
      })) as Extract<TimelineBlockDto, { kind: "response" }>;
      currentResponseBlock = inserted;
      state.liveBlocks.set(inserted.id, cloneBlock(inserted));
      this.deps.events.publishUser(userId, {
        type: "block_started",
        threadId,
        block: cloneBlock(inserted),
      });
      return inserted;
    };

    const closeResponseBlock = async () => {
      const prev = currentResponseBlock;
      if (!prev) return;
      currentResponseBlock = null;
      const now = Date.now();
      const finished = cloneBlock({
        ...prev,
        finishedAt: now,
        durationMs: Math.max(0, now - prev.startedAt),
      });
      await flushBlock(finished, true);
      this.deps.events.publishUser(userId, {
        type: "block_finished",
        threadId,
        block: cloneBlock(finished),
      });
    };

    const drainSteerQueue = async (allowVision: boolean) => {
      while (state.steerQueue.length > 0) {
        const steer = state.steerQueue.shift()!;
        await closeResponseBlock();
        await closeWorkedBlock();

        const now = Date.now();
        const userBlock = await this.deps.storage.insertBlock({
          kind: "user",
          id: `blk_${randomUUID()}`,
          threadId,
          runId: run.id,
          text: steer.text,
          ...(steer.attachments.length > 0 ? { attachments: steer.attachments } : {}),
          startedAt: now,
          finishedAt: now,
          durationMs: 0,
        });
        this.deps.events.publishUser(userId, { type: "block_started", threadId, block: userBlock });
        this.deps.events.publishUser(userId, { type: "block_finished", threadId, block: userBlock });

        await this.deps.storage.appendLlmMessage({
          id: `msg_${randomUUID()}`,
          threadId,
          role: "user",
          messageJson: toUserOpenAiMessage(steer.text, steer.attachments, allowVision),
          createdAt: new Date(now).toISOString(),
        });
      }
    };

    let finalStatus: RunInfoDto["status"] = "completed";
    let finalError: string | null = null;

    try {
      const modelDef = findModelDefinition(currentThread.modelId);
      const exec = await this.deps.resolveExecutionDriver({
        userId,
        workspaceUri: currentThread.workspaceUri,
      });
      const normalizeToolPath = createWorkspacePathNormalizer(exec.cwd);

      const connectedToolkits =
        (await this.deps.gateway
          .listConnectedToolkits?.(userId)
          .catch((err) => {
            this.deps.onError?.(err, `listConnectedToolkits:${userId}`);
            return [];
          })) ?? [];
      let composioMetaSessionId: string | null = null;
      let composioTools: ChatCompletionTool[] = [];
      try {
        const meta = await this.deps.gateway.getComposioMetaTools(userId, signal);
        composioMetaSessionId = meta.sessionId;
        composioTools = normalizeComposioToolsForOpenAi(meta.tools);
      } catch (err) {
        if (!signal.aborted) {
          this.deps.onError?.(err, `getComposioMetaTools:${userId}`);
        }
      }

      const allTools = [...buildCoreToolDefinitions(), ...composioTools];
      const composioToolNames = new Set(
        composioTools.map((t) => (t.type === "function" ? t.function.name : "")).filter(Boolean),
      );

      for (let step = 0; ; step++) {
        if (signal.aborted) {
          finalStatus = "cancelled";
          break;
        }
        const hadSteer = state.steerQueue.length > 0;
        if (step >= MAX_MAIN_STEPS && !hadSteer) break;

        await this.deps.checkBudgetBeforeRun?.(userId);
        await drainSteerQueue(modelDef.vision);

        currentThread = (await this.deps.storage.getThread(userId, threadId)) ?? currentThread;
        let llmRows = await this.deps.storage.listLlmMessages(
          threadId,
          currentThread.summaryUpToSeq,
        );

        if (
          currentThread.lastPromptTokens >= COMPACTION_THRESHOLD_RATIO * modelDef.contextWindow &&
          llmRows.length > compactionSkippedAtLlmCount
        ) {
          const compacted = await this.runCompaction(state, currentThread, modelDef.contextWindow);
          if (!compacted) {
            compactionSkippedAtLlmCount = llmRows.length;
          } else {
            currentThread = (await this.deps.storage.getThread(userId, threadId)) ?? currentThread;
            llmRows = await this.deps.storage.listLlmMessages(
              threadId,
              currentThread.summaryUpToSeq,
            );
            compactionSkippedAtLlmCount =
              currentThread.lastPromptTokens >= COMPACTION_THRESHOLD_RATIO * modelDef.contextWindow
                ? llmRows.length
                : -1;
          }
        }

        const integrationNote =
          connectedToolkits.length > 0
            ? `\nConnected user integrations available via Composio meta-tools: ${connectedToolkits.join(", ")}.`
            : "";
        const summaryNote = currentThread.summary
          ? `\n\n<compacted-session-summary>\n${currentThread.summary}\n</compacted-session-summary>`
          : "";

        const openAiMessages: ChatCompletionMessageParam[] = [
          {
            role: "system",
            content: `${BASE_SYSTEM_PROMPT}\nWorkspace path: ${exec.cwd}${integrationNote}${summaryNote}`,
          },
          ...llmRows.map((r) => r.messageJson as ChatCompletionMessageParam),
        ];

        const endpoint = await this.deps.resolveMainLlmEndpoint();
        const openai = getOpenAiClient(endpoint);

        let activeThoughtItem: Extract<WorkedItemDto, { type: "thought" }> | null = null;

        const closeActiveThought = async () => {
          const thought = activeThoughtItem;
          const worked = currentWorkedBlock;
          if (!thought || !worked) return;
          activeThoughtItem = null;
          const finishedAt = Date.now();
          const closed: Extract<WorkedItemDto, { type: "thought" }> = {
            ...thought,
            finishedAt,
            durationMs: Math.max(0, finishedAt - thought.startedAt),
          };
          const idx = worked.items.findIndex((i) => i.id === closed.id);
          if (idx >= 0) worked.items[idx] = closed;
          await flushBlock(worked, true);
          this.deps.events.publishUser(userId, {
            type: "worked_item_finished",
            threadId,
            runId: run.id,
            blockId: worked.id,
            item: structuredClone(closed),
          });
        };

        const streamParams: StreamingParamsWithReasoning = {
          model: currentThread.modelId,
          messages: openAiMessages,
          tools: allTools,
          max_tokens: modelDef.maxTokens,
          stream: true,
          stream_options: { include_usage: true },
          ...(modelDef.reasoning ? { reasoning_effort: currentThread.thinkingLevel } : {}),
        };
        const stream = await openai.chat.completions.create(streamParams, {
          signal,
          headers: authHeaders(endpoint),
        });

        let assistantContent = "";
        let usageReport: { prompt_tokens?: number; completion_tokens?: number } | null = null;
        type AccumulatedToolCall = {
          id: string;
          hasExplicitId: boolean;
          type: "function";
          function: { name: string; arguments: string };
        };
        const toolCalls: AccumulatedToolCall[] = [];
        const toolCallsByKey = new Map<string, AccumulatedToolCall>();

        for await (const chunk of stream as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>) {
          if (chunk.usage) {
            usageReport = chunk.usage;
          }

          const delta = chunk.choices?.[0]?.delta as
            | {
                content?: string | null;
                reasoning_content?: string | null;
                reasoning?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  type?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              }
            | undefined;
          if (!delta) continue;

          const reasoningDelta = delta.reasoning_content ?? delta.reasoning;
          if (typeof reasoningDelta === "string" && reasoningDelta.length > 0) {
            const worked = await ensureWorkedBlock();
            if (!activeThoughtItem) {
              activeThoughtItem = {
                type: "thought",
                id: `thm_${randomUUID()}`,
                text: reasoningDelta,
                startedAt: Date.now(),
                finishedAt: null,
                durationMs: null,
              };
              worked.items.push(activeThoughtItem);
              await flushBlock(worked, true);
              this.deps.events.publishUser(userId, {
                type: "worked_item_started",
                threadId,
                runId: run.id,
                blockId: worked.id,
                item: structuredClone(activeThoughtItem),
              });
            } else {
              activeThoughtItem.text += reasoningDelta;
              void flushBlock(worked, false);
              this.deps.events.publishUser(userId, {
                type: "worked_item_delta",
                threadId,
                runId: run.id,
                blockId: worked.id,
                itemId: activeThoughtItem.id,
                delta: reasoningDelta,
              });
            }
          }

          if (typeof delta.content === "string" && delta.content.length > 0) {
            await closeActiveThought();
            assistantContent += delta.content;
            const resp = await ensureResponseBlock();
            resp.text += delta.content;
            void flushBlock(resp, false);
            this.deps.events.publishUser(userId, {
              type: "block_delta",
              threadId,
              runId: run.id,
              blockId: resp.id,
              delta: delta.content,
            });
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tcDelta of delta.tool_calls) {
              const idxKey =
                typeof tcDelta.index === "number" && Number.isFinite(tcDelta.index)
                  ? String(tcDelta.index)
                  : tcDelta.id || String(toolCalls.length);
              let entry = toolCallsByKey.get(idxKey);
              if (!entry || (tcDelta.id && entry.hasExplicitId && tcDelta.id !== entry.id)) {
                entry = {
                  id: tcDelta.id || `call_${randomUUID()}`,
                  hasExplicitId: Boolean(tcDelta.id),
                  type: "function",
                  function: { name: "", arguments: "" },
                };
                toolCalls.push(entry);
                toolCallsByKey.set(idxKey, entry);
              } else if (tcDelta.id && !entry.hasExplicitId) {
                entry.id = tcDelta.id;
                entry.hasExplicitId = true;
              }
              if (tcDelta.function?.name) {
                if (!entry.function.name) {
                  entry.function.name = tcDelta.function.name;
                } else if (tcDelta.function.name !== entry.function.name) {
                  entry.function.name += tcDelta.function.name;
                }
              }
              if (typeof tcDelta.function?.arguments === "string") {
                entry.function.arguments += tcDelta.function.arguments;
              }
            }
          }
        }

        await closeActiveThought();

        if (usageReport) {
          const promptTokens = usageReport.prompt_tokens ?? 0;
          const completionTokens = usageReport.completion_tokens ?? 0;
          if (promptTokens > 0) {
            await this.deps.storage.updateThread(userId, threadId, {
              lastPromptTokens: promptTokens,
            });
            this.deps.events.publishUser(userId, {
              type: "usage_updated",
              threadId,
              promptTokens,
              contextWindow: modelDef.contextWindow,
            });
          }
          await this.deps.onTurnUsage
            ?.(userId, threadId, { promptTokens, completionTokens }, currentThread.modelId)
            .catch((err) => this.deps.onError?.(err, "onTurnUsage"));
        }

        const normalizedToolCalls = toolCalls.map(({ id, type, function: fn }) => ({
          id,
          type,
          function: fn,
        }));

        if (!assistantContent && normalizedToolCalls.length === 0) {
          if (state.steerQueue.length > 0 && !signal.aborted) continue;
          break;
        }

        const assistantMsg: ChatCompletionMessageParam = {
          role: "assistant",
          content: assistantContent || null,
          ...(normalizedToolCalls.length > 0 ? { tool_calls: normalizedToolCalls } : {}),
        };

        await this.deps.storage.appendLlmMessage({
          id: `msg_${randomUUID()}`,
          threadId,
          role: "assistant",
          messageJson: assistantMsg,
          createdAt: new Date().toISOString(),
        });

        if (normalizedToolCalls.length === 0) {
          await closeResponseBlock();
          await closeWorkedBlock();
          if (state.steerQueue.length > 0 && !signal.aborted) continue;
          break;
        }

        await closeResponseBlock();
        const worked = await ensureWorkedBlock();
        const multimodalFollowups: ChatCompletionContentPart[] = [];

        for (const tc of normalizedToolCalls) {
          const toolName = tc.function.name;
          const { args: parsedArgs, error: argsJsonError } = parseToolCallArguments(
            tc.function.arguments,
          );

          let toolItem: Extract<WorkedItemDto, { type: "tool_call" }> = {
            type: "tool_call",
            id: `tc_${randomUUID()}`,
            toolCallId: tc.id,
            toolName,
            args: parsedArgs,
            display: inferToolDisplay(toolName, parsedArgs, normalizeToolPath),
            status: "running",
            result: null,
            isError: false,
          };
          worked.items.push(toolItem);
          await flushBlock(worked, true);
          this.deps.events.publishUser(userId, {
            type: "worked_item_started",
            threadId,
            runId: run.id,
            blockId: worked.id,
            item: structuredClone(toolItem),
          });

          let toolResultPayload: unknown;
          let isError = false;
          let denied = false;

          try {
            if (argsJsonError) {
              throw new Error(argsJsonError);
            }
            if (toolName === "run_command") {
              const cmdArgs = RunCommandParamsSchema.parse(parsedArgs);
              const allowedByPolicy = await this.deps.storage.hasMatchingCommandPolicy(
                userId,
                currentThread.workspaceUri,
                cmdArgs.command,
              );
              let approved = allowedByPolicy;
              if (!approved) {
                toolItem = { ...toolItem, status: "waiting_approval" };
                const idx = worked.items.findIndex((i) => i.id === toolItem.id);
                if (idx >= 0) worked.items[idx] = toolItem;
                await flushBlock(worked, true);
                this.deps.events.publishUser(userId, {
                  type: "worked_item_started",
                  threadId,
                  runId: run.id,
                  blockId: worked.id,
                  item: structuredClone(toolItem),
                });

                const resolution = await this.waitForInteraction(state, currentThread, {
                  kind: "approval",
                  id: `int_${randomUUID()}`,
                  runId: run.id,
                  threadId,
                  toolCallId: tc.id,
                  toolName: "run_command",
                  command: cmdArgs.command,
                  cwd: cmdArgs.cwd || exec.cwd,
                  status: "pending",
                  createdAt: new Date().toISOString(),
                });
                approved = Boolean(resolution.decision && resolution.decision !== "deny");
              }

              if (!approved) {
                denied = true;
                toolResultPayload = { error: "Command execution denied by user." };
              } else {
                toolResultPayload = await exec.runCommand(cmdArgs.command, {
                  cwd: cmdArgs.cwd,
                });
              }
            } else if (toolName === "ask_user") {
              const qArgs = AskUserParamsSchema.parse(parsedArgs);
              const resolution = await this.waitForInteraction(state, currentThread, {
                kind: "question",
                id: `int_${randomUUID()}`,
                runId: run.id,
                threadId,
                toolCallId: tc.id,
                question: qArgs.question,
                options: qArgs.options ?? [],
                allowFreeText: qArgs.allowFreeText ?? true,
                status: "pending",
                createdAt: new Date().toISOString(),
              });
              toolResultPayload = { answer: resolution.answer ?? "" };
            } else if (toolName === "web_search") {
              toolResultPayload = await this.deps.gateway.webSearch(
                WebSearchToolParamsSchema.parse(parsedArgs),
                signal,
              );
            } else if (toolName === "update_status") {
              const statusArgs = UpdateStatusParamsSchema.parse(parsedArgs);
              const nextStatus = applyStatusUpdate(currentThread.taskStatus ?? null, statusArgs);
              const updatedThread = await this.deps.storage.updateThread(userId, threadId, {
                taskStatus: nextStatus,
              });
              if (updatedThread) {
                currentThread = updatedThread;
              } else {
                currentThread = { ...currentThread, taskStatus: nextStatus ?? undefined };
              }
              this.deps.events.publishUser(userId, {
                type: "status_updated",
                threadId,
                status: nextStatus,
              });
              void this.deps.onStatusUpdated
                ?.(userId, currentThread, nextStatus)
                .catch(() => undefined);
              toolResultPayload = { status: nextStatus };
            } else if (composioToolNames.has(toolName) && composioMetaSessionId) {
              toolResultPayload = await this.deps.gateway.executeComposioMetaTool(
                userId,
                {
                  sessionId: composioMetaSessionId,
                  toolName,
                  arguments: parsedArgs,
                },
                signal,
              );
            } else {
              const execRes = await executeDirectExecutionTool(
                exec,
                toolName,
                parsedArgs,
                modelDef.vision,
              );
              toolResultPayload = execRes.output;
              appendMultimodalFollowup(multimodalFollowups, execRes.imageAttachment);
            }
          } catch (err) {
            if (signal.aborted) throw err;
            isError = true;
            toolResultPayload = {
              error: err instanceof Error ? err.message : "Tool execution failed",
            };
          }

          toolItem = {
            ...toolItem,
            status: denied ? "denied" : isError ? "error" : "completed",
            result: toolResultPayload,
            isError,
          };
          const idx = worked.items.findIndex((i) => i.id === toolItem.id);
          if (idx >= 0) worked.items[idx] = toolItem;
          await flushBlock(worked, true);
          this.deps.events.publishUser(userId, {
            type: "worked_item_finished",
            threadId,
            runId: run.id,
            blockId: worked.id,
            item: structuredClone(toolItem),
          });

          await this.deps.storage.appendLlmMessage({
            id: `msg_${randomUUID()}`,
            threadId,
            role: "tool",
            messageJson: {
              role: "tool",
              tool_call_id: tc.id,
              content:
                typeof toolResultPayload === "string"
                  ? toolResultPayload
                  : JSON.stringify(toolResultPayload),
            },
            createdAt: new Date().toISOString(),
          });
        }

        if (multimodalFollowups.length > 0) {
          await this.deps.storage.appendLlmMessage({
            id: `msg_${randomUUID()}`,
            threadId,
            role: "user",
            messageJson: { role: "user", content: multimodalFollowups },
            createdAt: new Date().toISOString(),
          });
        }
      }
    } catch (err) {
      if (signal.aborted) {
        finalStatus = "cancelled";
      } else {
        finalStatus = "failed";
        finalError = err instanceof Error ? err.message : "Run failed";
        this.deps.onError?.(err, `run:${run.id}`);
      }
    } finally {
      state.closing = true;
      clearFlushTimer();
      await closeResponseBlock().catch(() => undefined);
      await closeWorkedBlock().catch(() => undefined);
      await state.flushChain.catch(() => undefined);
      await this.expireRunInteractions(userId, run.id).catch(() => undefined);

      const finishedRun = await this.deps.storage.updateRunStatus(run.id, finalStatus, {
        finishedAt: new Date().toISOString(),
        errorMessage: finalError,
      });
      this.activeRuns.delete(run.id);
      if (this.activeRunByThread.get(threadId)?.run.id === run.id) {
        this.activeRunByThread.delete(threadId);
      }

      if (finishedRun) {
        this.deps.events.publishUser(userId, {
          type: "run_finished",
          threadId,
          run: finishedRun,
        });
        const latestThread = await this.deps.storage.updateThread(userId, threadId, {
          updatedAt: new Date().toISOString(),
        });
        if (latestThread) {
          this.deps.events.publishUser(userId, {
            type: "thread_updated",
            thread: toThreadSummaryDto(latestThread),
          });
          await this.deps.onRunFinished
            ?.(userId, latestThread, finishedRun)
            .catch(() => undefined);
        }
      }
    }
  }

  private async waitForInteraction(
    state: ActiveRunState,
    thread: StoredThreadRecord,
    interaction: InteractionDto,
  ): Promise<{ decision?: ApprovalDecision; answer?: string }> {
    await this.deps.storage.createInteraction({ userId: state.userId, interaction });
    const updatedRun = await this.deps.storage.updateRunStatus(
      state.run.id,
      "waiting_interaction",
    );
    if (updatedRun) state.run = updatedRun;

    const latestThread =
      (await this.deps.storage.getThread(state.userId, state.threadId)) ?? thread;

    this.deps.events.publishUser(state.userId, {
      type: "interaction_required",
      threadId: state.threadId,
      interaction,
    });
    this.deps.events.publishUser(state.userId, {
      type: "thread_updated",
      thread: toThreadSummaryDto({
        ...latestThread,
        activeRunId: state.run.id,
        activeRunStatus: "waiting_interaction",
      }),
    });

    void this.deps.onInteractionCreated
      ?.(state.userId, latestThread, interaction)
      .catch(() => undefined);

    try {
      const resolution = await new Promise<{ decision?: ApprovalDecision; answer?: string }>(
        (resolve, reject) => {
          state.interactionWaiters.set(interaction.id, { resolve, reject });
        },
      );
      return resolution;
    } finally {
      if (!state.abortController.signal.aborted) {
        const resumedRun = await this.deps.storage.updateRunStatus(state.run.id, "running");
        if (resumedRun) state.run = resumedRun;
        const resumedThread =
          (await this.deps.storage.getThread(state.userId, state.threadId)) ?? latestThread;
        this.deps.events.publishUser(state.userId, {
          type: "thread_updated",
          thread: toThreadSummaryDto({
            ...resumedThread,
            activeRunId: state.run.id,
            activeRunStatus: resumedRun?.status ?? "running",
          }),
        });
      }
    }
  }

  private async runCompaction(
    state: ActiveRunState,
    thread: StoredThreadRecord,
    contextWindow: number,
  ): Promise<boolean> {
    const startedAt = Date.now();
    await state.flushChain;
    const rows = await this.deps.storage.listLlmMessages(thread.id, thread.summaryUpToSeq);
    let splitIdx = rows.length - 4;
    const isAttachedImageAfterTool = (row: StoredLlmMessage, prev?: StoredLlmMessage) =>
      row.role === "user" &&
      prev?.role === "tool" &&
      Array.isArray((row.messageJson as { content?: unknown })?.content);
    while (
      splitIdx > 0 &&
      (rows[splitIdx]!.role === "tool" ||
        isAttachedImageAfterTool(rows[splitIdx]!, rows[splitIdx - 1]))
    ) {
      splitIdx -= 1;
    }

    if (splitIdx <= 0) {
      return false;
    }

    let block = (await this.deps.storage.insertBlock({
      kind: "compaction",
      id: `blk_${randomUUID()}`,
      threadId: thread.id,
      runId: state.run.id,
      status: "running",
      tokensBefore: thread.lastPromptTokens,
      tokensAfter: null,
      contextWindow,
      thresholdPct: COMPACTION_THRESHOLD_PCT,
      summary: null,
      startedAt,
      finishedAt: null,
      durationMs: null,
    })) as Extract<TimelineBlockDto, { kind: "compaction" }>;
    state.liveBlocks.set(block.id, structuredClone(block));
    this.deps.events.publishUser(state.userId, {
      type: "compaction_started",
      threadId: thread.id,
      block: structuredClone(block),
    });

    try {
      const toCompact = rows.slice(0, splitIdx);
      const keptMessages = rows
        .slice(splitIdx)
        .map((r) => r.messageJson as ChatCompletionMessageParam);
      const compactedUpToSeq = toCompact[toCompact.length - 1]!.seq;
      const endpoint = await this.deps.resolveUtilityLlmEndpoint();
      const { summary, estimatedTokensAfter } = await compactMessagesWithUtilityModel({
        endpoint,
        previousSummary: thread.summary,
        messagesToCompact: toCompact.map((r) => r.messageJson as ChatCompletionMessageParam),
        keptMessages,
        signal: state.abortController.signal,
      });

      await this.deps.storage.updateThread(state.userId, thread.id, {
        summary,
        summaryUpToSeq: compactedUpToSeq,
        lastPromptTokens: estimatedTokensAfter,
      });

      const finishedAt = Date.now();
      block = {
        ...block,
        status: "completed",
        tokensAfter: estimatedTokensAfter,
        summary,
        finishedAt,
        durationMs: Math.max(0, finishedAt - startedAt),
      };
      state.liveBlocks.set(block.id, structuredClone(block));
      await this.deps.storage.updateBlock(block);
      this.deps.events.publishUser(state.userId, {
        type: "compaction_finished",
        threadId: thread.id,
        block: structuredClone(block),
      });
      this.deps.events.publishUser(state.userId, {
        type: "usage_updated",
        threadId: thread.id,
        promptTokens: estimatedTokensAfter,
        contextWindow,
      });
      return true;
    } catch (err) {
      const finishedAt = Date.now();
      block = {
        ...block,
        status: "failed",
        finishedAt,
        durationMs: Math.max(0, finishedAt - startedAt),
      };
      state.liveBlocks.set(block.id, structuredClone(block));
      await this.deps.storage.updateBlock(block).catch(() => undefined);
      this.deps.events.publishUser(state.userId, {
        type: "compaction_finished",
        threadId: thread.id,
        block: structuredClone(block),
      });
      this.deps.onError?.(err, `compaction:${thread.id}`);
      return false;
    }
  }
}
