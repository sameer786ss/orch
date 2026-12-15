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
  extractUserMessageText,
  formatApprovalDetail,
  hasRenderableMessageParts,
  inferToolDisplay,
  isWorkspaceWriteTool,
  mergeMessagePreservingContent,
  normalizeMastraMessage,
  normalizeMastraMessages,
  upsertMastraMessage,
  type ToolDisplayInfo,
} from "@orch/protocol";
import { create } from "zustand";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { attachmentsToMastraFiles, type PlatformAttachmentInput } from "./files";
import { getOrchSessionClient } from "./mastraClient";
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
  display?: ToolDisplayInfo;
  detail?: string | null;
}

export interface PendingSuspensionItem {
  toolCallId: string;
  toolName: string;
  suspendPayload?: unknown;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
  parts: MastraMessagePart[];
  createdAt: number;
  status: "sending" | "queued";
}

export interface OmProgressSnapshot {
  status: "idle" | "observing" | "reflecting";
  pendingTokens: number;
  threshold: number;
  observationTokens: number;
  reflectionThreshold: number;
}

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

function extractClonedThreadId(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.id === "string" && rec.id.trim()) return rec.id;
  if (typeof rec.threadId === "string" && rec.threadId.trim()) return rec.threadId;
  if (rec.thread && typeof rec.thread === "object") {
    const t = rec.thread as Record<string, unknown>;
    if (typeof t.id === "string" && t.id.trim()) return t.id;
  }
  return null;
}

function parsePendingApprovals(raw: unknown): PendingApprovalItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PendingApprovalItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.toolCallId !== "string" || typeof rec.toolName !== "string") continue;
    const args =
      rec.args && typeof rec.args === "object" && !Array.isArray(rec.args)
        ? (rec.args as Record<string, unknown>)
        : undefined;
    const display =
      rec.display && typeof rec.display === "object" && !Array.isArray(rec.display)
        ? (rec.display as ToolDisplayInfo)
        : inferToolDisplay(rec.toolName, args);
    const detail =
      typeof rec.detail === "string" ? rec.detail : formatApprovalDetail(args);
    out.push({
      toolCallId: rec.toolCallId,
      toolName: rec.toolName,
      args,
      display,
      detail,
    });
  }
  return out;
}

function parsePendingSuspensions(raw: unknown): PendingSuspensionItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PendingSuspensionItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.toolCallId !== "string" || typeof rec.toolName !== "string") continue;
    out.push({
      toolCallId: rec.toolCallId,
      toolName: rec.toolName,
      suspendPayload: rec.suspendPayload,
    });
  }
  return out;
}

function parseOmProgress(raw: unknown): OmProgressSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawStatus = rec.status;
  const status: OmProgressSnapshot["status"] =
    rawStatus === "observing" || rawStatus === "reflecting" ? rawStatus : "idle";
  const pendingTokens = typeof rec.pendingTokens === "number" ? rec.pendingTokens : 0;
  const threshold = typeof rec.threshold === "number" ? rec.threshold : 0;
  const observationTokens = typeof rec.observationTokens === "number" ? rec.observationTokens : 0;
  const reflectionThreshold = typeof rec.reflectionThreshold === "number" ? rec.reflectionThreshold : 0;
  if (status === "idle" && pendingTokens <= 0 && threshold <= 0 && observationTokens <= 0) {
    return null;
  }
  return {
    status,
    pendingTokens,
    threshold,
    observationTokens,
    reflectionThreshold,
  };
}

function extractContextTokensFromState(
  rawState: Record<string, unknown> | null,
  omProgress: OmProgressSnapshot | null,
): ChatState["sessionTokens"] | null {
  const cu = rawState?.contextUsage;
  if (cu && typeof cu === "object" && !Array.isArray(cu)) {
    const rec = cu as Record<string, unknown>;
    const inp = typeof rec.promptTokens === "number" ? rec.promptTokens : 0;
    const out = typeof rec.completionTokens === "number" ? rec.completionTokens : 0;
    const tot = typeof rec.totalTokens === "number" ? rec.totalTokens : inp + out;
    const cached = typeof rec.cachedInputTokens === "number" ? rec.cachedInputTokens : 0;
    if (inp > 0 || out > 0 || tot > 0) {
      return {
        contextTokens: tot > 0 ? tot : inp + out,
        cachedTokens: cached,
        inputTokens: inp,
        outputTokens: out,
      };
    }
  }
  if (omProgress && omProgress.pendingTokens + omProgress.observationTokens > 0) {
    return {
      contextTokens: omProgress.pendingTokens + omProgress.observationTokens,
    };
  }
  return null;
}

