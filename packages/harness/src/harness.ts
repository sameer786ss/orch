import type { ExecutionDriver } from "@orch/exec";
import {
  COMPACTION_THRESHOLD_PCT,
  COMPACTION_THRESHOLD_RATIO,
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  DEFAULT_WORKSPACE_LABEL,
  OrchError,
  findModelDefinition,
  inferToolDisplay,
  type ApprovalDecision,
  type AttachmentInputDto,
  type InteractionDto,
  type RunInfoDto,
  type SendPromptRequestDto,
  type SteerRunRequestDto,
  type ThinkingLevel,
  type ThreadSnapshotResponseDto,
  type ThreadSummaryDto,
  type TimelineBlockDto,
  type WorkedItemDto,
} from "@orch/protocol";
import type { OrchStorage, StoredLlmMessage, StoredThreadRecord } from "@orch/storage";
import { randomUUID } from "node:crypto";
import OpenAI from "openai";
import type {
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import type { UserEventHub } from "./events.ts";
import {
  AskUserParamsSchema,
  RunCommandParamsSchema,
  SubagentParamsSchema,
  WebSearchToolParamsSchema,
  buildCoreToolDefinitions,
  buildSubagentTools,
  executeDirectExecutionTool,
  normalizeComposioToolsForOpenAi,
  type HarnessGatewayClient,
} from "./tools.ts";
import {
  compactMessagesWithUtilityModel,
  generateThreadTitle,
  type LlmEndpointConfig,
} from "./utility-ai.ts";

const CHECKPOINT_FLUSH_MS = 750;
const MAX_MAIN_STEPS = 40;
const MAX_SUBAGENT_STEPS = 16;

const BASE_SYSTEM_PROMPT = `You are Orch, an expert AI software engineering assistant.
Work carefully inside the active workspace, inspect relevant files before editing, verify changes with relevant commands when appropriate, and communicate concisely.`;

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

function toThreadSummary(row: StoredThreadRecord): ThreadSummaryDto {
  const { summary: _s, summaryUpToSeq: _u, userId: _uid, ...dto } = row;
  return dto;
}

function extractCommandPrefixPattern(command: string): string {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "*";
  if (tokens.length === 1) return tokens[0]!;
  return `${tokens[0]} ${tokens[1]}*`;
}

export class OrchHarness {
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly activeRunByThread = new Map<string, ActiveRunState>();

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

    return {
      thread: toThreadSummary(thread),
      activeRun: active?.run ?? thread.activeRunId
        ? active?.run ?? (await this.deps.storage.getActiveRunForThread(userId, threadId))
        : null,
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

    const created = await this.deps.storage.createThread({
      id: `thr_${randomUUID()}`,
      userId,
      title: input.title?.trim() || "New conversation",
      workspaceUri,
      workspaceLabel,
      modelId: input.modelId || DEFAULT_MODEL_ID,
      thinkingLevel: input.thinkingLevel || DEFAULT_THINKING_LEVEL,
    });

    const summary = toThreadSummary(created);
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

  async startRun(
    userId: string,
    threadId: string,
    req: SendPromptRequestDto,
  ): Promise<{ run: RunInfoDto; userBlock: TimelineBlockDto }> {
    const thread = await this.deps.storage.getThread(userId, threadId);
    if (!thread) throw OrchError.notFound(`Thread not found: ${threadId}`);

    if (this.activeRunByThread.has(threadId)) {
      throw OrchError.conflict("A run is already active on this thread; use steer instead.");
    }

    await this.deps.checkBudgetBeforeRun?.(userId);

    const nextModelId = req.modelId || thread.modelId || DEFAULT_MODEL_ID;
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

    const now = Date.now();
    const userSeq = await this.deps.storage.nextBlockSeq(threadId);
    const userBlock: TimelineBlockDto = {
      kind: "user",
      id: `blk_${randomUUID()}`,
      threadId,
      runId: run.id,
      seq: userSeq,
      text: req.text,
      ...(req.attachments.length > 0 ? { attachments: req.attachments } : {}),
      startedAt: now,
      finishedAt: now,
      durationMs: 0,
    };
    await this.deps.storage.upsertBlock(userBlock);

    const modelDef = findModelDefinition(nextModelId);
    const llmSeq = await this.deps.storage.nextLlmSeq(threadId);
    await this.deps.storage.appendLlmMessage({
      id: `msg_${randomUUID()}`,
      threadId,
      seq: llmSeq,
      role: "user",
      messageJson: toUserOpenAiMessage(req.text, req.attachments, modelDef.vision),
      createdAt: new Date(now).toISOString(),
    });

    const updatedThread = (await this.deps.storage.updateThread(userId, threadId, {}))!;
    this.deps.events.publishUser(userId, { type: "run_started", threadId, run });
    this.deps.events.publishUser(userId, { type: "block_started", threadId, block: userBlock });
    this.deps.events.publishUser(userId, { type: "block_finished", threadId, block: userBlock });
    this.deps.events.publishUser(userId, {
      type: "thread_updated",
      thread: toThreadSummary(updatedThread),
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

    const resolved = await this.deps.storage.resolveInteraction(interactionId, input);
    if (!resolved) throw OrchError.notFound(`Interaction not found: ${interactionId}`);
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
          thread: toThreadSummary(updated),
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

    const cloneBlock = <T extends TimelineBlockDto>(block: T): T => structuredClone(block);

    const flushBlock = async (block: TimelineBlockDto, force = false) => {
      const snapshot = cloneBlock(block);
      state.liveBlocks.set(block.id, snapshot);
      const now = Date.now();
      if (force || now - state.lastFlushAt >= CHECKPOINT_FLUSH_MS) {
        state.lastFlushAt = now;
        await this.deps.storage.upsertBlock(snapshot).catch(() => undefined);
      }
    };

    const ensureWorkedBlock = async (): Promise<Extract<TimelineBlockDto, { kind: "worked" }>> => {
      if (currentResponseBlock) {
        await closeResponseBlock();
      }
      if (currentWorkedBlock) return currentWorkedBlock;
      const now = Date.now();
      const seq = await this.deps.storage.nextBlockSeq(threadId);
      currentWorkedBlock = {
        kind: "worked",
        id: `blk_${randomUUID()}`,
        threadId,
        runId: run.id,
        seq,
        items: [],
        startedAt: now,
        finishedAt: null,
        durationMs: null,
      };
      await flushBlock(currentWorkedBlock, true);
      this.deps.events.publishUser(userId, {
        type: "block_started",
        threadId,
        block: cloneBlock(currentWorkedBlock),
      });
      return currentWorkedBlock;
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
      const seq = await this.deps.storage.nextBlockSeq(threadId);
      currentResponseBlock = {
        kind: "response",
        id: `blk_${randomUUID()}`,
        threadId,
        runId: run.id,
        seq,
        text: "",
        startedAt: now,
        finishedAt: null,
        durationMs: null,
      };
      await flushBlock(currentResponseBlock, true);
      this.deps.events.publishUser(userId, {
        type: "block_started",
        threadId,
        block: cloneBlock(currentResponseBlock),
      });
      return currentResponseBlock;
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
        const userBlock: TimelineBlockDto = {
          kind: "user",
          id: `blk_${randomUUID()}`,
          threadId,
          runId: run.id,
          seq: await this.deps.storage.nextBlockSeq(threadId),
          text: steer.text,
          ...(steer.attachments.length > 0 ? { attachments: steer.attachments } : {}),
          startedAt: now,
          finishedAt: now,
          durationMs: 0,
        };
        await this.deps.storage.upsertBlock(userBlock);
        this.deps.events.publishUser(userId, { type: "block_started", threadId, block: userBlock });
        this.deps.events.publishUser(userId, { type: "block_finished", threadId, block: userBlock });

        await this.deps.storage.appendLlmMessage({
          id: `msg_${randomUUID()}`,
          threadId,
          seq: await this.deps.storage.nextLlmSeq(threadId),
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

      const connectedToolkits =
        (await this.deps.gateway.listConnectedToolkits?.(userId).catch(() => [])) ?? [];
      let composioMetaSessionId: string | null = null;
      let composioTools: ChatCompletionTool[] = [];
      try {
        const meta = await this.deps.gateway.getComposioMetaTools(userId, signal);
        composioMetaSessionId = meta.sessionId;
        composioTools = normalizeComposioToolsForOpenAi(meta.tools);
      } catch {
      }

      const allTools = [...buildCoreToolDefinitions(true), ...composioTools];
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

        // 80% context compaction check using official OpenAI prompt_tokens
        currentThread = (await this.deps.storage.getThread(userId, threadId)) ?? currentThread;
        if (currentThread.lastPromptTokens >= COMPACTION_THRESHOLD_RATIO * modelDef.contextWindow) {
          await this.runCompaction(state, currentThread, modelDef.contextWindow, flushBlock);
          currentThread = (await this.deps.storage.getThread(userId, threadId)) ?? currentThread;
        }

        const llmRows = await this.deps.storage.listLlmMessages(
          threadId,
          currentThread.summaryUpToSeq,
        );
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
        const openai = new OpenAI({ baseURL: endpoint.baseUrl, apiKey: endpoint.apiKey });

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
            item: closed,
          });
        };

        const stream = await openai.chat.completions.create(
          {
            model: currentThread.modelId,
            messages: openAiMessages,
            tools: allTools,
            max_tokens: modelDef.maxTokens,
            stream: true,
            stream_options: { include_usage: true },
            reasoning_effort: currentThread.thinkingLevel,
          } as never,
          { signal },
        );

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

        for await (const chunk of stream as unknown as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>) {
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
                item: { ...activeThoughtItem },
              });
            } else {
              activeThoughtItem.text += reasoningDelta;
              await flushBlock(worked, false);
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
            await flushBlock(resp, false);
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
                } else if (tcDelta.function.name !== entry.function.name && !tcDelta.id) {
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
          seq: await this.deps.storage.nextLlmSeq(threadId),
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
          let parsedArgs: Record<string, unknown> = {};
          let argsJsonError: string | null = null;
          try {
            const decoded = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
            if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
              parsedArgs = decoded as Record<string, unknown>;
            } else {
              argsJsonError = "Tool arguments must be a JSON object.";
            }
          } catch (err) {
            argsJsonError =
              err instanceof Error ? `Invalid tool JSON arguments: ${err.message}` : "Invalid tool JSON arguments.";
          }

          const startedAt = Date.now();
          let toolItem: Extract<WorkedItemDto, { type: "tool_call" }> = {
            type: "tool_call",
            id: `tc_${randomUUID()}`,
            toolCallId: tc.id,
            toolName,
            args: parsedArgs,
            display: inferToolDisplay(toolName, parsedArgs),
            status: "running",
            result: null,
            isError: false,
            startedAt,
            finishedAt: null,
            durationMs: null,
          };
          worked.items.push(toolItem);
          await flushBlock(worked, true);
          this.deps.events.publishUser(userId, {
            type: "worked_item_started",
            threadId,
            runId: run.id,
            blockId: worked.id,
            item: toolItem,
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
            } else if (toolName === "subagent") {
              const subArgs = SubagentParamsSchema.parse(parsedArgs);
              toolResultPayload = await this.runSubagent(
                userId,
                currentThread,
                exec,
                subArgs.role,
                subArgs.task,
                signal,
              );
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
              if (execRes.imageAttachment) {
                multimodalFollowups.push({
                  type: "text",
                  text: `[Attached image from view_file: ${execRes.imageAttachment.path}]`,
                });
                multimodalFollowups.push({
                  type: "image_url",
                  image_url: { url: execRes.imageAttachment.dataUrl },
                });
              }
            }
          } catch (err) {
            if (signal.aborted) throw err;
            isError = true;
            toolResultPayload = {
              error: err instanceof Error ? err.message : "Tool execution failed",
            };
          }

          const finishedAt = Date.now();
          toolItem = {
            ...toolItem,
            status: denied ? "denied" : isError ? "error" : "completed",
            result: toolResultPayload,
            isError,
            finishedAt,
            durationMs: Math.max(0, finishedAt - startedAt),
          };
          const idx = worked.items.findIndex((i) => i.id === toolItem.id);
          if (idx >= 0) worked.items[idx] = toolItem;
          await flushBlock(worked, true);
          this.deps.events.publishUser(userId, {
            type: "worked_item_finished",
            threadId,
            runId: run.id,
            blockId: worked.id,
            item: toolItem,
          });

          await this.deps.storage.appendLlmMessage({
            id: `msg_${randomUUID()}`,
            threadId,
            seq: await this.deps.storage.nextLlmSeq(threadId),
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
            seq: await this.deps.storage.nextLlmSeq(threadId),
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
      await closeResponseBlock().catch(() => undefined);
      await closeWorkedBlock().catch(() => undefined);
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
        const latestThread = await this.deps.storage.updateThread(userId, threadId, {});
        if (latestThread) {
          this.deps.events.publishUser(userId, {
            type: "thread_updated",
            thread: toThreadSummary(latestThread),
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

    this.deps.events.publishUser(state.userId, {
      type: "interaction_required",
      threadId: state.threadId,
      interaction,
    });
    this.deps.events.publishUser(state.userId, {
      type: "thread_updated",
      thread: toThreadSummary({
        ...thread,
        activeRunId: state.run.id,
        activeRunStatus: "waiting_interaction",
      }),
    });

    void this.deps.onInteractionCreated?.(state.userId, thread, interaction).catch(() => undefined);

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
        this.deps.events.publishUser(state.userId, {
          type: "thread_updated",
          thread: toThreadSummary({
            ...thread,
            activeRunId: state.run.id,
            activeRunStatus: "running",
          }),
        });
      }
    }
  }

  private async runCompaction(
    state: ActiveRunState,
    thread: StoredThreadRecord,
    contextWindow: number,
    flushBlock: (block: TimelineBlockDto, force?: boolean) => Promise<void>,
  ): Promise<void> {
    const startedAt = Date.now();
    const seq = await this.deps.storage.nextBlockSeq(thread.id);
    let block: Extract<TimelineBlockDto, { kind: "compaction" }> = {
      kind: "compaction",
      id: `blk_${randomUUID()}`,
      threadId: thread.id,
      runId: state.run.id,
      seq,
      status: "running",
      tokensBefore: thread.lastPromptTokens,
      tokensAfter: null,
      contextWindow,
      thresholdPct: COMPACTION_THRESHOLD_PCT,
      summary: null,
      startedAt,
      finishedAt: null,
      durationMs: null,
    };
    await flushBlock(block, true);
    this.deps.events.publishUser(state.userId, {
      type: "compaction_started",
      threadId: thread.id,
      block,
    });

    try {
      const rows = await this.deps.storage.listLlmMessages(thread.id, thread.summaryUpToSeq);
      let splitIdx = rows.length - 4;
      const isAttachedImageAfterTool = (row: StoredLlmMessage, prev?: StoredLlmMessage) =>
        row.role === "user" &&
        prev?.role === "tool" &&
        Array.isArray((row.messageJson as { content?: unknown })?.content);
      while (
        splitIdx > 0 &&
        (rows[splitIdx]!.role === "tool" || isAttachedImageAfterTool(rows[splitIdx]!, rows[splitIdx - 1]))
      ) {
        splitIdx -= 1;
      }

      if (splitIdx <= 0) {
        const finishedAt = Date.now();
        block = {
          ...block,
          status: "completed",
          tokensAfter: thread.lastPromptTokens,
          finishedAt,
          durationMs: Math.max(0, finishedAt - startedAt),
        };
        await flushBlock(block, true);
        this.deps.events.publishUser(state.userId, {
          type: "compaction_finished",
          threadId: thread.id,
          block,
        });
        return;
      }

      const toCompact = rows.slice(0, splitIdx);
      const keptMessages = rows.slice(splitIdx).map((r) => r.messageJson as ChatCompletionMessageParam);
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
      await flushBlock(block, true);
      this.deps.events.publishUser(state.userId, {
        type: "compaction_finished",
        threadId: thread.id,
        block,
      });
      this.deps.events.publishUser(state.userId, {
        type: "usage_updated",
        threadId: thread.id,
        promptTokens: estimatedTokensAfter,
        contextWindow,
      });
    } catch (err) {
      const finishedAt = Date.now();
      block = {
        ...block,
        status: "failed",
        finishedAt,
        durationMs: Math.max(0, finishedAt - startedAt),
      };
      await flushBlock(block, true);
      this.deps.events.publishUser(state.userId, {
        type: "compaction_finished",
        threadId: thread.id,
        block,
      });
      this.deps.onError?.(err, `compaction:${thread.id}`);
    }
  }

  private async runSubagent(
    userId: string,
    thread: StoredThreadRecord,
    exec: ExecutionDriver,
    role: "explore" | "architect" | "execute",
    task: string,
    signal: AbortSignal,
  ): Promise<{ role: string; output: string }> {
    const endpoint = await this.deps.resolveMainLlmEndpoint();
    const openai = new OpenAI({ baseURL: endpoint.baseUrl, apiKey: endpoint.apiKey });
    const tools = buildSubagentTools(role);
    const modelDef = findModelDefinition(thread.modelId);
    const messages: ChatCompletionMessageParam[] = [
      {
        role: "system",
        content: `You are the Orch ${role} subagent. Workspace: ${exec.cwd}. Be concise and report exact file paths and findings.`,
      },
      { role: "user", content: task },
    ];

    for (let step = 0; step < MAX_SUBAGENT_STEPS; step++) {
      if (signal.aborted) break;
      await this.deps.checkBudgetBeforeRun?.(userId);
      const res = await openai.chat.completions.create(
        {
          model: thread.modelId,
          messages,
          tools,
          max_tokens: modelDef.maxTokens,
          stream: false,
          reasoning_effort: thread.thinkingLevel,
        } as never,
        { signal },
      );

      if (res.usage) {
        await this.deps.onTurnUsage
          ?.(
            userId,
            thread.id,
            {
              promptTokens: res.usage.prompt_tokens ?? 0,
              completionTokens: res.usage.completion_tokens ?? 0,
            },
            thread.modelId,
          )
          .catch(() => undefined);
      }

      const msg = res.choices[0]?.message;
      if (!msg) break;
      messages.push(msg);

      const toolCalls = msg.tool_calls ?? [];
      if (toolCalls.length === 0) {
        return { role, output: msg.content ?? "" };
      }

      const multimodalFollowups: ChatCompletionContentPart[] = [];
      for (const tc of toolCalls) {
        if (tc.type !== "function") continue;
        let args: Record<string, unknown> = {};
        let argsJsonError: string | null = null;
        try {
          const decoded = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
            args = decoded as Record<string, unknown>;
          } else {
            argsJsonError = "Tool arguments must be a JSON object.";
          }
        } catch (err) {
          argsJsonError =
            err instanceof Error ? `Invalid tool JSON arguments: ${err.message}` : "Invalid tool JSON arguments.";
        }

        let result: unknown;
        try {
          if (argsJsonError) {
            throw new Error(argsJsonError);
          }
          if (tc.function.name === "run_command") {
            const cmdArgs = RunCommandParamsSchema.parse(args);
            const allowed = await this.deps.storage.hasMatchingCommandPolicy(
              userId,
              thread.workspaceUri,
              cmdArgs.command,
            );
            result = allowed
              ? await exec.runCommand(cmdArgs.command, { cwd: cmdArgs.cwd })
              : { error: "run_command in subagent requires pre-approved workspace policy" };
          } else if (tc.function.name === "web_search") {
            result = await this.deps.gateway.webSearch(WebSearchToolParamsSchema.parse(args), signal);
          } else {
            const execRes = await executeDirectExecutionTool(
              exec,
              tc.function.name,
              args,
              modelDef.vision,
            );
            result = execRes.output;
            if (execRes.imageAttachment) {
              multimodalFollowups.push({
                type: "text",
                text: `[Attached image from view_file: ${execRes.imageAttachment.path}]`,
              });
              multimodalFollowups.push({
                type: "image_url",
                image_url: { url: execRes.imageAttachment.dataUrl },
              });
            }
          }
        } catch (err) {
          if (signal.aborted) throw err;
          result = { error: err instanceof Error ? err.message : "Subagent tool error" };
        }

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: typeof result === "string" ? result : JSON.stringify(result),
        });
      }

      if (multimodalFollowups.length > 0) {
        messages.push({ role: "user", content: multimodalFollowups });
      }
    }

    return { role, output: "Subagent reached max steps without final response." };
  }
}
