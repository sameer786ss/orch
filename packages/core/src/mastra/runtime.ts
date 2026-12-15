import { AgentController, type TokenUsage } from "@mastra/core/agent-controller";
import { createCodingAgent } from "@mastra/core/coding-agent";
import type { IMastraLogger } from "@mastra/core/logger";
import { Mastra } from "@mastra/core/mastra";
import { MASTRA_RESOURCE_ID_KEY, RequestContext } from "@mastra/core/request-context";
import type { MastraCompositeStore, StorageWorkspaceType } from "@mastra/core/storage";
import type { Workspace } from "@mastra/core/workspace";
import { Memory } from "@mastra/memory";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  OM_OBSERVATION_TOKENS,
  OM_REFLECTION_TOKENS,
  ORCH_AGENT_CONTROLLER_ID,
  UTILITY_MODEL_ID,
  type CanonicalThinkingLevel,
  type CreateProjectRequestDto,
  type ProjectDto,
} from "@orch/protocol";
import { z } from "zod";
import { UserEventHub } from "../agent/events.ts";
import { OrchError } from "../errors.ts";
import { createOrchTools, type OrchToolProviders } from "../tools/orch-tools.ts";
import {
  createGeminiOmLanguageModel,
  createNvidiaLanguageModel,
  type NvidiaApiConfig,
} from "./gateway.ts";

export interface OrchWorkspaceHandle {
  workspace: Workspace;
  cwd: string;
}

export interface OrchRuntimeDeps {
  storage: MastraCompositeStore;
  logger: IMastraLogger;
  events: UserEventHub;
  defaultScratchWorkspace: string;
  getNvidiaApiConfig: () => Promise<NvidiaApiConfig>;
  getGeminiOmApiKey?: () => string | null;
  resolveWorkspace: (input: {
    userId: string;
    workspaceUri: string;
    knownSandboxId?: string | null;
  }) => Promise<OrchWorkspaceHandle>;
  toolProviders: OrchToolProviders;
  listConnectedToolkits?: (userId: string) => Promise<string[]>;
  checkBudgetBeforeRun?: (userId: string) => Promise<void>;
  onTurnUsage?: (
    userId: string,
    threadId: string,
    usage: TokenUsage,
    modelId: string,
  ) => Promise<void>;
  onError?: (err: unknown, context: string) => void;
}

const orchControllerStateSchema = z.object({
  workspaceUri: z.string().optional(),
  thinkingLevel: z.string().optional(),
  currentModelId: z.string().optional(),
});

type OrchControllerState = z.infer<typeof orchControllerStateSchema>;

const BASE_SYSTEM_PROMPT = `You are Orch, an expert AI software engineering assistant.
Work carefully inside the active workspace, inspect relevant files before editing, verify changes after edits when possible, and communicate concisely.`;

function resolveRequestUserId(rc: RequestContext | undefined): string {
  const fromResource = rc?.get(MASTRA_RESOURCE_ID_KEY);
  if (typeof fromResource === "string" && fromResource.trim()) return fromResource;
  const fromOrch = rc?.get("orchUserId");
  if (typeof fromOrch === "string" && fromOrch.trim()) return fromOrch;
  const ctrl = rc?.get("controller") as { resourceId?: string } | undefined;
  if (ctrl?.resourceId) return ctrl.resourceId;
  throw OrchError.unauthenticated("Authenticated user identity required");
}

function buildReasoningProviderOptions(thinkingLevel: CanonicalThinkingLevel) {
  return {
    openai: {
      reasoningEffort: thinkingLevel,
    },
  };
}

export class OrchRuntime {
  readonly mastra: Mastra;
  readonly controller: AgentController<OrchControllerState>;
  readonly storage: MastraCompositeStore;
  readonly events: UserEventHub;

  private readonly deps: OrchRuntimeDeps;
  private readonly runningThreads = new Set<string>();
  private readonly runningThreadWorkspaces = new Map<string, string>();
  private cachedNvidiaCreds: NvidiaApiConfig | null = null;

