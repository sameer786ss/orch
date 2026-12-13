import type { AgentSession, ModelRuntime, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  CURRENT_SESSION_VERSION,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  createAgentSession,
} from "@earendil-works/pi-coding-agent";
import type { ImageContent, Model } from "@earendil-works/pi-ai";
import {
  CLOUD_SCRATCH_WORKSPACE,
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  LOCAL_SCRATCH_WORKSPACE,
  LiveTurnMapper,
  MODEL_CATALOG,
  RASTER_EXTENSIONS,
  computeTurnCostUsd,
  createWorkspacePathNormalizer,
  reduceSessionEntriesToView,
  type AgentSessionEvent,
  type AssistantMessage,
  type AttachmentRefDto,
  type AttachmentViewDto,
  type ChatSendRequestDto,
  type FileDiffDocumentDto,
  type FileEntry,
  type PromptDispositionDto,
  type SessionEntry,
  type SessionHeader,
  type SessionHistoryResponseDto,
  type SessionPageResponseDto,
  type SessionSummaryDto,
  type ThinkingLevel,
  type UiStreamEventDto,
  type Usage,
} from "@orch/protocol";
import os from "node:os";
import path from "node:path";
import { toSessionSummary, type OrchRepository, type StoredSessionRecord } from "../db/repo.ts";
import { OrchError } from "../errors.ts";
import type { OrchUploadStore } from "../workspace/uploads.ts";
import type { UserEventHub } from "./events.ts";
import { createOrchModelRuntime, resolveModelSelection } from "./models.ts";
import { createOrchCustomTools, type CustomToolsDependencies } from "./tools.ts";

const IDLE_EVICT_MS = 10 * 60 * 1000;

export interface WorkspaceRuntime {
  cwd: string;
  isRemote: boolean;
  sandboxId?: string | null;
  tools?: ToolDefinition[];
  dispose?: () => Promise<void>;
}

export interface OrchHostDeps {
  repo: OrchRepository;
  events: UserEventHub;
  uploads: OrchUploadStore;
  agentDir?: string;
  getNvidiaApiConfig: (userId: string) => Promise<{ baseUrl: string; apiKey: string }>;
  resolveWorkspace: (
    userId: string,
    workspaceUri: string,
    knownSandboxId?: string | null,
  ) => Promise<WorkspaceRuntime>;
  getCustomToolDeps: (userId: string) => CustomToolsDependencies;
  checkBudgetBeforeRun?: (userId: string) => Promise<void>;
  onTurnUsage?: (
    userId: string,
    sessionId: string,
    usage: Usage,
    modelId: string,
  ) => Promise<void>;
  generateSessionTitle: (userId: string, promptText: string) => Promise<string>;
  onError?: (err: unknown, context: string) => void;
}

interface PendingPromptMeta {
  attachments: AttachmentViewDto[];
  notes: string[];
  imageMeta: Array<{ uploadKey: string; name: string; mime: string }>;
  attachedToLiveMessage: boolean;
}

interface ActiveSessionEntry {
  userId: string;
  sessionId: string;
  workspaceUri: string;
  agentSession: AgentSession;
  sessionManager: SessionManager;
  modelRuntime: ModelRuntime;
  workspace: WorkspaceRuntime;
  normalizePath: (filePath: string) => string;
  unsubscribe: () => void;
  aborted: boolean;
  settledPublished: boolean;
  activePrompts: number;
  liveMapper: LiveTurnMapper;
  persistedCount: number;
  sideEffectQueue: Promise<void>;
  pendingPromptMeta: PendingPromptMeta[];
  idleTimer?: ReturnType<typeof setTimeout>;
  titlePromise?: Promise<void>;
}

function isRasterAttachment(att: AttachmentRefDto, actualMime: string): boolean {
  if (actualMime.toLowerCase().startsWith("image/")) return true;
  const ext = path.extname(att.name).replace(/^\./, "").toLowerCase();
  return (RASTER_EXTENSIONS as readonly string[]).includes(ext);
}

function extractAssistantTextPreview(msg: AssistantMessage): string | null {
  const parts: string[] = [];
  for (const block of msg.content) {
    if (block.type === "text" && block.text) {
      parts.push(block.text);
    }
  }
  const combined = parts.join(" ").replace(/\s+/g, " ").trim();
  if (!combined) return null;
  return combined.length > 160 ? `${combined.slice(0, 157)}...` : combined;
}

export class OrchHost {
  private readonly active = new Map<string, ActiveSessionEntry>();
  private readonly opening = new Map<string, Promise<ActiveSessionEntry>>();
  private readonly viewListeners = new Map<string, Set<(ev: UiStreamEventDto) => void>>();
  private sharedModelRuntime: { baseUrl: string; promise: Promise<ModelRuntime> } | null = null;

  constructor(private readonly deps: OrchHostDeps) {}

