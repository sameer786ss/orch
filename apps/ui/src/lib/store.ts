import {
  isKnownAgentControllerEvent,
  type AgentControllerEvent,
  type AgentControllerSubscription,
  type MastraDBMessage,
  type MastraMessagePart,
} from "@mastra/client-js";
import type { AgentMode, ThinkingLevel } from "@orch/api-client";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  THINKING_LEVELS,
} from "@orch/protocol";
import { create } from "zustand";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { attachmentsToMastraFiles, type PlatformAttachmentInput } from "./files";
import { getOrchSessionClient, mastraClient } from "./mastraClient";
import { ORCH_AGENT_CONTROLLER_ID } from "@orch/protocol";
import { getActiveWorkspacePath } from "./projects";
import { queryClient, queryKeys } from "./queryClient";
import {
  addSentryBreadcrumb,
  captureSentryError,
  captureSentryMessage,
  syncSentryScopeContext,
} from "./sentry";
import { errorMessage, newId } from "./transport";

const MODEL_PREF_KEY = "orch.chat.model";
const THINKING_PREF_KEY = "orch.chat.thinking";

export interface TaskItemSnapshot {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
  activeForm: string;
}

export interface PendingApprovalItem {
  toolCallId: string;
  toolName: string;
  args?: Record<string, unknown>;
}

export interface PendingSuspensionItem {
  toolCallId: string;
  toolName: string;
  suspendPayload?: unknown;
}

const WRITE_TOOL_NAMES = new Set([
  "mastra_workspace_write_file",
  "mastra_workspace_edit_file",
  "mastra_workspace_apply_patch",
  "mastra_workspace_ast_edit",
  "mastra_workspace_delete",
]);

function readPref(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
  }
}

function parseThinkingLevel(raw: string | null | undefined): ThinkingLevel {
  return raw && (THINKING_LEVELS as readonly string[]).includes(raw)
    ? (raw as ThinkingLevel)
    : DEFAULT_THINKING_LEVEL;
}

interface SyncedSessionMeta {
  modeId?: AgentMode;
  modelId?: string;
  thinkingEffort?: ThinkingLevel;
  workspaceUri?: string;
}

let activeSubscription: AgentControllerSubscription | null = null;
let subscribedKey: string | null = null;
const createdSessions = new Set<string>();
const syncedSessions = new Map<string, SyncedSessionMeta>();

function closeActiveSubscription(): void {
  if (activeSubscription) {
    activeSubscription.unsubscribe();
    activeSubscription = null;
  }
  subscribedKey = null;
}

function resetModuleSessionState(): void {
  closeActiveSubscription();
  createdSessions.clear();
  syncedSessions.clear();
}

function extractWireErrorMessage(err: unknown): string {
  if (typeof err === "string" && err) return err;
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return errorMessage(err);
}

interface ChatState {
  currentSessionId: string;
  modeId: AgentMode;
  messages: MastraDBMessage[];
  activeMessage: MastraDBMessage | null;
  activeRev: number;
  activeToolOutputs: Record<string, string>;
  activeStartedAt: Record<string, number>;
  queuedSteers: string[];
  pendingApprovals: PendingApprovalItem[];
  pendingSuspensions: PendingSuspensionItem[];
  tasks: TaskItemSnapshot[];
  hasMoreMessages: boolean;
  nextPage: number;
  loadingEarlierMessages: boolean;
  streaming: boolean;
  stopped: boolean;
  notice: string | null;
  turnError: string | null;
  selectedModelId: string;
  thinkingEffort: ThinkingLevel;
  sessionTokens: { contextTokens: number; cachedTokens?: number; inputTokens?: number };
  error: string | null;
}

interface ChatActions {
  selectSession: (id: string, isRunningHint?: boolean) => Promise<void>;
  loadEarlierMessages: () => Promise<void>;
  newChat: () => void;
  branchSession: (threadId: string) => Promise<void>;
  deleteSession: (threadId: string) => Promise<void>;
  send: (text: string, attachments?: PlatformAttachmentInput[]) => Promise<boolean>;
  cancel: () => void;
  approveTool: (toolCallId: string, approved: boolean, alwaysAllowCategory?: boolean) => Promise<void>;
  respondToolSuspension: (toolCallId: string, resumeData: unknown) => Promise<void>;
  setSelectedModel: (id: string) => void;
  setThinkingEffort: (effort: ThinkingLevel) => void;
  switchMode: (modeId: AgentMode) => Promise<void>;
  dismissError: () => void;
  reset: () => void;
}