function extractThinkingFromState(rawState: Record<string, unknown> | null): string | undefined {
  const settings = rawState?.settings;
  if (settings && typeof settings === "object" && !Array.isArray(settings)) {
    const tl = (settings as Record<string, unknown>).thinkingLevel;
    if (typeof tl === "string" && tl) return tl;
  }
  return typeof rawState?.thinkingLevel === "string" && rawState.thinkingLevel
    ? rawState.thinkingLevel
    : undefined;
}

interface SyncedSessionMeta {
  modeId?: AgentMode;
  modelId?: string;
  thinkingEffort?: ThinkingLevel;
  workspaceUri?: string;
}

type DeltaEvent = Extract<
  AgentControllerEvent,
  { type: "message_update" | "tool_update" | "shell_output" }
>;

let activeSubscription: AgentControllerSubscription | null = null;
let subscribedKey: string | null = null;
const createdSessions = new Set<string>();
const syncedSessions = new Map<string, SyncedSessionMeta>();

let pendingDeltaThreadId: string | null = null;
let pendingDeltas: DeltaEvent[] = [];
let pendingDeltaRafId: number | null = null;

function scheduleFrame(fn: () => void): number {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    return window.requestAnimationFrame(fn);
  }
  return setTimeout(fn, 16) as unknown as number;
}

function cancelFrame(id: number): void {
  if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(id);
  } else {
    clearTimeout(id);
  }
}

function clearPendingDeltas(): void {
  if (pendingDeltaRafId !== null) {
    cancelFrame(pendingDeltaRafId);
    pendingDeltaRafId = null;
  }
  pendingDeltaThreadId = null;
  pendingDeltas = [];
}

function closeActiveSubscription(): void {
  clearPendingDeltas();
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

function popMatchedQueuedMessage(
  queue: readonly QueuedMessageItem[],
  incoming: MastraDBMessage,
): { remaining: QueuedMessageItem[]; matched: QueuedMessageItem | null } {
  if (queue.length === 0) {
    return { remaining: queue as QueuedMessageItem[], matched: null };
  }
  const incomingText = extractUserMessageText(incoming);
  let matchIdx = -1;
  if (incomingText) {
    matchIdx = queue.findIndex((item) => item.text.trim() === incomingText);
  }
  if (matchIdx < 0) {
    matchIdx = 0;
  }
  return {
    remaining: queue.filter((_, idx) => idx !== matchIdx),
    matched: queue[matchIdx] ?? null,
  };
}

interface ChatState {
  currentSessionId: string;
  modeId: AgentMode;
  messages: MastraDBMessage[];
  activeMessage: MastraDBMessage | null;
  activeToolOutputs: Record<string, string>;
  activeStartedAt: Record<string, number>;
  queuedMessages: QueuedMessageItem[];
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
  sessionTokens: {
    contextTokens: number;
    cachedTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
  };
  omProgress: OmProgressSnapshot | null;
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
  activeToolOutputs: {},
  activeStartedAt: {},
  queuedMessages: [],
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
  omProgress: null,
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
  const parts = [...(msg.content?.parts ?? [])];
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
      format: msg.content?.format ?? 2,
      parts,
    },
  };
}