  constructor(deps: OrchRuntimeDeps) {
    this.deps = deps;
    this.storage = deps.storage;
    this.events = deps.events;

    const orchTools = createOrchTools(deps.toolProviders);

    const resolveDynamicNvidiaModel = async (requestedModelId?: string) => {
      const cfg = await deps.getNvidiaApiConfig();
      this.cachedNvidiaCreds = cfg;
      return createNvidiaLanguageModel(requestedModelId || DEFAULT_MODEL_ID, cfg);
    };

    const memory = new Memory({
      storage: deps.storage,
      options: {
        workingMemory: {
          enabled: true,
          scope: "thread",
        },
        observationalMemory: {
          model: async ({ requestContext }) => {
            const geminiKey = deps.getGeminiOmApiKey?.();
            if (geminiKey) {
              return createGeminiOmLanguageModel(geminiKey);
            }
            const ctrl = requestContext?.get("controller") as
              | { session?: { modelId?: string } }
              | undefined;
            return resolveDynamicNvidiaModel(ctrl?.session?.modelId);
          },
          observation: {
            messageTokens: OM_OBSERVATION_TOKENS,
            failurePolicy: "continue",
            modelSettings: {
              temperature: 0.3,
              maxOutputTokens: 100_000,
            },
            providerOptions: {},
          },
          reflection: {
            observationTokens: OM_REFLECTION_TOKENS,
            failurePolicy: "continue",
            modelSettings: {
              temperature: 0,
              maxOutputTokens: 100_000,
            },
            providerOptions: {},
          },
          hooks: {
            onObservationEnd: async ({ threadId, resourceId, usage }) => {
              if (!deps.getGeminiOmApiKey?.() || !threadId || !resourceId || !usage) return;
              const promptTokens = usage.inputTokens ?? 0;
              const completionTokens = usage.outputTokens ?? 0;
              const totalTokens = usage.totalTokens ?? promptTokens + completionTokens;
              if (promptTokens <= 0 && completionTokens <= 0 && totalTokens <= 0) return;
              await deps
                .onTurnUsage?.(
                  resourceId,
                  threadId,
                  { promptTokens, completionTokens, totalTokens },
                  UTILITY_MODEL_ID,
                )
                .catch((err) => deps.onError?.(err, "onObservationUsage"));
            },
            onReflectionEnd: async ({ threadId, resourceId, usage }) => {
              if (!deps.getGeminiOmApiKey?.() || !threadId || !resourceId || !usage) return;
              const promptTokens = usage.inputTokens ?? 0;
              const completionTokens = usage.outputTokens ?? 0;
              const totalTokens = usage.totalTokens ?? promptTokens + completionTokens;
              if (promptTokens <= 0 && completionTokens <= 0 && totalTokens <= 0) return;
              await deps
                .onTurnUsage?.(
                  resourceId,
                  threadId,
                  { promptTokens, completionTokens, totalTokens },
                  UTILITY_MODEL_ID,
                )
                .catch((err) => deps.onError?.(err, "onReflectionUsage"));
            },
          },
        },
      },
    });

    const resolveDynamicWorkspace = async ({
      requestContext,
    }: {
      requestContext?: RequestContext;
    }): Promise<Workspace> => {
      const userId = resolveRequestUserId(requestContext);
      const ctrl = requestContext?.get("controller") as
        | {
            getState?: () => OrchControllerState;
            thread?: { metadata?: Record<string, unknown> };
          }
        | undefined;
      const explicitUri = requestContext?.get("workspaceUri");
      const threadUri = ctrl?.thread?.metadata?.workspaceUri;
      const workspaceUri =
        typeof explicitUri === "string" && explicitUri.trim()
          ? explicitUri
          : ctrl?.getState?.().workspaceUri ||
            (typeof threadUri === "string" && threadUri.trim()
              ? threadUri
              : deps.defaultScratchWorkspace);

      const project = await this.getProjectByWorkspaceUri(userId, workspaceUri);
      const handle = await deps.resolveWorkspace({
        userId,
        workspaceUri,
        knownSandboxId: project?.sandboxId ?? null,
      });
      return handle.workspace;
    };

    const codingAgent = createCodingAgent({
      id: "orch-coding-agent",
      name: "Orch",
      instructions: async ({ requestContext }) => {
        let userId: string | undefined;
        try {
          userId = resolveRequestUserId(requestContext);
        } catch {
          userId = undefined;
        }
        const connected =
          userId && deps.listConnectedToolkits
            ? await deps.listConnectedToolkits(userId).catch(() => [])
            : [];
        const integrationLine =
          connected.length > 0
            ? `\nConnected user integrations available via connector_search/connector_execute: ${connected.join(", ")}.`
            : "";
        return `${BASE_SYSTEM_PROMPT}${integrationLine}`;
      },
      model: async ({ requestContext }) => {
        const ctrl = requestContext?.get("controller") as
          | { session?: { modelId?: string }; getState?: () => OrchControllerState }
          | undefined;
        const modelId =
          ctrl?.session?.modelId || ctrl?.getState?.().currentModelId || DEFAULT_MODEL_ID;
        return resolveDynamicNvidiaModel(modelId);
      },
      defaultOptions: async ({ requestContext }) => {
        const ctrl = requestContext?.get("controller") as
          | { getState?: () => OrchControllerState }
          | undefined;
        const thinking = (ctrl?.getState?.().thinkingLevel ??
          DEFAULT_THINKING_LEVEL) as CanonicalThinkingLevel;
        return {
          providerOptions: buildReasoningProviderOptions(thinking),
        };
      },
      workspace: resolveDynamicWorkspace,
      tools: orchTools,
      memory,
    });

    this.controller = new AgentController<OrchControllerState>({
      id: ORCH_AGENT_CONTROLLER_ID,
      storage: deps.storage,
      memory,
      stateSchema: orchControllerStateSchema,
      initialState: {
        workspaceUri: deps.defaultScratchWorkspace,
        thinkingLevel: DEFAULT_THINKING_LEVEL,
        currentModelId: DEFAULT_MODEL_ID,
      },
      defaultModeId: "build",
      agent: codingAgent,
      includeDefaultGateways: false,
      modelFallbacks: false,
      omConfig: {
        observerModel: "auto",
        reflectorModel: "auto",
        defaultObservationThreshold: OM_OBSERVATION_TOKENS,
        defaultReflectionThreshold: OM_REFLECTION_TOKENS,
      },
      modes: [
        {
          id: "build",
          name: "Build",
          description: "Full workspace editing, execution, web search, and integration tools.",
          defaultModelId: DEFAULT_MODEL_ID,
          metadata: { default: true },
        },
        {
          id: "plan",
          name: "Plan",
          description: "Read-only codebase exploration and implementation planning.",
          defaultModelId: DEFAULT_MODEL_ID,
          transitionsTo: "build",
          availableTools: [
            "mastra_workspace_read_file",
            "mastra_workspace_list_files",
            "mastra_workspace_file_stat",
            "mastra_workspace_grep",
            "mastra_workspace_search",
            "web_search",
            "connector_search",
            "ask_user",
            "submit_plan",
            "task_write",
            "task_update",
            "task_complete",
            "task_check",
            "subagent",
          ],
        },
      ],
      subagents: [
        {
          id: "explore",
          name: "Explore",
          description: "Fast read-only codebase explorer for searching files and inspecting code.",
          instructions:
            "Inspect files and search the workspace concisely. Report exact paths, symbols, and findings.",
          allowedWorkspaceTools: [
            "mastra_workspace_read_file",
            "mastra_workspace_list_files",
            "mastra_workspace_file_stat",
            "mastra_workspace_grep",
            "mastra_workspace_search",
          ],
          defaultModelId: DEFAULT_MODEL_ID,
          maxSteps: 16,
        },
        {
          id: "plan",
          name: "Architect",
          description: "Read-only technical architect for designing implementation plans.",
          instructions:
            "Analyze architecture and produce an actionable step-by-step plan without modifying files.",
          allowedWorkspaceTools: [
            "mastra_workspace_read_file",
            "mastra_workspace_list_files",
            "mastra_workspace_file_stat",
            "mastra_workspace_grep",
            "mastra_workspace_search",
          ],
          defaultModelId: DEFAULT_MODEL_ID,
          maxSteps: 16,
        },
        {
          id: "execute",
          name: "Execute",
          description: "Focused coding worker for implementing a well-scoped subtask.",
          instructions:
            "Implement the requested changes cleanly, verify them with relevant commands, and summarize results.",
          defaultModelId: DEFAULT_MODEL_ID,
          maxSteps: 24,
        },
      ],
      resolveSubagentModel: (modelId) => {
        if (!this.cachedNvidiaCreds) {
          throw OrchError.unavailable("NVIDIA credentials not initialized yet");
        }
        return createNvidiaLanguageModel(modelId || DEFAULT_MODEL_ID, this.cachedNvidiaCreds);
      },
      workspace: resolveDynamicWorkspace,
      toolCategoryResolver: (toolName) => {
        switch (toolName) {
          case "mastra_workspace_read_file":
          case "mastra_workspace_list_files":
          case "mastra_workspace_file_stat":
          case "mastra_workspace_grep":
          case "mastra_workspace_search":
            return "read";
          case "mastra_workspace_write_file":
          case "mastra_workspace_edit_file":
          case "mastra_workspace_apply_patch":
          case "mastra_workspace_ast_edit":
          case "mastra_workspace_delete":
          case "mastra_workspace_mkdir":
            return "edit";
          case "mastra_workspace_execute_command":
          case "mastra_workspace_kill_process":
          case "mastra_workspace_get_process_output":
            return "execute";
          case "connector_search":
          case "connector_execute":
            return "mcp";
          default:
            return "other";
        }
      },
    });

    this.controller.onSessionCreated(
      (session) => {
        void this.controller.loadOMProgress(session).catch(() => undefined);

        session.subscribe((event) => {
          const userId = session.identity.getResourceId();
          const threadId = session.thread.getId();
          if (!userId || !threadId) return;

          if (event.type === "thread_changed") {
            void this.controller.loadOMProgress(session).catch(() => undefined);
          } else if (event.type === "thread_created" || event.type === "agent_start") {
            const stateUri = session.state.get().workspaceUri;
            const effectiveUri = stateUri || this.deps.defaultScratchWorkspace;
            if (event.type === "agent_start") {
              this.runningThreads.add(threadId);
              this.runningThreadWorkspaces.set(threadId, `${userId}::${effectiveUri}`);
            }
            void (async () => {
              let targetUri = effectiveUri;
              if (targetUri === this.deps.defaultScratchWorkspace) {
                const mem = await this.storage.getStore("memory").catch(() => null);
                const thread = await mem?.getThreadById({ threadId }).catch(() => null);
                const metaUri = thread?.metadata?.workspaceUri;
                if (typeof metaUri === "string" && metaUri.trim()) {
                  targetUri = metaUri.trim();
                }
              }
              await session.thread.setSettingOn({
                threadId,
                key: "workspaceUri",
                value: targetUri,
              });
            })().catch(() => undefined);
          } else if (event.type === "tool_approval_required") {
            this.runningThreadWorkspaces.delete(threadId);
          } else if (event.type === "tool_start" || event.type === "message_start") {
            if (this.runningThreads.has(threadId) && !this.runningThreadWorkspaces.has(threadId)) {
              const workspaceUri =
                session.state.get().workspaceUri || this.deps.defaultScratchWorkspace;
              this.runningThreadWorkspaces.set(threadId, `${userId}::${workspaceUri}`);
            }
          } else if (event.type === "agent_end") {
            this.runningThreads.delete(threadId);
            this.runningThreadWorkspaces.delete(threadId);
          } else if (event.type === "thread_deleted") {
            this.runningThreads.delete(event.threadId);
            this.runningThreadWorkspaces.delete(event.threadId);
          } else if (event.type === "om_observation_end" || event.type === "om_reflection_end") {
            void this.storage
              .getStore("threadState")
              .then((ts) => ts?.deleteState({ threadId, type: "context_usage" }))
              .catch(() => undefined);
          } else if (event.type === "usage_update") {
            const stepUsage = event.usage;
            if (
              stepUsage.promptTokens <= 0 &&
              stepUsage.completionTokens <= 0 &&
              stepUsage.totalTokens <= 0
            ) {
              return;
            }
            void this.storage
              .getStore("threadState")
              .then((ts) =>
                ts?.setState({
                  threadId,
                  type: "context_usage",
                  value: {
                    promptTokens: stepUsage.promptTokens,
                    completionTokens: stepUsage.completionTokens,
                    totalTokens: stepUsage.totalTokens,
                    ...(stepUsage.cachedInputTokens !== undefined
                      ? { cachedInputTokens: stepUsage.cachedInputTokens }
                      : {}),
                    ...(stepUsage.reasoningTokens !== undefined
                      ? { reasoningTokens: stepUsage.reasoningTokens }
                      : {}),
                  },
                }),
              )
              .catch(() => undefined);
            void this.deps
              .onTurnUsage?.(userId, threadId, stepUsage, session.model.get())
              .catch((err) => this.deps.onError?.(err, "onTurnUsage"));
          } else if (event.type === "error") {
            this.deps.onError?.(event.error, `session:${threadId}`);
          }
        });
      },
      { blocking: true },
    );

    this.mastra = new Mastra({
      storage: deps.storage,
      logger: deps.logger,
      agentControllers: {
        [ORCH_AGENT_CONTROLLER_ID]: this.controller,
      },
    });
  }