const initialState = (): ChatState => ({
  currentSessionId: newId(),
  modeId: "build",
  messages: [],
  activeMessage: null,
  activeRev: 0,
  activeToolOutputs: {},
  activeStartedAt: {},
  queuedSteers: [],
  pendingApprovals: [],
  pendingSuspensions: [],
  tasks: [],
  hasMoreMessages: false,
  nextPage: 0,
  loadingEarlierMessages: false,
  streaming: false,
  stopped: false,
  notice: null,
  turnError: null,
  selectedModelId: readPref(MODEL_PREF_KEY, DEFAULT_MODEL_ID),
  thinkingEffort: parseThinkingLevel(readPref(THINKING_PREF_KEY, DEFAULT_THINKING_LEVEL)),
  sessionTokens: { contextTokens: 0 },
  error: null,
});

function requireUserId(): string {
  const uid = useAuthStore.getState().user?.id;
  if (!uid) throw new Error("Not authenticated");
  return uid;
}

async function ensureSessionCreated(
  userId: string,
  threadId: string,
  workspaceUri: string,
) {
  const key = `${userId}:${threadId}`;
  const sc = getOrchSessionClient(userId, threadId);
  if (!createdSessions.has(key)) {
    await sc.create({
      resourceId: userId,
      threadId,
      tags: { workspaceUri },
    });
    createdSessions.add(key);
  }
  return sc;
}

function applyMessageUpdate(
  msg: MastraDBMessage,
  event: Extract<Extract<AgentControllerEvent, { type: "message_update" }>["event"], { type: string }>,
): MastraDBMessage {
  const parts = [...(msg.content.parts ?? [])];
  if (event.type === "text-delta") {
    const last = parts[parts.length - 1];
    if (last && last.type === "text") {
      parts[parts.length - 1] = { ...last, text: `${last.text}${event.delta}` };
    } else {
      parts.push({ type: "text", text: event.delta } as MastraMessagePart);
    }
  } else if (event.type === "reasoning-delta") {
    while (parts.length <= event.index) {
      parts.push({ type: "reasoning", reasoning: "" } as MastraMessagePart);
    }
    const target = parts[event.index] as { type: string; reasoning?: string };
    parts[event.index] = (
      target.type === "reasoning"
        ? { ...target, reasoning: `${target.reasoning ?? ""}${event.delta}` }
        : { type: "reasoning", reasoning: event.delta }
    ) as MastraMessagePart;
  } else if (event.type === "part") {
    while (parts.length <= event.index) {
      parts.push({ type: "step-start" } as MastraMessagePart);
    }
    parts[event.index] = event.part;
  }
  return {
    ...msg,
    content: {
      ...msg.content,
      parts,
    },
  };
}