function flushPendingDeltas(): void {
  if (pendingDeltaRafId !== null) {
    cancelFrame(pendingDeltaRafId);
    pendingDeltaRafId = null;
  }
  if (pendingDeltas.length === 0) {
    pendingDeltaThreadId = null;
    return;
  }

  const targetThreadId = pendingDeltaThreadId;
  const batch = pendingDeltas;
  pendingDeltaThreadId = null;
  pendingDeltas = [];

  if (!targetThreadId || useChatStore.getState().currentSessionId !== targetThreadId) {
    return;
  }

  const workspaceUri = getActiveWorkspacePath();
  let shouldInvalidateFiles = false;

  useChatStore.setState((prev) => {
    if (prev.currentSessionId !== targetThreadId) return {};

    let nextActive = prev.activeMessage;
    let nextMessages = prev.messages;
    let nextStarted = prev.activeStartedAt;
    let nextOutputs = prev.activeToolOutputs;

    let activeChanged = false;
    let messagesChanged = false;
    let startedChanged = false;
    let outputsChanged = false;

    for (const raw of batch) {
      if (raw.type === "message_update") {
        if (nextActive && nextActive.id === raw.id) {
          nextActive = applyMessageUpdate(nextActive, raw.event);
          activeChanged = true;
        } else {
          const idx = nextMessages.findIndex((m) => m.id === raw.id);
          if (idx >= 0) {
            if (!messagesChanged) {
              nextMessages = [...nextMessages];
              messagesChanged = true;
            }
            nextMessages[idx] = applyMessageUpdate(nextMessages[idx], raw.event);
          }
        }

        if (raw.event.type === "part" && raw.event.part.type === "tool-invocation") {
          const inv = raw.event.part.toolInvocation;
          if (inv.toolCallId && !nextStarted[inv.toolCallId]) {
            if (!startedChanged) {
              nextStarted = { ...nextStarted };
              startedChanged = true;
            }
            nextStarted[inv.toolCallId] = Date.now();
          }
          if (
            (inv.state === "result" || inv.state === "output-error") &&
            isWorkspaceWriteTool(inv.toolName)
          ) {
            shouldInvalidateFiles = true;
          }
        }
      } else if (raw.type === "tool_update") {
        if (typeof raw.partialResult === "string") {
          if (!outputsChanged) {
            nextOutputs = { ...nextOutputs };
            outputsChanged = true;
          }
          nextOutputs[raw.toolCallId] = raw.partialResult;
        }
      } else if (raw.type === "shell_output") {
        if (!outputsChanged) {
          nextOutputs = { ...nextOutputs };
          outputsChanged = true;
        }
        nextOutputs[raw.toolCallId] = `${nextOutputs[raw.toolCallId] ?? ""}${raw.output}`;
      }
    }

    if (!activeChanged && !messagesChanged && !startedChanged && !outputsChanged) {
      return {};
    }

    const patch: Partial<ChatState> = {};
    if (activeChanged) patch.activeMessage = nextActive;
    if (messagesChanged) patch.messages = nextMessages;
    if (startedChanged) patch.activeStartedAt = nextStarted;
    if (outputsChanged) patch.activeToolOutputs = nextOutputs;
    return patch;
  });

  if (shouldInvalidateFiles) {
    void queryClient.invalidateQueries({ queryKey: ["files", workspaceUri] });
  }
}

function enqueueDeltaEvent(threadId: string, event: DeltaEvent): void {
  if (pendingDeltaThreadId && pendingDeltaThreadId !== threadId) {
    flushPendingDeltas();
  }
  pendingDeltaThreadId = threadId;
  pendingDeltas.push(event);
  if (pendingDeltaRafId === null) {
    pendingDeltaRafId = scheduleFrame(() => {
      pendingDeltaRafId = null;
      flushPendingDeltas();
    });
  }
}