  async init(): Promise<void> {
    await this.storage.init();
    this.cachedNvidiaCreds = await this.deps.getNvidiaApiConfig().catch(() => null);
    await this.controller.init();
  }

  isThreadRunning(threadId: string): boolean {
    return this.runningThreads.has(threadId);
  }

  async getThreadContextUsage(threadId: string): Promise<TokenUsage | undefined> {
    const ts = await this.storage.getStore("threadState").catch(() => undefined);
    return ts?.getState<TokenUsage>({ threadId, type: "context_usage" }).catch(() => undefined);
  }

  async assertBudget(userId: string): Promise<void> {
    await this.deps.checkBudgetBeforeRun?.(userId);
  }

  isWorkspaceActiveSync(userId: string, workspaceUri: string): boolean {
    const key = `${userId}::${workspaceUri}`;
    for (const activeKey of this.runningThreadWorkspaces.values()) {
      if (activeKey === key) return true;
    }
    return false;
  }

  async isWorkspaceRunning(userId: string, workspaceUri: string): Promise<boolean> {
    for (const threadId of this.runningThreads) {
      const mem = await this.storage.getStore("memory");
      const thread = await mem?.getThreadById({ threadId });
      if (thread?.resourceId === userId && thread.metadata?.workspaceUri === workspaceUri) {
        return true;
      }
    }
    return false;
  }