function handleControllerEvent(threadId: string, raw: AgentControllerEvent): void {
  if (!isKnownAgentControllerEvent(raw)) return;
  const state = useChatStore.getState();
  if (state.currentSessionId !== threadId) return;
  const workspaceUri = getActiveWorkspacePath();

  useChatStore.setState((prev) => {
    switch (raw.type) {
      case "agent_start":
        return {
          streaming: true,
          stopped: false,
          notice: null,
          turnError: null,
          activeStartedAt: { ...prev.activeStartedAt, turn: Date.now() },
        };
      case "agent_end":
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget });
        return {
          streaming: false,
          stopped: raw.reason === "aborted",
          messages: prev.activeMessage ? [...prev.messages, prev.activeMessage] : prev.messages,
          activeMessage: null,
          activeRev: prev.activeMessage ? prev.activeRev + 1 : prev.activeRev,
        };
      case "message_start":
        if (raw.message.role === "user") {
          const optIdx = prev.messages.findIndex((m) => m.id.startsWith("opt-"));
          const nextMessages =
            optIdx >= 0
              ? prev.messages.map((m, i) => (i === optIdx ? raw.message : m))
              : prev.messages.some((m) => m.id === raw.message.id)
                ? prev.messages
                : [...prev.messages, raw.message];
          void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
          return { messages: nextMessages, queuedSteers: [] };
        }
        if (raw.message.role === "assistant") {
          const nextMessages =
            prev.activeMessage && prev.activeMessage.id !== raw.message.id
              ? [...prev.messages, prev.activeMessage]
              : prev.messages;
          return {
            messages: nextMessages,
            activeMessage: raw.message,
            activeRev: prev.activeRev + 1,
          };
        }
        return {};
      case "message_update": {
        let nextActive = prev.activeMessage;
        let nextMessages = prev.messages;
        let nextRev = prev.activeRev;
        if (prev.activeMessage && prev.activeMessage.id === raw.id) {
          nextActive = applyMessageUpdate(prev.activeMessage, raw.event);
          nextRev += 1;
        } else {
          const idx = prev.messages.findIndex((m) => m.id === raw.id);
          if (idx >= 0) {
            nextMessages = prev.messages.map((m, i) =>
              i === idx ? applyMessageUpdate(m, raw.event) : m,
            );
          }
        }
        let nextStarted = prev.activeStartedAt;
        if (raw.event.type === "part" && raw.event.part.type === "tool-invocation") {
          const inv = raw.event.part.toolInvocation;
          if (inv.toolCallId && !prev.activeStartedAt[inv.toolCallId]) {
            nextStarted = { ...prev.activeStartedAt, [inv.toolCallId]: Date.now() };
          }
          if (
            (inv.state === "result" || inv.state === "output-error") &&
            WRITE_TOOL_NAMES.has(inv.toolName)
          ) {
            void queryClient.invalidateQueries({ queryKey: ["files", workspaceUri] });
          }
        }
        return {
          activeMessage: nextActive,
          messages: nextMessages,
          activeRev: nextRev,
          activeStartedAt: nextStarted,
        };
      }
      case "message_end":
        if (prev.activeMessage && prev.activeMessage.id === raw.id) {
          return {
            messages: [...prev.messages, prev.activeMessage],
            activeMessage: null,
            activeRev: prev.activeRev + 1,
          };
        }
        return {};
      case "tool_start":
        return { activeStartedAt: { ...prev.activeStartedAt, [raw.toolCallId]: Date.now() } };
      case "tool_update":
        if (typeof raw.partialResult === "string") {
          return { activeToolOutputs: { ...prev.activeToolOutputs, [raw.toolCallId]: raw.partialResult } };
        }
        return {};
      case "shell_output":
        return {
          activeToolOutputs: {
            ...prev.activeToolOutputs,
            [raw.toolCallId]: `${prev.activeToolOutputs[raw.toolCallId] ?? ""}${raw.output}`,
          },
        };
      case "tool_end": {
        const nextOutputs = { ...prev.activeToolOutputs };
        delete nextOutputs[raw.toolCallId];
        return {
          activeToolOutputs: nextOutputs,
          pendingApprovals: prev.pendingApprovals.filter((a) => a.toolCallId !== raw.toolCallId),
          pendingSuspensions: prev.pendingSuspensions.filter((s) => s.toolCallId !== raw.toolCallId),
        };
      }
      case "tool_approval_required":
        if (prev.pendingApprovals.some((a) => a.toolCallId === raw.toolCallId)) return {};
        return {
          pendingApprovals: [
            ...prev.pendingApprovals,
            {
              toolCallId: raw.toolCallId,
              toolName: raw.toolName,
              args:
                raw.args && typeof raw.args === "object"
                  ? (raw.args as Record<string, unknown>)
                  : undefined,
            },
          ],
        };
      case "tool_suspended":
        if (prev.pendingSuspensions.some((s) => s.toolCallId === raw.toolCallId)) return {};
        return {
          pendingSuspensions: [
            ...prev.pendingSuspensions,
            {
              toolCallId: raw.toolCallId,
              toolName: raw.toolName,
              suspendPayload: raw.suspendPayload,
            },
          ],
        };
      case "tool_suspension_cancelled":
        return {
          pendingSuspensions: prev.pendingSuspensions.filter((s) => s.toolCallId !== raw.toolCallId),
        };
      case "task_updated":
        return {
          tasks: Array.isArray(raw.tasks)
            ? raw.tasks.map((t) => ({
                id: t.id,
                content: t.content,
                status: t.status,
                activeForm: t.activeForm,
              }))
            : [],
        };
      case "mode_changed":
        return { modeId: raw.modeId === "plan" ? "plan" : "build" };
      case "model_changed":
        return {
          selectedModelId: raw.modelId,
          thinkingEffort: parseThinkingLevel(raw.thinkingLevel),
        };
      case "usage_update": {
        const usage = raw.total ?? raw.usage;
        return {
          sessionTokens: {
            contextTokens: usage.totalTokens ?? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0),
            cachedTokens: usage.cachedInputTokens ?? 0,
            inputTokens: usage.promptTokens ?? 0,
          },
        };
      }
      case "thread_title_updated":
      case "om_thread_title_updated":
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
        return {};
      case "thread_deleted":
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
        if (raw.threadId === prev.currentSessionId) {
          return { messages: [], activeMessage: null, streaming: false };
        }
        return {};
      case "info":
        return { notice: raw.message };
      case "error": {
        const msg = extractWireErrorMessage(raw.error);
        return { turnError: msg, error: msg };
      }
      default:
        return {};
    }
  });
}