function handleControllerEvent(threadId: string, raw: AgentControllerEvent): void {
  const state = useChatStore.getState();
  if (state.currentSessionId !== threadId) return;

  const rawType = (raw as { type?: string }).type;
  if (rawType === "follow_up_queued") {
    useChatStore.setState((prev) => {
      const sendingIdx = prev.queuedMessages.findIndex((item) => item.status === "sending");
      if (sendingIdx < 0) return {};
      const nextQueue = [...prev.queuedMessages];
      nextQueue[sendingIdx] = { ...nextQueue[sendingIdx], status: "queued" };
      return { queuedMessages: nextQueue };
    });
    return;
  }

  if (!isKnownAgentControllerEvent(raw)) return;

  if (
    raw.type === "message_update" ||
    raw.type === "tool_update" ||
    raw.type === "shell_output"
  ) {
    enqueueDeltaEvent(threadId, raw);
    return;
  }

  // Flush any buffered deltas synchronously before applying structural lifecycle events
  // so message ordering, final tokens, and tool outputs are never lost or reordered.
  flushPendingDeltas();

  const workspaceUri = getActiveWorkspacePath();

  useChatStore.setState((prev) => {
    if (prev.currentSessionId !== threadId) return {};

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
          messages: prev.activeMessage
            ? upsertMastraMessage(prev.messages, prev.activeMessage)
            : prev.messages,
          activeMessage: null,
          queuedMessages: raw.reason === "aborted" ? [] : prev.queuedMessages,
        };
      case "message_start": {
        const normalized = normalizeMastraMessage(raw.message);
        if (!normalized) return {};

        if (normalized.role === "user") {
          const baseMessages = prev.activeMessage
            ? upsertMastraMessage(prev.messages, prev.activeMessage)
            : prev.messages;
          const optIdx = baseMessages.findIndex((m) => m.id.startsWith("opt-"));
          let nextMessages: MastraDBMessage[];
          let nextQueued = prev.queuedMessages;

          if (optIdx >= 0) {
            const optMsg = baseMessages[optIdx];
            const reconciled = mergeMessagePreservingContent(optMsg, normalized);
            const withoutDup = baseMessages.filter(
              (m, i) => i === optIdx || m.id !== reconciled.id,
            );
            nextMessages = withoutDup.map((m) =>
              m.id === optMsg.id ? reconciled : m,
            );
          } else {
            const popped = popMatchedQueuedMessage(prev.queuedMessages, normalized);
            nextQueued = popped.remaining;
            let reconciled = normalized;
            if (!hasRenderableMessageParts(normalized) && popped.matched && popped.matched.parts.length > 0) {
              reconciled = {
                ...normalized,
                content: {
                  ...normalized.content,
                  format: normalized.content?.format ?? 2,
                  parts: popped.matched.parts,
                },
              };
            }
            nextMessages = upsertMastraMessage(baseMessages, reconciled);
          }

          void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
          return {
            messages: nextMessages,
            activeMessage: null,
            queuedMessages: nextQueued,
          };
        }

        if (normalized.role === "assistant") {
          const nextMessages =
            prev.activeMessage && prev.activeMessage.id !== normalized.id
              ? upsertMastraMessage(prev.messages, prev.activeMessage)
              : prev.messages;
          return {
            messages: nextMessages,
            activeMessage: normalized,
          };
        }
        return {};
      }
      case "message_end": {
        const rawEndMsg = (raw as { message?: MastraDBMessage }).message;
        const normalizedEnd = rawEndMsg ? normalizeMastraMessage(rawEndMsg) : null;
        if (prev.activeMessage && prev.activeMessage.id === raw.id) {
          const finalMsg = normalizedEnd
            ? mergeMessagePreservingContent(prev.activeMessage, normalizedEnd)
            : prev.activeMessage;
          return {
            messages: upsertMastraMessage(prev.messages, finalMsg),
            activeMessage: null,
          };
        }
        if (normalizedEnd) {
          return {
            messages: upsertMastraMessage(prev.messages, normalizedEnd),
          };
        }
        return {};
      }
      case "tool_start":
        return { activeStartedAt: { ...prev.activeStartedAt, [raw.toolCallId]: Date.now() } };
      case "tool_end": {
        const nextOutputs = { ...prev.activeToolOutputs };
        delete nextOutputs[raw.toolCallId];
        return {
          activeToolOutputs: nextOutputs,
          pendingApprovals: prev.pendingApprovals.filter((a) => a.toolCallId !== raw.toolCallId),
          pendingSuspensions: prev.pendingSuspensions.filter((s) => s.toolCallId !== raw.toolCallId),
        };
      }
      case "tool_approval_required": {
        if (prev.pendingApprovals.some((a) => a.toolCallId === raw.toolCallId)) return {};
        const enriched = raw as typeof raw & {
          display?: ToolDisplayInfo;
          detail?: string | null;
        };
        const args =
          raw.args && typeof raw.args === "object" && !Array.isArray(raw.args)
            ? (raw.args as Record<string, unknown>)
            : undefined;
        return {
          pendingApprovals: [
            ...prev.pendingApprovals,
            {
              toolCallId: raw.toolCallId,
              toolName: raw.toolName,
              args,
              display: enriched.display ?? inferToolDisplay(raw.toolName, args),
              detail:
                typeof enriched.detail === "string"
                  ? enriched.detail
                  : formatApprovalDetail(args),
            },
          ],
        };
      }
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
        const u = raw.usage;
        const inp = u?.promptTokens ?? 0;
        const out = u?.completionTokens ?? 0;
        const tot = u?.totalTokens ?? inp + out;
        if (inp <= 0 && out <= 0 && tot <= 0) return {};
        return {
          sessionTokens: {
            contextTokens: tot > 0 ? tot : inp + out,
            cachedTokens: u?.cachedInputTokens ?? 0,
            inputTokens: inp,
            outputTokens: out,
          },
        };
      }
      case "om_status": {
        const active = raw.windows?.active;
        const msgTok = active?.messages?.tokens ?? 0;
        const msgThresh = active?.messages?.threshold ?? 0;
        const obsTok = active?.observations?.tokens ?? 0;
        const obsThresh = active?.observations?.threshold ?? 0;
        const prevStatus = prev.omProgress?.status;
        const status: OmProgressSnapshot["status"] =
          raw.windows?.buffered?.reflection?.status === "running"
            ? "reflecting"
            : raw.windows?.buffered?.observations?.status === "running"
              ? "observing"
              : prevStatus === "observing" || prevStatus === "reflecting"
                ? prevStatus
                : "idle";
        return {
          omProgress: {
            status,
            pendingTokens: msgTok,
            threshold: msgThresh,
            observationTokens: obsTok,
            reflectionThreshold: obsThresh,
          },
        };
      }
      case "om_observation_start": {
        const status: OmProgressSnapshot["status"] =
          raw.operationType === "reflection" ? "reflecting" : "observing";
        return {
          omProgress: {
            status,
            pendingTokens: prev.omProgress?.pendingTokens ?? raw.tokensToObserve ?? 0,
            threshold: prev.omProgress?.threshold ?? 0,
            observationTokens: prev.omProgress?.observationTokens ?? 0,
            reflectionThreshold: prev.omProgress?.reflectionThreshold ?? 0,
          },
        };
      }
      case "om_observation_end": {
        const prevPending = prev.omProgress?.pendingTokens ?? raw.tokensObserved ?? 0;
        const prevObs = prev.omProgress?.observationTokens ?? 0;
        const nextObs = raw.observationTokens ?? prevObs;
        const prevCtx = prev.sessionTokens.contextTokens;
        const nextCtx =
          prevCtx > 0
            ? Math.max(nextObs, prevCtx - prevPending + (nextObs - prevObs))
            : nextObs;
        return {
          omProgress: {
            status: "idle",
            pendingTokens: 0,
            threshold: prev.omProgress?.threshold ?? 0,
            observationTokens: nextObs,
            reflectionThreshold: prev.omProgress?.reflectionThreshold ?? 0,
          },
          sessionTokens:
            prevCtx > 0 || nextObs > 0 ? { contextTokens: nextCtx } : prev.sessionTokens,
        };
      }
      case "om_reflection_start":
        return {
          omProgress: {
            status: "reflecting",
            pendingTokens: prev.omProgress?.pendingTokens ?? 0,
            threshold: prev.omProgress?.threshold ?? 0,
            observationTokens: prev.omProgress?.observationTokens ?? raw.tokensToReflect ?? 0,
            reflectionThreshold: prev.omProgress?.reflectionThreshold ?? 0,
          },
        };
      case "om_reflection_end": {
        const prevObs = prev.omProgress?.observationTokens ?? 0;
        const nextObs = raw.compressedTokens ?? prevObs;
        const prevCtx = prev.sessionTokens.contextTokens;
        const saved = Math.max(0, prevObs - nextObs);
        const nextCtx = prevCtx > 0 ? Math.max(nextObs, prevCtx - saved) : nextObs;
        return {
          omProgress: {
            status: "idle",
            pendingTokens: prev.omProgress?.pendingTokens ?? 0,
            threshold: prev.omProgress?.threshold ?? 0,
            observationTokens: nextObs,
            reflectionThreshold: prev.omProgress?.reflectionThreshold ?? 0,
          },
          sessionTokens:
            prevCtx > 0 || nextObs > 0 ? { contextTokens: nextCtx } : prev.sessionTokens,
        };
      }
      case "om_observation_failed":
      case "om_reflection_failed":
        return prev.omProgress ? { omProgress: { ...prev.omProgress, status: "idle" } } : {};
      case "thread_title_updated":
      case "om_thread_title_updated":
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
        return {};
      case "thread_deleted":
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
        if (raw.threadId === prev.currentSessionId) {
          clearPendingDeltas();
          return {
            messages: [],
            activeMessage: null,
            queuedMessages: [],
            streaming: false,
            sessionTokens: { contextTokens: 0 },
            omProgress: null,
          };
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
      clearPendingDeltas();
      void Promise.all([
        sc.listMessages(threadId, {
          perPage: 80,
          page: 0,
          orderBy: { field: "createdAt", direction: "DESC" },
        }),
        sc.state({ threadId }).catch(() => null),
      ]).then(([res, sessionState]) => {
        if (useChatStore.getState().currentSessionId !== threadId) return;
        const normalized = normalizeMastraMessages([...res.messages].reverse());
        const normalizedIds = new Set(normalized.map((m) => m.id));
        const rawState = sessionState as Record<string, unknown> | null;
        const running = sessionState ? Boolean(sessionState.running) : undefined;
        const approvals = parsePendingApprovals(rawState?.pendingApprovals);
        const suspensions = parsePendingSuspensions(rawState?.pendingSuspensions);
        const hydratedOm = parseOmProgress(rawState?.omProgress);
        const hydratedTokens = extractContextTokensFromState(rawState, hydratedOm);
        const rawThinking = extractThinkingFromState(rawState);
        useChatStore.setState((prev) => {
          const keepActive =
            prev.activeMessage &&
            !normalizedIds.has(prev.activeMessage.id) &&
            (running ?? prev.streaming);
          return {
            messages: normalized,
            activeMessage: keepActive ? prev.activeMessage : null,
            hasMoreMessages: res.hasMore,
            streaming: running ?? prev.streaming,
            pendingApprovals: approvals ?? prev.pendingApprovals,
            pendingSuspensions: suspensions ?? prev.pendingSuspensions,
            selectedModelId: sessionState?.modelId || prev.selectedModelId,
            thinkingEffort: rawThinking ? parseThinkingLevel(rawThinking) : prev.thinkingEffort,
            omProgress: hydratedOm ?? prev.omProgress,
            sessionTokens: hydratedTokens ?? prev.sessionTokens,
          };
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
      activeToolOutputs: {},
      activeStartedAt: {},
      queuedMessages: [],
      pendingApprovals: [],
      pendingSuspensions: [],
      tasks: [],
      hasMoreMessages: false,
      nextPage: 0,
      streaming: isRunningHint,
      stopped: false,
      notice: null,
      turnError: null,
      sessionTokens: { contextTokens: 0 },
      omProgress: null,
      error: null,
    });

    try {
      const res = await getOrchSessionClient(userId, id).listMessages(id, {
        perPage: 80,
        page: 0,
        orderBy: { field: "createdAt", direction: "DESC" },
      });

      if (get().currentSessionId !== id) return;
      set({
        messages: normalizeMastraMessages([...res.messages].reverse()),
        hasMoreMessages: res.hasMore,
        nextPage: 1,
      });

      if (isRunningHint || res.messages.length > 0) {
        const sc = isRunningHint
          ? await ensureSubscribed(userId, id, workspaceUri)
          : await ensureSessionCreated(userId, id, workspaceUri);
        const sessionState = await sc.state({ threadId: id }).catch(() => null);
        if (sessionState && get().currentSessionId === id) {
          const rawState = sessionState as Record<string, unknown>;
          const running = Boolean(sessionState.running);
          const approvals = parsePendingApprovals(rawState.pendingApprovals);
          const suspensions = parsePendingSuspensions(rawState.pendingSuspensions);
          const hasPendingInteraction =
            (approvals && approvals.length > 0) || (suspensions && suspensions.length > 0);
          if ((running || hasPendingInteraction) && !isRunningHint) {
            void ensureSubscribed(userId, id, workspaceUri);
          }
          const resolvedMode: AgentMode =
            sessionState.modeId === "plan" || sessionState.modeId === "build"
              ? sessionState.modeId
              : get().modeId;
          const resolvedModel = sessionState.modelId || get().selectedModelId;
          const rawThinking = extractThinkingFromState(rawState);
          const resolvedThinking = rawThinking
            ? parseThinkingLevel(rawThinking)
            : get().thinkingEffort;
          const hydratedOm = parseOmProgress(rawState.omProgress);
          const hydratedTokens = extractContextTokensFromState(rawState, hydratedOm);
          syncedSessions.set(`${userId}:${id}`, {
            modeId: resolvedMode,
            modelId: resolvedModel,
            thinkingEffort: resolvedThinking,
            workspaceUri,
          });
          set((prev) => ({
            streaming: running,
            modeId: resolvedMode,
            selectedModelId: resolvedModel,
            thinkingEffort: resolvedThinking,
            tasks: Array.isArray(sessionState.tasks) ? sessionState.tasks : prev.tasks,
            pendingApprovals: approvals ?? prev.pendingApprovals,
            pendingSuspensions: suspensions ?? prev.pendingSuspensions,
            omProgress: hydratedOm ?? prev.omProgress,
            sessionTokens: hydratedTokens ?? prev.sessionTokens,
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
      const res = await getOrchSessionClient(userId, currentSessionId).listMessages(
        currentSessionId,
        {
          perPage: 80,
          page: nextPage,
          orderBy: { field: "createdAt", direction: "DESC" },
        },
      );
      if (get().currentSessionId !== currentSessionId) return;
      set((prev) => {
        const older = normalizeMastraMessages([...res.messages].reverse());
        const seen = new Set(prev.messages.map((m) => m.id));
        if (prev.activeMessage) seen.add(prev.activeMessage.id);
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
      activeToolOutputs: {},
      activeStartedAt: {},
      queuedMessages: [],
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
      omProgress: null,
      error: null,
    });
  },

  branchSession: async (sourceThreadId) => {
    const userId = requireUserId();
    const workspaceUri = getActiveWorkspacePath();
    try {
      // Use a dedicated session handle for cloning so the source thread's session
      // is never rebound away from sourceThreadId.
      const branchOpSessionId = `branch-${newId()}`;
      const branchClient = getOrchSessionClient(userId, branchOpSessionId);
      await branchClient.create({
        resourceId: userId,
        tags: { workspaceUri },
      });
      await branchClient.setState({ workspaceUri });

      const clonedRaw = await branchClient.cloneThread({
        sourceThreadId,
        metadata: { workspaceUri },
      } as Parameters<typeof branchClient.cloneThread>[0]);

      const clonedThreadId = extractClonedThreadId(clonedRaw);
      if (!clonedThreadId) {
        throw new Error("Server did not return a branched thread ID");
      }

      // Bind the cloned thread to its own session with workspaceUri tags & state so
      // listThreads({ tags: { workspaceUri } }) and dynamic workspace resolution always match.
      const clonedClient = await ensureSessionCreated(userId, clonedThreadId, workspaceUri);
      await clonedClient.setState({ workspaceUri }).catch(() => undefined);

      await queryClient.invalidateQueries({ queryKey: queryKeys.threads(workspaceUri) });
      await get().selectSession(clonedThreadId);
    } catch (err) {
      captureSentryError(err, { area: "chat", action: "branch_session" });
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
      streaming: wasStreaming,
    } = get();

    const optimisticId = `opt-${newId()}`;
    const queueId = `q-${newId()}`;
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

    if (wasStreaming) {
      const queuedItem: QueuedMessageItem = {
        id: queueId,
        text,
        parts: optimisticParts,
        createdAt: Date.now(),
        status: "sending",
      };
      set((prev) => ({
        queuedMessages: [...prev.queuedMessages, queuedItem],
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
      const prevMeta = syncedSessions.get(key) ?? {};
      const syncOps: Promise<unknown>[] = [];
      if (
        prevMeta.workspaceUri !== workspaceUri ||
        prevMeta.thinkingEffort !== thinkingEffort ||
        prevMeta.modelId !== selectedModelId
      ) {
        syncOps.push(
          sc.setState({
            workspaceUri,
            thinkingLevel: thinkingEffort,
            currentModelId: selectedModelId,
          }),
        );
      }
      if (prevMeta.modeId !== modeId) {
        syncOps.push(sc.switchMode(modeId));
      }
      if (prevMeta.modelId !== selectedModelId || prevMeta.thinkingEffort !== thinkingEffort) {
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
      if (wasStreaming) {
        await sc.followUp(payload, reqOpts);
        set((prev) => {
          const idx = prev.queuedMessages.findIndex(
            (item) => item.id === queueId && item.status === "sending",
          );
          if (idx < 0) return {};
          const nextQueue = [...prev.queuedMessages];
          nextQueue[idx] = { ...nextQueue[idx], status: "queued" };
          return { queuedMessages: nextQueue };
        });
      } else {
        await sc.sendMessage(payload, reqOpts);
      }
      return true;
    } catch (err) {
      captureSentryMessage(errorMessage(err), { area: "chat", action: "send" });
      set((prev) => ({
        messages: !wasStreaming
          ? prev.messages.filter((m) => m.id !== optimisticId)
          : prev.messages,
        streaming: !wasStreaming ? false : prev.streaming,
        queuedMessages: wasStreaming
          ? prev.queuedMessages.filter((item) => item.id !== queueId)
          : prev.queuedMessages,
        error: errorMessage(err),
      }));
      return false;
    }
  },

  cancel: () => {
    const userId = useAuthStore.getState().user?.id;
    const { currentSessionId } = get();
    if (!userId) return;
    flushPendingDeltas();
    const sc = getOrchSessionClient(userId, currentSessionId);
    void sc
      .abort()
      .then(async () => {
        const sessionState = await sc.state({ threadId: currentSessionId }).catch(() => null);
        if (sessionState && !sessionState.running && get().currentSessionId === currentSessionId) {
          set((prev) => ({
            streaming: false,
            stopped: true,
            messages: prev.activeMessage
              ? upsertMastraMessage(prev.messages, prev.activeMessage)
              : prev.messages,
            activeMessage: null,
            queuedMessages: [],
          }));
        }
      })
      .catch((err) => {
        captureSentryError(err, { area: "chat", action: "abort" });
        if (get().currentSessionId === currentSessionId) {
          set((prev) => ({
            streaming: false,
            stopped: true,
            messages: prev.activeMessage
              ? upsertMastraMessage(prev.messages, prev.activeMessage)
              : prev.messages,
            activeMessage: null,
            queuedMessages: [],
          }));
        }
      });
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
    const prevThinking = get().thinkingEffort;
    set({ selectedModelId: id });
    const userId = useAuthStore.getState().user?.id;
    const { currentSessionId } = get();
    const key = userId ? `${userId}:${currentSessionId}` : null;
    if (!userId || !key || !createdSessions.has(key)) return;
    const sc = getOrchSessionClient(userId, currentSessionId);
    void Promise.all([
      sc.setState({ currentModelId: id }),
      sc.switchModel(id, { thinkingLevel: prevThinking }),
    ])
      .then(() => {
        const cur = syncedSessions.get(key) ?? {};
        syncedSessions.set(key, { ...cur, modelId: id, thinkingEffort: prevThinking });
      })
      .catch(() => undefined);
  },

  setThinkingEffort: (effort) => {
    writePref(THINKING_PREF_KEY, effort);
    const modelId = get().selectedModelId;
    set({ thinkingEffort: effort });
    const userId = useAuthStore.getState().user?.id;
    const { currentSessionId } = get();
    const key = userId ? `${userId}:${currentSessionId}` : null;
    if (!userId || !key || !createdSessions.has(key)) return;
    const sc = getOrchSessionClient(userId, currentSessionId);
    void Promise.all([
      sc.setState({ thinkingLevel: effort }),
      sc.switchModel(modelId, { thinkingLevel: effort }),
    ])
      .then(() => {
        const cur = syncedSessions.get(key) ?? {};
        syncedSessions.set(key, { ...cur, modelId, thinkingEffort: effort });
      })
      .catch(() => undefined);
  },

  switchMode: async (modeId) => {
    set({ modeId });
    const userId = useAuthStore.getState().user?.id;
    const { currentSessionId } = get();
    const key = userId ? `${userId}:${currentSessionId}` : null;
    if (!userId || !key || !createdSessions.has(key)) return;
    await getOrchSessionClient(userId, currentSessionId)
      .switchMode(modeId)
      .then(() => {
        const cur = syncedSessions.get(key) ?? {};
        syncedSessions.set(key, { ...cur, modeId });
      })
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