  private async getSharedModelRuntime(apiCfg: {
    baseUrl: string;
    apiKey: string;
  }): Promise<ModelRuntime> {
    const cleanBaseUrl = apiCfg.baseUrl.replace(/\/+$/, "");
    if (!this.sharedModelRuntime || this.sharedModelRuntime.baseUrl !== cleanBaseUrl) {
      const createdPromise = createOrchModelRuntime({
        baseUrl: cleanBaseUrl,
        apiKey: apiCfg.apiKey,
      }).catch((err) => {
        if (this.sharedModelRuntime?.promise === createdPromise) {
          this.sharedModelRuntime = null;
        }
        throw err;
      });
      this.sharedModelRuntime = { baseUrl: cleanBaseUrl, promise: createdPromise };
    }
    const runtime = await this.sharedModelRuntime.promise;
    await runtime.setRuntimeApiKey("nvidia", apiCfg.apiKey);
    return runtime;
  }

  private broadcastViewEvent(sessionId: string, ev: UiStreamEventDto): void {
    const listeners = this.viewListeners.get(sessionId);
    if (!listeners) return;
    for (const listener of listeners) {
      try {
        listener(ev);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private publishMappedEvents(entry: ActiveSessionEntry, ev: AgentSessionEvent): void {
    for (const mapped of entry.liveMapper.mapEvent(ev)) {
      if (mapped.type === "diff_ready") {
        entry.sideEffectQueue = entry.sideEffectQueue.then(() =>
          this.deps.repo
            .upsertSessionDiff(entry.sessionId, mapped.toolCallId, mapped.diff)
            .catch((err) => this.deps.onError?.(err, `upsertSessionDiff(${entry.sessionId})`)),
        );
      }
      this.broadcastViewEvent(entry.sessionId, mapped);
    }
  }

  private settleRun(entry: ActiveSessionEntry): void {
    if (entry.settledPublished) return;
    entry.settledPublished = true;
    for (const doneEvent of entry.liveMapper.finishTurn(entry.aborted)) {
      this.broadcastViewEvent(entry.sessionId, doneEvent);
    }
    entry.sideEffectQueue = entry.sideEffectQueue.then(() =>
      this.handleRunSettledSideEffects(entry),
    );
  }

  private touchIdleTimer(entry: ActiveSessionEntry): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
    }
    entry.idleTimer = setTimeout(() => {
      if (!entry.agentSession.isIdle) {
        this.touchIdleTimer(entry);
        return;
      }
      void this.disposeSession(entry.sessionId);
    }, IDLE_EVICT_MS);
    entry.idleTimer.unref();
  }

  isRunning(sessionId: string): boolean {
    const entry = this.active.get(sessionId);
    return Boolean(
      entry &&
        ((entry.activePrompts > 0 && !entry.settledPublished) ||
          !entry.agentSession.isIdle),
    );
  }

  isWorkspaceRunning(userId: string, workspaceUri: string): boolean {
    for (const entry of this.active.values()) {
      if (
        entry.userId === userId &&
        entry.workspaceUri === workspaceUri &&
        !entry.agentSession.isIdle
      ) {
        return true;
      }
    }
    return false;
  }

  async listSessions(
    userId: string,
    opts?: { workspaceUri?: string; limit?: number; cursor?: string },
  ): Promise<SessionPageResponseDto> {
    const page = await this.deps.repo.listSessions(userId, opts);
    return {
      sessions: page.sessions.map((s) => ({
        ...s,
        isRunning: this.isRunning(s.id),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async getSessionHistory(
    userId: string,
    sessionId: string,
    limit = 200,
    beforeSeq?: number,
  ): Promise<SessionHistoryResponseDto> {
    const record = await this.deps.repo.getSession(userId, sessionId);
    if (!record) {
      throw OrchError.notFound(`Session not found: ${sessionId}`);
    }
    const entry = this.active.get(sessionId);
    await entry?.sideEffectQueue;
    const slice = await this.deps.repo.getSessionHistorySlice(
      sessionId,
      limit,
      beforeSeq,
    );
    const normalizePath = entry?.normalizePath ?? createWorkspacePathNormalizer(record.workspaceUri);
    const view = reduceSessionEntriesToView(slice.entries, { normalizePath });
    return {
      sessionId,
      cwd: record.workspaceUri,
      messages: view.messages,
      latestUsage: view.latestUsage,
      diffs: view.diffs,
      hasMore: slice.hasMore,
      nextBefore: slice.nextBefore,
      isRunning: this.isRunning(sessionId),
    };
  }

  async getSessionDiff(
    userId: string,
    sessionId: string,
    toolCallId: string,
  ): Promise<FileDiffDocumentDto> {
    const record = await this.deps.repo.getSession(userId, sessionId);
    if (!record) {
      throw OrchError.notFound(`Session not found: ${sessionId}`);
    }
    await this.active.get(sessionId)?.sideEffectQueue;
    const diff = await this.deps.repo.getSessionDiff(sessionId, toolCallId);
    if (!diff) {
      throw OrchError.notFound(`Diff not found: ${toolCallId}`);
    }
    return diff;
  }

  async deleteSession(userId: string, sessionId: string): Promise<boolean> {
    const existing = await this.deps.repo.getSession(userId, sessionId);
    await this.disposeSession(sessionId);
    const deleted = await this.deps.repo.deleteSession(userId, sessionId);
    if (deleted) {
      if (existing) {
        await this.deps.uploads
          .deleteSession?.(userId, existing.workspaceUri, sessionId)
          .catch(() => undefined);
      }
      this.deps.events.publishUser(userId, {
        type: "session_deleted",
        sessionId,
      });
    }
    return deleted;
  }

  async updateSessionModel(
    userId: string,
    sessionId: string,
    patch: { model?: string; thinkingLevel?: ThinkingLevel },
  ): Promise<SessionSummaryDto> {
    const existing = await this.deps.repo.getSession(userId, sessionId);
    if (!existing) {
      throw OrchError.notFound(`Session not found: ${sessionId}`);
    }
    const nextModelId =
      patch.model && MODEL_CATALOG.some((m) => m.id === patch.model)
        ? patch.model
        : existing.model;
    const nextThinking = patch.thinkingLevel ?? (existing.thinkingLevel as ThinkingLevel);

    const activeEntry = this.active.get(sessionId);
    if (activeEntry) {
      const apiCfg = await this.deps.getNvidiaApiConfig(userId);
      await activeEntry.modelRuntime.setRuntimeApiKey("nvidia", apiCfg.apiKey);
      const targetModel = resolveModelSelection(activeEntry.modelRuntime, nextModelId);
      await activeEntry.agentSession.setModel(targetModel as Model<any>);
      activeEntry.agentSession.setThinkingLevel(nextThinking);
    }

    const updated = await this.deps.repo.updateSessionMeta(userId, sessionId, {
      model: nextModelId,
      thinkingLevel: nextThinking,
      updatedAt: new Date().toISOString(),
    });
    const summary = toSessionSummary(updated ?? existing, this.isRunning(sessionId));
    this.deps.events.publishUser(userId, {
      type: "session_updated",
      session: summary,
    });
    return summary;
  }

  async sendChat(
    userId: string,
    req: ChatSendRequestDto,
  ): Promise<{ sessionId: string; accepted: boolean; disposition?: PromptDispositionDto }> {
    if (this.deps.checkBudgetBeforeRun) {
      await this.deps.checkBudgetBeforeRun(userId);
    }

    const entry = await this.ensureActiveSession(userId, {
      sessionId: req.sessionId,
      workspaceUri: req.workspaceUri,
      modelId: req.model,
      thinkingLevel: req.thinkingLevel,
    });

    const apiCfg = await this.deps.getNvidiaApiConfig(userId);
    await entry.modelRuntime.setRuntimeApiKey("nvidia", apiCfg.apiKey);

    if (req.model) {
      const modelObj = entry.agentSession.model;
      if (!modelObj || modelObj.id !== req.model) {
        const nextModel = resolveModelSelection(entry.modelRuntime, req.model);
        await entry.agentSession.setModel(nextModel as Model<any>);
        await this.deps.repo.updateSessionMeta(userId, req.sessionId, {
          model: nextModel.id,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    if (req.thinkingLevel && req.thinkingLevel !== entry.agentSession.thinkingLevel) {
      entry.agentSession.setThinkingLevel(req.thinkingLevel);
      await this.deps.repo.updateSessionMeta(userId, req.sessionId, {
        thinkingLevel: req.thinkingLevel,
        updatedAt: new Date().toISOString(),
      });
    }

    const prepared = await this.preparePromptInputs(
      userId,
      entry.workspaceUri,
      req.attachments ?? [],
    );

    // Trigger title generation if this is a brand new session
    void this.maybeGenerateTitle(userId, entry, req.text);

    // Strictly enqueue FIFO metadata for every prompt so identical prompt text never mis-correlates
    entry.pendingPromptMeta.push({
      attachments: prepared.attachments,
      notes: prepared.notes,
      imageMeta: prepared.imageMeta,
      attachedToLiveMessage: false,
    });
    entry.activePrompts += 1;
    this.touchIdleTimer(entry);

    let resolvePreflight!: (disposition: PromptDispositionDto) => void;
    let rejectPreflight!: (err: unknown) => void;
    const preflightPromise = new Promise<PromptDispositionDto>((resolve, reject) => {
      resolvePreflight = resolve;
      rejectPreflight = reject;
    });
    let preflightSettled = false;

    void entry.agentSession
      .prompt(req.text, {
        images: prepared.images.length > 0 ? prepared.images : undefined,
        streamingBehavior: "steer",
        expandPromptTemplates: false,
        preflightResult: (disposition) => {
          if (disposition === "started") {
            entry.aborted = false;
            entry.settledPublished = false;
          }
          if (!preflightSettled) {
            preflightSettled = true;
            resolvePreflight(disposition);
          }
        },
      })
      .then(() => {
        if (!preflightSettled) {
          preflightSettled = true;
          resolvePreflight("handled");
        }
      })
      .catch((err) => {
        if (!preflightSettled) {
          preflightSettled = true;
          rejectPreflight(err);
          return;
        }
        this.deps.onError?.(err, `prompt(${req.sessionId})`);
        this.publishMappedEvents(entry, {
          type: "auto_retry_end",
          success: false,
          attempt: 1,
          finalError: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        entry.activePrompts = Math.max(0, entry.activePrompts - 1);
        if (entry.activePrompts === 0) {
          this.settleRun(entry);
        }
      });

    const disposition = await preflightPromise;
    return { sessionId: req.sessionId, accepted: true, disposition };
  }

  async abortChat(userId: string, sessionId: string): Promise<{ sessionId: string; accepted: boolean }> {
    const entry = this.active.get(sessionId);
    if (!entry || entry.userId !== userId) {
      return { sessionId, accepted: false };
    }
    entry.aborted = true;
    entry.agentSession.clearQueue();
    await entry.agentSession.abort();
    return { sessionId, accepted: true };
  }

  subscribeSessionViewEvents(
    sessionId: string,
    listener: (ev: UiStreamEventDto) => void,
  ): () => void {
    let set = this.viewListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.viewListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.viewListeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.viewListeners.delete(sessionId);
      }
    };
  }

  async getTurnSyncEvent(
    userId: string,
    sessionId: string,
    includeHistory = true,
  ): Promise<Extract<UiStreamEventDto, { type: "turn_sync" }>> {
    const record = await this.deps.repo.getSession(userId, sessionId);
    if (!record) {
      throw OrchError.notFound(`Session not found: ${sessionId}`);
    }
    const entry = this.active.get(sessionId);
    await entry?.sideEffectQueue;
    const snap =
      entry && !entry.settledPublished
        ? entry.liveMapper.getSnapshot()
        : { activeTurn: null, diffs: {} };

    let messages: Extract<UiStreamEventDto, { type: "turn_sync" }>["messages"] = [];
    let diffs: Record<string, FileDiffDocumentDto> = { ...snap.diffs };

    if (includeHistory) {
      const slice = await this.deps.repo.getSessionHistorySlice(sessionId, 200);
      let settledEntries = slice.entries;
      if (snap.activeTurn) {
        let lastUserIdx = -1;
        for (let i = slice.entries.length - 1; i >= 0; i--) {
          const e = slice.entries[i]!;
          if (e.type === "message" && (e.message as { role?: string }).role === "user") {
            lastUserIdx = i;
            break;
          }
        }
        settledEntries = lastUserIdx >= 0 ? slice.entries.slice(0, lastUserIdx + 1) : [];
      }
      const normalizePath = entry?.normalizePath ?? createWorkspacePathNormalizer(record.workspaceUri);
      const view = reduceSessionEntriesToView(settledEntries, { normalizePath });
      messages = view.messages;
      diffs = { ...view.diffs, ...snap.diffs };
    }

    return {
      type: "turn_sync",
      messages,
      diffs,
      ...(snap.activeTurn ? { activeTurn: snap.activeTurn } : {}),
      steering: entry && !entry.settledPublished ? [...entry.agentSession.getSteeringMessages()] : [],
      followUp: entry && !entry.settledPublished ? [...entry.agentSession.getFollowUpMessages()] : [],
      isRunning: this.isRunning(sessionId),
    };
  }

  async disposeSession(sessionId: string): Promise<void> {
    const entry = this.active.get(sessionId);
    if (!entry) return;
    this.active.delete(sessionId);
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    entry.pendingPromptMeta.length = 0;
    try {
      entry.unsubscribe();
    } catch {
      // ignore
    }
    await entry.sideEffectQueue.catch(() => undefined);
    try {
      if (!entry.agentSession.isIdle) {
        await entry.agentSession.abort().catch(() => undefined);
      }
      entry.agentSession.dispose();
    } catch {
      // ignore
    }
    await entry.workspace.dispose?.().catch(() => undefined);
  }

  async disposeAll(): Promise<void> {
    const ids = Array.from(this.active.keys());
    await Promise.all(ids.map((id) => this.disposeSession(id)));
  }

  private async ensureActiveSession(
    userId: string,
    opts: {
      sessionId: string;
      workspaceUri: string;
      modelId?: string;
      thinkingLevel?: ThinkingLevel;
    },
  ): Promise<ActiveSessionEntry> {
    const existingActive = this.active.get(opts.sessionId);
    if (existingActive) {
      if (existingActive.userId !== userId) {
        throw OrchError.forbidden("Session belongs to another user");
      }
      this.touchIdleTimer(existingActive);
      return existingActive;
    }

    const inflight = this.opening.get(opts.sessionId);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const now = new Date().toISOString();
        let record = await this.deps.repo.getSession(userId, opts.sessionId);
        const initialModel = opts.modelId || record?.model || DEFAULT_MODEL_ID;
        const initialThinking = (opts.thinkingLevel ||
          record?.thinkingLevel ||
          DEFAULT_THINKING_LEVEL) as ThinkingLevel;

        const knownSandboxId = await this.deps.repo.getWorkspaceSandboxId(
          userId,
          opts.workspaceUri,
        );
        const workspace = await this.deps.resolveWorkspace(
          userId,
          opts.workspaceUri,
          knownSandboxId,
        );
        if (workspace.sandboxId && knownSandboxId !== workspace.sandboxId) {
          await this.deps.repo.setWorkspaceSandboxId(
            userId,
            opts.workspaceUri,
            workspace.sandboxId,
          );
        }
        if (!record) {
          const newRecord: StoredSessionRecord = {
            id: opts.sessionId,
            userId,
            workspaceUri: opts.workspaceUri,
            title: "New chat",
            model: initialModel,
            thinkingLevel: initialThinking,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            latestContextTokens: 0,
            totalCostUsd: 0,
            lastMessagePreview: null,
            createdAt: now,
            updatedAt: now,
          };
          await this.deps.repo.upsertSession(newRecord);
          record = newRecord;
        }

        const storedEntries = await this.rehydrateLoadedEntries(
          userId,
          opts.workspaceUri,
          await this.deps.repo.loadSessionEntries(opts.sessionId),
        );
        const fileEntries: FileEntry[] | undefined =
          storedEntries.length > 0
            ? [
                {
                  type: "session",
                  version: CURRENT_SESSION_VERSION,
                  id: opts.sessionId,
                  timestamp: record.createdAt,
                  cwd: workspace.cwd,
                } satisfies SessionHeader,
                ...(storedEntries as FileEntry[]),
              ]
            : undefined;

        const sessionManager = SessionManager.inMemory(
          workspace.cwd,
          { id: opts.sessionId },
          fileEntries,
        );

        const settingsManager = SettingsManager.inMemory();
        const agentDir =
          this.deps.agentDir ?? path.join(os.homedir(), ".orch", "pi-agent");
        const isLocalWindows = !workspace.isRemote && process.platform === "win32";
        const isScratch =
          opts.workspaceUri === CLOUD_SCRATCH_WORKSPACE ||
          opts.workspaceUri === LOCAL_SCRATCH_WORKSPACE ||
          opts.workspaceUri === "scratch";
        const systemPromptLines = [
          "You are Orch, a senior software engineer.",
          `Current working directory (workspace root): ${workspace.cwd}`,
          ...(workspace.isRemote
            ? [
                `You are running in an isolated Linux cloud sandbox rooted at ${workspace.cwd}.`,
                `All file tools (read, write, edit, ls, find, grep) are confined to ${workspace.cwd}. Always use relative paths (e.g. "app.py", "src/index.ts") or paths under ${workspace.cwd} when reading, creating, or editing files.`,
                ...(isScratch
                  ? [
                      `This is a dedicated writable scratch workspace at ${workspace.cwd}. Create, edit, and run files directly here freely.`,
                    ]
                  : []),
              ]
            : isLocalWindows
              ? [
                  "You are running on Windows. Use the powershell tool for shell commands.",
                  ...(isScratch
                    ? [
                        `This is a dedicated writable scratch workspace at ${workspace.cwd}.`,
                      ]
                    : []),
                ]
              : isScratch
                ? [`This is a dedicated writable scratch workspace at ${workspace.cwd}.`]
                : []),
          "Make accurate, minimal edits using tools. Always verify changes.",
        ];

        const resourceLoader = new DefaultResourceLoader({
          cwd: workspace.cwd,
          agentDir,
          settingsManager,
          noExtensions: true,
          noThemes: true,
          noSkills: true,
          noPromptTemplates: true,
          appendSystemPrompt: systemPromptLines,
        });
        await resourceLoader.reload();

        const apiCfg = await this.deps.getNvidiaApiConfig(userId);
        const modelRuntime = await this.getSharedModelRuntime(apiCfg);
        const model = resolveModelSelection(modelRuntime, initialModel);

        const appTools = createOrchCustomTools(this.deps.getCustomToolDeps(userId));
        const combinedCustomTools: ToolDefinition[] = workspace.isRemote
          ? [...(workspace.tools ?? []), ...appTools]
          : appTools;

        const localTools = isLocalWindows
          ? ["read", "powershell", "edit", "write", "grep", "find", "ls"]
          : ["read", "bash", "edit", "write", "grep", "find", "ls"];

        const { session } = await createAgentSession({
          cwd: workspace.cwd,
          agentDir,
          modelRuntime,
          model: model as Model<any>,
          thinkingLevel: initialThinking,
          ...(workspace.isRemote
            ? { noTools: "builtin" as const }
            : { tools: localTools }),
          customTools: combinedCustomTools,
          resourceLoader,
          sessionManager,
          settingsManager,
        });

        const prevTransformContext = session.agent.transformContext;
        session.agent.transformContext = async (messages, signal) => {
          const base = prevTransformContext
            ? await prevTransformContext(messages, signal)
            : messages;
          return base.map((msg) => {
            const um = msg as {
              role?: string;
              content?: unknown;
              orchAttachmentNotes?: string[];
            };
            if (
              um.role !== "user" ||
              !Array.isArray(um.orchAttachmentNotes) ||
              um.orchAttachmentNotes.length === 0
            ) {
              return msg;
            }
            const noteBlock = { type: "text" as const, text: um.orchAttachmentNotes.join("\n") };
            const nextContent =
              typeof um.content === "string"
                ? [{ type: "text" as const, text: um.content }, noteBlock]
                : Array.isArray(um.content)
                  ? [...um.content, noteBlock]
                  : [noteBlock];
            return { ...um, content: nextContent } as typeof msg;
          });
        };

        const normalizePath = createWorkspacePathNormalizer(workspace.cwd);

        const entry: ActiveSessionEntry = {
          userId,
          sessionId: opts.sessionId,
          workspaceUri: opts.workspaceUri,
          agentSession: session,
          sessionManager,
          modelRuntime,
          workspace,
          normalizePath,
          unsubscribe: () => {},
          aborted: false,
          settledPublished: false,
          activePrompts: 0,
          liveMapper: new LiveTurnMapper(normalizePath),
          persistedCount: storedEntries.length,
          sideEffectQueue: Promise.resolve(),
          pendingPromptMeta: [],
        };

        entry.unsubscribe = session.subscribe((ev) => {
          this.touchIdleTimer(entry);
          if (
            ev.type === "message_end" &&
            ev.message.role === "assistant" &&
            (ev.message as AssistantMessage).errorMessage
          ) {
            this.deps.onError?.(
              new Error((ev.message as AssistantMessage).errorMessage),
              `assistant(${opts.sessionId})`,
            );
          }
          if (ev.type === "message_start" && ev.message.role === "user") {
            const meta = entry.pendingPromptMeta.find((p) => !p.attachedToLiveMessage);
            if (meta) {
              meta.attachedToLiveMessage = true;
              const target = ev.message as unknown as {
                orchAttachments?: AttachmentViewDto[];
                orchAttachmentNotes?: string[];
              };
              if (meta.attachments.length > 0) target.orchAttachments = meta.attachments;
              if (meta.notes.length > 0) target.orchAttachmentNotes = meta.notes;
            }
          }
          this.publishMappedEvents(entry, ev);
          if (
            ev.type === "agent_end" &&
            !(ev as { willRetry?: boolean }).willRetry
          ) {
            this.settleRun(entry);
          }
          if (
            ev.type === "agent_start" ||
            ev.type === "message_end" ||
            ev.type === "compaction_end" ||
            ev.type === "agent_end" ||
            ev.type === "entry_appended" ||
            ev.type === "session_info_changed"
          ) {
            entry.sideEffectQueue = entry.sideEffectQueue.then(() =>
              this.handleSessionEventSideEffects(entry, ev),
            );
          }
        });

        this.touchIdleTimer(entry);
        this.active.set(opts.sessionId, entry);
        return entry;
      } finally {
        this.opening.delete(opts.sessionId);
      }
    })();

    this.opening.set(opts.sessionId, promise);
    return promise;
  }

  private prepareEntryForPersist(
    entry: ActiveSessionEntry,
    rawEntry: SessionEntry,
  ): SessionEntry {
    if (rawEntry.type !== "message") {
      return rawEntry;
    }
    if (rawEntry.message.role === "assistant") {
      const timing = entry.liveMapper.consumeAssistantTiming();
      if (!timing) return rawEntry;
      const hasWorkSpan =
        timing.workStartTs != null &&
        timing.workEndTs != null &&
        timing.workEndTs >= timing.workStartTs;
      const hasThinkingDurations = timing.thinkingDurationsMs.some(
        (d) => typeof d === "number",
      );
      if (!hasWorkSpan && !hasThinkingDurations) {
        return rawEntry;
      }
      return {
        ...(rawEntry as unknown as Record<string, unknown>),
        message: {
          ...(rawEntry.message as unknown as Record<string, unknown>),
          ...(hasWorkSpan
            ? {
                orchWorkStartTs: timing.workStartTs,
                orchWorkEndTs: timing.workEndTs,
                durationMs: Math.max(
                  0,
                  Math.round(timing.workEndTs! - timing.workStartTs!),
                ),
              }
            : {}),
          ...(hasThinkingDurations
            ? { orchThinkingDurationsMs: timing.thinkingDurationsMs }
            : {}),
        },
      } as SessionEntry;
    }
    if (rawEntry.message.role === "toolResult") {
      const toolCallId = (rawEntry.message as { toolCallId?: string }).toolCallId;
      if (!toolCallId) return rawEntry;
      const durationMs = entry.liveMapper.consumeToolDuration(toolCallId);
      if (durationMs == null) return rawEntry;
      return {
        ...(rawEntry as unknown as Record<string, unknown>),
        message: {
          ...(rawEntry.message as unknown as Record<string, unknown>),
          durationMs,
        },
      } as SessionEntry;
    }
    if (rawEntry.message.role !== "user") {
      return rawEntry;
    }
    const msg = rawEntry.message as unknown as {
      role: "user";
      content: string | Array<{ type?: string; text?: string; mimeType?: string; data?: string }>;
      timestamp?: number;
      orchAttachments?: AttachmentViewDto[];
      orchAttachmentNotes?: string[];
    };
    const pending = entry.pendingPromptMeta.shift();
    let imgIdx = 0;
    const nextContent = Array.isArray(msg.content)
      ? msg.content.map((block) => {
          if (block && typeof block === "object" && block.type === "image") {
            const meta = pending?.imageMeta[imgIdx++];
            return {
              type: "image",
              mimeType: meta?.mime ?? block.mimeType ?? "image/png",
              ...(meta?.uploadKey ? { uploadKey: meta.uploadKey } : {}),
              ...(meta?.name ? { name: meta.name } : {}),
            };
          }
          return block;
        })
      : msg.content;
    return {
      ...(rawEntry as unknown as Record<string, unknown>),
      message: {
        ...msg,
        content: nextContent,
        ...(pending?.attachments.length
          ? { orchAttachments: pending.attachments }
          : {}),
        ...(pending?.notes.length
          ? { orchAttachmentNotes: pending.notes }
          : {}),
      },
    } as SessionEntry;
  }

  private async syncSessionEntries(entry: ActiveSessionEntry): Promise<void> {
    const freshEntries = entry.sessionManager.getEntries().slice(entry.persistedCount);
    for (const rawEntry of freshEntries) {
      const entryToPersist = this.prepareEntryForPersist(entry, rawEntry);
      await this.deps.repo.appendSessionEntry(entry.sessionId, entryToPersist);
      entry.persistedCount += 1;

      if (rawEntry.type === "message" && rawEntry.message.role === "assistant") {
        const msg = rawEntry.message as AssistantMessage;
        const preview = extractAssistantTextPreview(msg);
        const inputTokens = msg.usage?.input ?? 0;
        const outputTokens = msg.usage?.output ?? 0;
        const latestContextTokens = (msg.usage?.input ?? 0) + (msg.usage?.cacheRead ?? 0);
        const costUsd = computeTurnCostUsd(msg.model, inputTokens, outputTokens);
        const updated = await this.deps.repo.incrementSessionUsage(
          entry.userId,
          entry.sessionId,
          {
            inputTokens,
            outputTokens,
            latestContextTokens,
            costUsd,
            lastMessagePreview: preview,
          },
        );
        if (updated) {
          this.deps.events.publishUser(entry.userId, {
            type: "session_updated",
            session: toSessionSummary(updated, this.isRunning(entry.sessionId)),
          });
        }
        if (msg.usage && this.deps.onTurnUsage) {
          await this.deps.onTurnUsage(entry.userId, entry.sessionId, msg.usage, msg.model);
        }
      } else if (rawEntry.type === "session_info" && rawEntry.name) {
        const updated = await this.deps.repo.updateSessionMeta(
          entry.userId,
          entry.sessionId,
          {
            title: rawEntry.name,
            updatedAt: new Date().toISOString(),
          },
        );
        if (updated) {
          this.deps.events.publishUser(entry.userId, {
            type: "session_updated",
            session: toSessionSummary(updated, this.isRunning(entry.sessionId)),
          });
        }
      }
    }
  }

  private async handleRunSettledSideEffects(entry: ActiveSessionEntry): Promise<void> {
    try {
      await this.syncSessionEntries(entry);
      if (entry.agentSession.isIdle) {
        entry.pendingPromptMeta.length = 0;
        entry.liveMapper.clearPendingPersistenceTimings();
        entry.agentSession.clearQueue();
      }
      const current = await this.deps.repo.getSession(entry.userId, entry.sessionId);
      if (current) {
        this.deps.events.publishUser(entry.userId, {
          type: "session_updated",
          session: toSessionSummary(current, false),
        });
      }
    } catch (err) {
      this.deps.onError?.(err, `runSettled(${entry.sessionId})`);
    }
  }

  private async handleSessionEventSideEffects(
    entry: ActiveSessionEntry,
    ev: AgentSessionEvent,
  ): Promise<void> {
    try {
      await this.syncSessionEntries(entry);
      if (ev.type === "agent_start") {
        const current = await this.deps.repo.getSession(entry.userId, entry.sessionId);
        if (current) {
          this.deps.events.publishUser(entry.userId, {
            type: "session_updated",
            session: toSessionSummary(current, true),
          });
        }
      } else if (ev.type === "session_info_changed" && ev.name) {
        const updated = await this.deps.repo.updateSessionMeta(
          entry.userId,
          entry.sessionId,
          {
            title: ev.name,
            updatedAt: new Date().toISOString(),
          },
        );
        if (updated) {
          this.deps.events.publishUser(entry.userId, {
            type: "session_updated",
            session: toSessionSummary(updated, this.isRunning(entry.sessionId)),
          });
        }
      }
    } catch (err) {
      this.deps.onError?.(err, `sideEffects(${entry.sessionId}, ${ev.type})`);
    }
  }

  private async maybeGenerateTitle(
    userId: string,
    entry: ActiveSessionEntry,
    promptText: string,
  ): Promise<void> {
    if (entry.titlePromise) return;
    const record = await this.deps.repo.getSession(userId, entry.sessionId);
    if (!record || record.title !== "New chat" || !promptText.trim()) return;

    entry.titlePromise = (async () => {
      try {
        const title = await this.deps.generateSessionTitle(userId, promptText);
        if (title.trim()) {
          const cleanTitle = title.trim().slice(0, 80);
          entry.agentSession.setSessionName(cleanTitle);
          const updated = await this.deps.repo.updateSessionMeta(
            userId,
            entry.sessionId,
            { title: cleanTitle, updatedAt: new Date().toISOString() },
          );
          if (updated) {
            this.deps.events.publishUser(userId, {
              type: "session_updated",
              session: toSessionSummary(updated, this.isRunning(entry.sessionId)),
            });
          }
        }
      } catch (err) {
        this.deps.onError?.(err, `generateSessionTitle(${entry.sessionId})`);
      }
    })();
  }

  private async rehydrateLoadedEntries(
    userId: string,
    workspaceUri: string,
    entries: SessionEntry[],
  ): Promise<SessionEntry[]> {
    const out: SessionEntry[] = [];
    for (const entry of entries) {
      if (
        entry.type !== "message" ||
        (entry as { message?: { role?: string } }).message?.role !== "user"
      ) {
        out.push(entry);
        continue;
      }
      const msg = (entry as { message: { content?: unknown } }).message;
      if (!Array.isArray(msg.content)) {
        out.push(entry);
        continue;
      }
      const nextContent: unknown[] = [];
      let changed = false;
      for (const rawBlock of msg.content) {
        const block = rawBlock as {
          type?: string;
          data?: string;
          mimeType?: string;
          uploadKey?: string;
          name?: string;
        };
        if (block?.type === "image" && !block.data && block.uploadKey) {
          changed = true;
          const loaded = await this.deps.uploads.read(
            userId,
            workspaceUri,
            block.uploadKey,
          );
          nextContent.push({
            type: "image",
            data: loaded.bytes.toString("base64"),
            mimeType: loaded.mime || block.mimeType || "image/png",
          });
        } else {
          nextContent.push(rawBlock);
        }
      }
      if (!changed) {
        out.push(entry);
      } else {
        out.push({
          ...entry,
          message: {
            ...msg,
            content: nextContent,
          },
        } as SessionEntry);
      }
    }
    return out;
  }

  private async preparePromptInputs(
    userId: string,
    workspaceUri: string,
    attachments: AttachmentRefDto[],
  ): Promise<{
    notes: string[];
    images: ImageContent[];
    imageMeta: Array<{ uploadKey: string; name: string; mime: string }>;
    attachments: AttachmentViewDto[];
  }> {
    const images: ImageContent[] = [];
    const imageMeta: Array<{ uploadKey: string; name: string; mime: string }> = [];
    const notes: string[] = [];
    const viewAttachments: AttachmentViewDto[] = [];

    for (const att of attachments) {
      const mime = att.mime || "application/octet-stream";
      const raster = isRasterAttachment(att, mime);
      viewAttachments.push({
        name: att.name,
        uploadKey: att.uploadKey,
        mime,
        isImage: raster,
      });

      if (raster) {
        const loaded = await this.deps.uploads.read(
          userId,
          workspaceUri,
          att.uploadKey,
        );
        images.push({
          type: "image",
          data: loaded.bytes.toString("base64"),
          mimeType: loaded.mime || mime,
        });
        imageMeta.push({
          uploadKey: att.uploadKey,
          name: att.name,
          mime: loaded.mime || mime,
        });
      } else {
        const agentPath = await this.deps.uploads.resolveAgentPath(
          userId,
          workspaceUri,
          att.uploadKey,
        );
        notes.push(
          `[Attached file: ${att.name} (${mime}, ${att.sizeBytes} bytes) at ${agentPath}]`,
        );
      }
    }

    return { notes, images, imageMeta, attachments: viewAttachments };
  }
}