  private mapWorkspaceToProject(
    row: StorageWorkspaceType,
  ): ProjectDto & { sandboxId?: string | null; isScratch?: boolean } {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      name: typeof meta.displayName === "string" ? meta.displayName : "Workspace",
      workspaceUri:
        typeof meta.workspaceUri === "string"
          ? meta.workspaceUri
          : this.deps.defaultScratchWorkspace,
      repoUrl: typeof meta.repoUrl === "string" ? meta.repoUrl : null,
      sandboxId: typeof meta.sandboxId === "string" ? meta.sandboxId : null,
      isScratch: Boolean(meta.isScratch),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : String(row.createdAt),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt.toISOString()
          : String(row.updatedAt),
    };
  }

  async listProjects(userId: string): Promise<ProjectDto[]> {
    const store = await this.storage.getStore("workspaces");
    if (!store) return [];
    const res = await store.list({ authorId: userId, perPage: false });
    return res.workspaces
      .map((w) => this.mapWorkspaceToProject(w))
      .filter((p) => !p.isScratch)
      .map(({ sandboxId: _s, isScratch: _i, ...dto }) => dto);
  }

  async getProject(userId: string, id: string): Promise<ProjectDto | null> {
    const store = await this.storage.getStore("workspaces");
    const row = await store?.getById(id);
    if (!row || row.authorId !== userId) return null;
    const { sandboxId: _s, isScratch: _i, ...dto } = this.mapWorkspaceToProject(row);
    return dto;
  }

  async getProjectByWorkspaceUri(
    userId: string,
    workspaceUri: string,
  ): Promise<(ProjectDto & { sandboxId?: string | null }) | null> {
    const store = await this.storage.getStore("workspaces");
    if (!store) return null;
    const res = await store.list({ authorId: userId, perPage: false });
    for (const row of res.workspaces) {
      const mapped = this.mapWorkspaceToProject(row);
      if (mapped.workspaceUri === workspaceUri) {
        return mapped;
      }
    }
    return null;
  }

  async upsertProject(
    userId: string,
    input: {
      id: string;
      name: string;
      workspaceUri: string;
      repoUrl?: string | null;
      isScratch?: boolean;
      sandboxId?: string | null;
    },
  ): Promise<ProjectDto> {
    const store = await this.storage.getStore("workspaces");
    if (!store) throw OrchError.internal("Workspaces storage domain unavailable");

    const existing = await this.getProjectByWorkspaceUri(userId, input.workspaceUri);
    if (existing) {
      const updated = await store.update({
        id: existing.id,
        authorId: userId,
        metadata: {
          displayName: input.name,
          workspaceUri: input.workspaceUri,
          repoUrl: input.repoUrl ?? existing.repoUrl ?? null,
          sandboxId: input.sandboxId ?? existing.sandboxId ?? null,
          isScratch: input.isScratch ?? false,
        },
      });
      const { sandboxId: _s, isScratch: _i, ...dto } = this.mapWorkspaceToProject(updated);
      return dto;
    }

    const created = await store.create({
      workspace: {
        id: input.id,
        name: input.name,
        authorId: userId,
        metadata: {
          displayName: input.name,
          workspaceUri: input.workspaceUri,
          repoUrl: input.repoUrl ?? null,
          sandboxId: input.sandboxId ?? null,
          isScratch: input.isScratch ?? false,
        },
      },
    });
    const { sandboxId: _s, isScratch: _i, ...dto } = this.mapWorkspaceToProject(created);
    return dto;
  }

  async createProject(
    userId: string,
    req: CreateProjectRequestDto,
    meta: { id: string; workspaceUri: string; repoUrl?: string | null },
  ): Promise<ProjectDto> {
    return this.upsertProject(userId, {
      id: meta.id,
      name: req.name.trim(),
      workspaceUri: meta.workspaceUri,
      repoUrl: meta.repoUrl ?? null,
      isScratch: false,
    });
  }

  async setWorkspaceSandboxId(
    userId: string,
    workspaceUri: string,
    sandboxId: string,
  ): Promise<void> {
    const store = await this.storage.getStore("workspaces");
    if (!store) return;
    const existing = await this.getProjectByWorkspaceUri(userId, workspaceUri);
    if (existing) {
      await store.update({
        id: existing.id,
        authorId: userId,
        metadata: {
          displayName: existing.name,
          workspaceUri,
          repoUrl: existing.repoUrl ?? null,
          sandboxId,
          isScratch: workspaceUri === this.deps.defaultScratchWorkspace,
        },
      });
      return;
    }
    await store.create({
      workspace: {
        id: `ws-${Buffer.from(`${userId}:${workspaceUri}`).toString("base64url").slice(0, 24)}`,
        name: workspaceUri,
        authorId: userId,
        metadata: {
          displayName: "Scratch",
          workspaceUri,
          repoUrl: null,
          sandboxId,
          isScratch: workspaceUri === this.deps.defaultScratchWorkspace,
        },
      },
    });
  }

  async deleteProject(userId: string, id: string): Promise<boolean> {
    const store = await this.storage.getStore("workspaces");
    const row = await store?.getById(id);
    if (!row || row.authorId !== userId) return false;
    await store!.delete(id);
    return true;
  }

  async disposeAll(): Promise<void> {
    await this.controller.destroy().catch(() => undefined);
  }
}