async function ensureSubscribed(
  userId: string,
  threadId: string,
  workspaceUri: string,
): Promise<ReturnType<typeof getOrchSessionClient>> {
  const key = `${userId}:${threadId}`;
  const sc = await ensureSessionCreated(userId, threadId, workspaceUri);
  if (activeSubscription && subscribedKey === key) {
    return sc;
  }
  closeActiveSubscription();
  const sub = await sc.subscribe({
    displayState: false,
    reconnect: true,
    onEvent: (ev) => handleControllerEvent(threadId, ev),
    onReconnect: () => {
      void sc.listMessages(threadId, {
        perPage: 80,
        page: 0,
        orderBy: { field: "createdAt", direction: "DESC" },
      }).then((res) => {
        if (useChatStore.getState().currentSessionId !== threadId) return;
        useChatStore.setState({
          messages: [...res.messages].reverse(),
          hasMoreMessages: res.hasMore,
        });
      });
    },
    onError: (err) => {
      if (useChatStore.getState().currentSessionId !== threadId) return;
      captureSentryError(err, { area: "chat", action: "subscribe_stream" });
    },
  });
  activeSubscription = sub;
  subscribedKey = key;
  return sc;
}

export const useChatStore = create<ChatState & ChatActions>((set, get) => ({
  ...initialState(),

  selectSession: async (id, isRunningHint = false) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    closeActiveSubscription();
    addSentryBreadcrumb("chat", "select session", { id });
    syncSentryScopeContext({ sessionId: id, workspace: workspaceUri });

    set({
      currentSessionId: id,
      messages: [],
      activeMessage: null,
      activeRev: 0,
      activeToolOutputs: {},
      activeStartedAt: {},
      queuedSteers: [],
      pendingApprovals: [],
      pendingSuspensions: [],
      tasks: [],
      hasMoreMessages: false,
      nextPage: 0,
      streaming: isRunningHint,
      stopped: false,
      notice: null,
      turnError: null,
      error: null,
    });

    try {
      const res = await mastraClient
        .getAgentController(ORCH_AGENT_CONTROLLER_ID)
        .session(userId)
        .listMessages(id, {
          perPage: 80,
          page: 0,
          orderBy: { field: "createdAt", direction: "DESC" },
        });

      if (get().currentSessionId !== id) return;
      set({
        messages: [...res.messages].reverse(),
        hasMoreMessages: res.hasMore,
        nextPage: 1,
      });

      if (isRunningHint || res.messages.length > 0) {
        const sc = isRunningHint
          ? await ensureSubscribed(userId, id, workspaceUri)
          : await ensureSessionCreated(userId, id, workspaceUri);
        const sessionState = await sc.state({ threadId: id }).catch(() => null);
        if (sessionState && get().currentSessionId === id) {
          const running = Boolean(sessionState.running);
          if (running && !isRunningHint) {
            void ensureSubscribed(userId, id, workspaceUri);
          }
          set((prev) => ({
            streaming: running,
            modeId:
              sessionState.modeId === "plan" || sessionState.modeId === "build"
                ? sessionState.modeId
                : prev.modeId,
            selectedModelId: sessionState.modelId || prev.selectedModelId,
            tasks: Array.isArray(sessionState.tasks) ? sessionState.tasks : prev.tasks,
          }));
        }
      }
    } catch (err) {
      captureSentryError(err, { area: "chat", action: "select_session" });
      set({
        streaming: false,
        error: errorMessage(err),
      });
    }
  },

  loadEarlierMessages: async () => {
    const { currentSessionId, hasMoreMessages, loadingEarlierMessages, nextPage } = get();
    if (!hasMoreMessages || loadingEarlierMessages) return;
    const userId = requireUserId();
    set({ loadingEarlierMessages: true });
    try {
      const res = await mastraClient
        .getAgentController(ORCH_AGENT_CONTROLLER_ID)
        .session(userId)
        .listMessages(currentSessionId, {
          perPage: 80,
          page: nextPage,
          orderBy: { field: "createdAt", direction: "DESC" },
        });
      set((prev) => {
        const older = [...res.messages].reverse();
        const seen = new Set(prev.messages.map((m) => m.id));
        return {
          messages: [...older.filter((m) => !seen.has(m.id)), ...prev.messages],
          hasMoreMessages: res.hasMore,
          nextPage: nextPage + 1,
          loadingEarlierMessages: false,
        };
      });
    } catch (err) {
      set({
        loadingEarlierMessages: false,
        error: errorMessage(err),
      });
    }
  },

  newChat: () => {
    closeActiveSubscription();
    useArtifactsStore.getState().dropWorkspaceTabs();
    const id = newId();
    addSentryBreadcrumb("chat", "new session", { id });
    set({
      currentSessionId: id,
      messages: [],
      activeMessage: null,
      activeRev: 0,
      activeToolOutputs: {},
      activeStartedAt: {},
      queuedSteers: [],
      pendingApprovals: [],
      pendingSuspensions: [],
      tasks: [],
      hasMoreMessages: false,
      nextPage: 0,
      streaming: false,
      stopped: false,
      notice: null,
      turnError: null,
      sessionTokens: { contextTokens: 0 },
      error: null,
    });
  },

  branchSession: async (sourceThreadId) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    try {
      const sc = await ensureSessionCreated(userId, sourceThreadId, workspaceUri);
      const cloned = await sc.cloneThread({ sourceThreadId });
      void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
      await get().selectSession(cloned.id);
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  },

  deleteSession: async (threadId) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    try {
      const sc = await ensureSessionCreated(userId, threadId, workspaceUri);
      await sc.deleteThread(threadId);
      createdSessions.delete(`${userId}:${threadId}`);
      syncedSessions.delete(`${userId}:${threadId}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
      if (get().currentSessionId === threadId) {
        get().newChat();
      }
    } catch (err) {
      captureSentryError(err, { area: "chat", action: "delete_session" });
      set({ error: errorMessage(err) });
    }
  },

  send: async (text, attachments = []) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    const {
      currentSessionId,
      modeId,
      selectedModelId,
      thinkingEffort,
      streaming,
    } = get();

    const optimisticId = `opt-${newId()}`;
    const optimisticParts: MastraMessagePart[] = [];
    if (text) {
      optimisticParts.push({ type: "text", text } as MastraMessagePart);
    }
    for (const att of attachments) {
      if (att.isImage && att.previewUrl) {
        optimisticParts.push({
          type: "file",
          data: att.previewUrl,
          mediaType: att.mime,
          filename: att.name,
        } as unknown as MastraMessagePart);
      }
    }

    if (streaming) {
      set((prev) => ({
        queuedSteers: [...prev.queuedSteers, text],
        error: null,
      }));
    } else {
      const optMsg: MastraDBMessage = {
        id: optimisticId,
        role: "user",
        createdAt: new Date(),
        threadId: currentSessionId,
        resourceId: userId,
        content: {
          format: 2,
          parts: optimisticParts,
        },
      };
      set((prev) => ({
        messages: [...prev.messages, optMsg],
        streaming: true,
        stopped: false,
        notice: null,
        turnError: null,
        error: null,
      }));
    }

    try {
      const [files, sc] = await Promise.all([
        attachmentsToMastraFiles(attachments),
        ensureSubscribed(userId, currentSessionId, workspaceUri),
      ]);

      const key = `${userId}:${currentSessionId}`;
      const prev = syncedSessions.get(key) ?? {};
      const syncOps: Promise<unknown>[] = [];
      if (prev.workspaceUri !== workspaceUri) {
        syncOps.push(sc.setState({ workspaceUri, thinkingLevel: thinkingEffort }));
      }
      if (prev.modeId !== modeId) {
        syncOps.push(sc.switchMode(modeId));
      }
      if (prev.modelId !== selectedModelId || prev.thinkingEffort !== thinkingEffort) {
        syncOps.push(sc.switchModel(selectedModelId, { thinkingLevel: thinkingEffort }));
      }
      if (syncOps.length > 0) {
        await Promise.all(syncOps);
        syncedSessions.set(key, {
          modeId,
          modelId: selectedModelId,
          thinkingEffort,
          workspaceUri,
        });
      }

      const payload = files.length > 0 ? { content: text, files } : text;
      const reqOpts = { requestContext: { workspaceUri } };
      if (streaming) {
        await sc.steer(payload, reqOpts);
      } else {
        await sc.sendMessage(payload, reqOpts);
      }
      return true;
    } catch (err) {
      captureSentryMessage(errorMessage(err), { area: "chat", action: "send" });
      set((prev) => ({
        messages: !streaming
          ? prev.messages.filter((m) => m.id !== optimisticId)
          : prev.messages,
        streaming: !streaming ? false : prev.streaming,
        queuedSteers: streaming ? prev.queuedSteers.slice(0, -1) : prev.queuedSteers,
        error: errorMessage(err),
      }));
      return false;
    }
  },

  cancel: () => {
    const userId = useAuthStore.getState().user?.id;
    const { currentSessionId } = get();
    if (!userId) return;
    void getOrchSessionClient(userId, currentSessionId)
      .abort()
      .catch((err) => captureSentryError(err, { area: "chat", action: "abort" }));
  },

  approveTool: async (toolCallId, approved, alwaysAllowCategory) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    const { currentSessionId } = get();
    try {
      const sc = await ensureSubscribed(userId, currentSessionId, workspaceUri);
      await sc.approveTool(
        toolCallId,
        approved,
        { alwaysAllowCategory },
      );
      set((prev) => ({
        pendingApprovals: prev.pendingApprovals.filter((a) => a.toolCallId !== toolCallId),
      }));
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  },

  respondToolSuspension: async (toolCallId, resumeData) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    const { currentSessionId } = get();
    try {
      const sc = await ensureSubscribed(userId, currentSessionId, workspaceUri);
      await sc.respondToToolSuspension(
        toolCallId,
        resumeData,
      );
      set((prev) => ({
        pendingSuspensions: prev.pendingSuspensions.filter((s) => s.toolCallId !== toolCallId),
      }));
    } catch (err) {
      set({ error: errorMessage(err) });
    }
  },

  setSelectedModel: (id) => {
    writePref(MODEL_PREF_KEY, id);
    set({ selectedModelId: id });
  },

  setThinkingEffort: (effort) => {
    writePref(THINKING_PREF_KEY, effort);
    set({ thinkingEffort: effort });
  },

  switchMode: async (modeId) => {
    set({ modeId });
    const userId = useAuthStore.getState().user?.id;
    const { currentSessionId } = get();
    if (!userId || !createdSessions.has(`${userId}:${currentSessionId}`)) return;
    await getOrchSessionClient(userId, currentSessionId)
      .switchMode(modeId)
      .catch(() => undefined);
  },

  dismissError: () => {
    set({ error: null });
  },

  reset: () => {
    resetModuleSessionState();
    set(initialState());
  },
}));

registerAuthResetHandler(() => useChatStore.getState().reset());
