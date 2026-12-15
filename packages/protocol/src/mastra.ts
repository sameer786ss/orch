import { basenameOfPath, createWorkspacePathNormalizer } from "./view.ts";

export type ToolIcon =
  | "file"
  | "folder"
  | "terminal"
  | "search"
  | "globe"
  | "book"
  | "cpu"
  | "zapOff";

export interface ToolDisplayInfo {
  label: string;
  activeLabel: string;
  icon: ToolIcon;
  filename?: string | null;
  fullPath?: string | null;
  lineRange?: string | null;
  targetText?: string | null;
  connector?: string | null;
  opensArtifact: boolean;
}

export interface PlanDetails {
  title: string;
  planBody: string;
  planPath: string | null;
}

export type NormalizedMessageRole = "user" | "assistant" | "ignore";

export interface MastraLikePart {
  type: string;
  text?: string;
  reasoning?: string;
  toolInvocation?: {
    toolCallId?: string;
    toolName?: string;
    args?: unknown;
    state?: string;
    result?: unknown;
    display?: ToolDisplayInfo;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface MastraLikeMessage {
  id: string;
  role: string;
  content?: unknown;
  [key: string]: unknown;
}

export const WORKSPACE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "mastra_workspace_write_file",
  "mastra_workspace_edit_file",
  "mastra_workspace_apply_patch",
  "mastra_workspace_ast_edit",
  "mastra_workspace_delete",
]);

export function isWorkspaceWriteTool(toolName: string): boolean {
  return WORKSPACE_WRITE_TOOLS.has(toolName);
}

const INTERNAL_SIGNAL_TYPES = new Set([
  "reactive",
  "state",
  "notification",
  "system",
  "reminder",
  "task",
  "working_memory",
  "working-memory",
  "observational_memory",
  "observational-memory",
]);

const INTERNAL_SIGNAL_TAGS = new Set([
  "system-reminder",
  "current-task-list",
  "working-memory",
  "working_memory",
  "observations",
  "om-observations",
  "state",
  "notification",
]);

const INTERNAL_XML_PREFIX =
  /^<(?:system-reminder|current-task-list|working[-_]memory|observations|om-observations|state|notification)(?:\s|>|$)/i;

const USER_XML_ENVELOPE = /^<user(?:\s[^>]*)?>([\s\S]*?)<\/user>$/i;

const genericNormalizePath = createWorkspacePathNormalizer();

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readLowerString(obj: Record<string, unknown> | null, key: string): string | null {
  const val = obj?.[key];
  return typeof val === "string" && val.trim() ? val.trim().toLowerCase() : null;
}

function isRelativeWorkspacePath(rel: string | null): rel is string {
  if (!rel) return false;
  return (
    rel !== "." &&
    !rel.startsWith("/") &&
    !rel.startsWith("~") &&
    !/^[a-zA-Z]:[\\/]/.test(rel)
  );
}

export function extractPlanDetails(
  payload: unknown,
  normalizePath: (p: string) => string = genericNormalizePath,
): PlanDetails {
  const rec = asRecord(payload);
  const title =
    (typeof rec?.title === "string" && rec.title.trim()) || "Implementation plan";
  const planBody =
    (typeof rec?.plan === "string" && rec.plan) ||
    (typeof rec?.planBody === "string" && rec.planBody) ||
    (typeof rec?.content === "string" && rec.content) ||
    "";
  const rawPath =
    (typeof rec?.path === "string" && rec.path.trim()) ||
    (typeof rec?.planPath === "string" && rec.planPath.trim()) ||
    (typeof rec?.filePath === "string" && rec.filePath.trim()) ||
    (typeof rec?.plan_path === "string" && rec.plan_path.trim()) ||
    null;
  const relPath = rawPath ? normalizePath(rawPath) : null;
  return {
    title,
    planBody,
    planPath: isRelativeWorkspacePath(relPath) ? relPath : null,
  };
}

export function formatApprovalDetail(args?: Record<string, unknown>): string | null {
  if (!args) return null;
  if (typeof args.command === "string" && args.command.trim()) {
    return args.command.trim().slice(0, 180);
  }
  if (typeof args.path === "string" && args.path.trim()) {
    return args.path.trim().slice(0, 180);
  }
  if (typeof args.url === "string" && args.url.trim()) {
    return args.url.trim().slice(0, 180);
  }
  if (typeof args.query === "string" && args.query.trim()) {
    return args.query.trim().slice(0, 180);
  }
  try {
    const raw = JSON.stringify(args);
    if (raw && raw !== "{}") return raw.slice(0, 160);
  } catch {
  }
  return null;
}

export function inferToolDisplay(
  toolName: string,
  args: Record<string, unknown> | undefined,
  normalizePath: (p: string) => string = genericNormalizePath,
): ToolDisplayInfo {
  const rawPath = typeof args?.path === "string" ? args.path : null;
  const relPath = rawPath ? normalizePath(rawPath) : null;
  const filename = relPath ? basenameOfPath(relPath) : null;

  const offset = typeof args?.offset === "number" ? args.offset : null;
  const limit = typeof args?.limit === "number" ? args.limit : null;
  const lineRange =
    offset != null
      ? limit != null
        ? `L${offset}-${offset + Math.max(limit - 1, 0)}`
        : `L${offset}+`
      : null;

  switch (toolName) {
    case "mastra_workspace_read_file":
    case "view":
      return {
        label: "Read",
        activeLabel: "Reading",
        icon: "file",
        filename,
        fullPath: relPath,
        lineRange,
        opensArtifact: Boolean(relPath),
      };
    case "mastra_workspace_edit_file":
    case "mastra_workspace_apply_patch":
    case "mastra_workspace_ast_edit":
      return {
        label: "Edited",
        activeLabel: "Editing",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "mastra_workspace_write_file":
      return {
        label: "Wrote",
        activeLabel: "Writing",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "mastra_workspace_delete":
      return {
        label: "Deleted",
        activeLabel: "Deleting",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: false,
      };
    case "mastra_workspace_execute_command":
    case "mastra_workspace_get_process_output":
    case "mastra_workspace_kill_process":
      return {
        label:
          toolName === "mastra_workspace_kill_process"
            ? "Stopped process"
            : toolName === "mastra_workspace_get_process_output"
              ? "Checked process"
              : "Ran command",
        activeLabel:
          toolName === "mastra_workspace_kill_process"
            ? "Stopping process"
            : toolName === "mastra_workspace_get_process_output"
              ? "Checking process"
              : "Running",
        icon: "terminal",
        targetText:
          typeof args?.description === "string"
            ? args.description
            : typeof args?.command === "string"
              ? args.command.split("\n")[0]!.slice(0, 100)
              : null,
        opensArtifact: false,
      };
    case "mastra_workspace_grep":
      return {
        label: "Searched code",
        activeLabel: "Searching code",
        icon: "search",
        targetText: (typeof args?.pattern === "string" ? args.pattern : null) ?? relPath,
        opensArtifact: false,
      };
    case "mastra_workspace_list_files":
    case "mastra_workspace_file_stat":
    case "mastra_workspace_mkdir":
      return {
        label: toolName === "mastra_workspace_mkdir" ? "Created directory" : "Listed directory",
        activeLabel: toolName === "mastra_workspace_mkdir" ? "Creating directory" : "Listing",
        icon: "folder",
        targetText: (typeof args?.pattern === "string" ? args.pattern : null) ?? relPath,
        opensArtifact: false,
      };
    case "mastra_workspace_search":
    case "mastra_workspace_index":
      return {
        label: "Workspace search",
        activeLabel: "Searching workspace",
        icon: "search",
        targetText: typeof args?.query === "string" ? args.query : relPath,
        opensArtifact: false,
      };
    case "web_search":
      return {
        label: "Web search",
        activeLabel: "Searching web",
        icon: "globe",
        targetText: typeof args?.query === "string" ? args.query : null,
        opensArtifact: false,
      };
    case "connector_search":
    case "connector_execute": {
      const slug =
        typeof args?.slug === "string"
          ? args.slug
          : typeof args?.toolkit === "string"
            ? args.toolkit
            : undefined;
      const connector = slug ? (slug.split("_")[0]?.toLowerCase() ?? null) : null;
      return {
        label: toolName === "connector_search" ? "Integration lookup" : "Integration action",
        activeLabel: "Calling integration",
        icon: "book",
        connector,
        targetText: slug ?? (typeof args?.query === "string" ? args.query : null),
        opensArtifact: false,
      };
    }
    case "subagent":
      return {
        label: "Subagent",
        activeLabel: "Running subagent",
        icon: "cpu",
        targetText:
          typeof args?.agentType === "string"
            ? `${args.agentType}: ${typeof args?.task === "string" ? args.task.slice(0, 60) : ""}`
            : null,
        opensArtifact: false,
      };
    case "submit_plan": {
      const { planPath } = extractPlanDetails(args, normalizePath);
      const planFile = planPath ? basenameOfPath(planPath) : null;
      return {
        label: "Submitted plan",
        activeLabel: "Submitting plan",
        icon: "book",
        filename: planFile,
        fullPath: planPath,
        opensArtifact: Boolean(planPath),
      };
    }
    case "ask_user":
      return {
        label: "Asked user",
        activeLabel: "Waiting for answer",
        icon: "cpu",
        targetText: typeof args?.question === "string" ? args.question.slice(0, 80) : null,
        opensArtifact: false,
      };
    case "task_write":
    case "task_update":
    case "task_complete":
    case "task_check":
      return {
        label: "Updated tasks",
        activeLabel: "Updating tasks",
        icon: "book",
        opensArtifact: false,
      };
    default:
      return {
        label: toolName,
        activeLabel: `Running ${toolName}`,
        icon: "cpu",
        targetText: relPath,
        opensArtifact: false,
      };
  }
}

function getContentObject(raw: Record<string, unknown>): Record<string, unknown> | null {
  return asRecord(raw.content);
}

function getRawParts(raw: Record<string, unknown>): MastraLikePart[] {
  if (Array.isArray(raw.content)) {
    return raw.content as MastraLikePart[];
  }
  const obj = getContentObject(raw);
  if (obj && Array.isArray(obj.parts)) {
    return obj.parts as MastraLikePart[];
  }
  if (obj && Array.isArray(obj.content)) {
    return obj.content as MastraLikePart[];
  }
  return [];
}

function getRawStringContent(raw: Record<string, unknown>): string {
  if (typeof raw.content === "string") return raw.content;
  const obj = getContentObject(raw);
  if (obj && typeof obj.content === "string") return obj.content;
  return "";
}

function extractTextFromPart(part: unknown): string | null {
  const rec = asRecord(part);
  if (!rec) return null;
  const type = typeof rec.type === "string" ? rec.type : "";
  if (type === "text" || type === "input_text" || type === "output_text") {
    if (typeof rec.text === "string") return rec.text;
    if (typeof rec.content === "string") return rec.content;
  }
  return null;
}

function hasInternalSignalMetadata(raw: Record<string, unknown>): boolean {
  const topType = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : null;
  if (topType && INTERNAL_SIGNAL_TYPES.has(topType)) return true;

  const contentObj = getContentObject(raw);
  const meta = asRecord(contentObj?.metadata);
  if (!meta) return false;

  const scopes: (Record<string, unknown> | null)[] = [
    meta,
    asRecord(meta.signal),
    asRecord(meta.mastra),
  ];

  for (const scope of scopes) {
    if (!scope) continue;
    if (typeof scope.stateId === "string" && scope.stateId.trim()) return true;
    const mode = readLowerString(scope, "mode");
    if (mode === "snapshot" || mode === "delta") return true;

    for (const key of ["type", "signalType", "kind", "source"]) {
      const value = readLowerString(scope, key);
      if (value && INTERNAL_SIGNAL_TYPES.has(value)) return true;
    }

    const tagName = readLowerString(scope, "tagName");
    if (tagName && INTERNAL_SIGNAL_TAGS.has(tagName)) return true;
  }

  return false;
}

function hasExplicitUserSignalMetadata(raw: Record<string, unknown>): boolean {
  const contentObj = getContentObject(raw);
  const meta = asRecord(contentObj?.metadata);
  if (!meta) return false;

  const scopes: (Record<string, unknown> | null)[] = [
    meta,
    asRecord(meta.signal),
    asRecord(meta.mastra),
  ];

  for (const scope of scopes) {
    if (!scope) continue;
    if (readLowerString(scope, "tagName") === "user") return true;
    if (readLowerString(scope, "type") === "user") return true;
    if (readLowerString(scope, "signalType") === "user") return true;
    if (readLowerString(scope, "kind") === "user") return true;
  }

  return false;
}

function extractRawText(raw: Record<string, unknown>): string {
  const parts = getRawParts(raw);
  const textChunks: string[] = [];
  for (const part of parts) {
    const t = extractTextFromPart(part);
    if (t !== null) textChunks.push(t);
  }
  const fromParts = textChunks.join("\n").trim();
  if (fromParts) return fromParts;
  return getRawStringContent(raw).trim();
}

export function unwrapSignalUserText(raw: string): string {
  const trimmed = raw.trim();
  const match = USER_XML_ENVELOPE.exec(trimmed);
  if (match && !match[1]!.includes("</user>")) {
    return match[1]!.trim();
  }
  return raw;
}

export function classifyMastraMessage(message: unknown): NormalizedMessageRole {
  const raw = asRecord(message);
  if (!raw) return "ignore";
  const role = typeof raw.role === "string" ? raw.role.trim().toLowerCase() : "";

  if (role === "assistant") {
    return "assistant";
  }

  if (role === "user") {
    if (hasInternalSignalMetadata(raw)) return "ignore";
    const text = extractRawText(raw);
    if (text && INTERNAL_XML_PREFIX.test(text)) return "ignore";
    return "user";
  }

  if (role === "signal") {
    if (hasInternalSignalMetadata(raw)) return "ignore";
    const text = extractRawText(raw);
    if (text && INTERNAL_XML_PREFIX.test(text)) return "ignore";
    if (hasExplicitUserSignalMetadata(raw)) return "user";
    if (text && USER_XML_ENVELOPE.test(text)) return "user";
    const parts = getRawParts(raw);
    const hasFiles = parts.some((p) => p.type === "file");
    if (text || hasFiles) return "user";
    return "ignore";
  }

  return "ignore";
}

export function extractUserMessageText(message: unknown): string {
  const raw = asRecord(message);
  if (!raw) return "";
  const text = extractRawText(raw);
  return text ? unwrapSignalUserText(text).trim() : "";
}

export function hasRenderableMessageParts(message: unknown): boolean {
  const raw = asRecord(message);
  if (!raw) return false;
  const parts = getRawParts(raw);
  for (const part of parts) {
    if (part.type === "file" || part.type === "tool-invocation" || part.type === "error") {
      return true;
    }
    if (part.type === "reasoning") {
      if (typeof part.reasoning === "string" && part.reasoning.trim().length > 0) return true;
    }
    const text = extractTextFromPart(part);
    if (text && text.trim().length > 0) return true;
  }
  return getRawStringContent(raw).trim().length > 0;
}

export function mergeMessagePreservingContent<T extends MastraLikeMessage>(
  existing: T,
  incoming: T,
): T {
  if (hasRenderableMessageParts(incoming) || !hasRenderableMessageParts(existing)) {
    return incoming;
  }
  const existingContent = asRecord(existing.content);
  const incomingContent = asRecord(incoming.content);
  return {
    ...incoming,
    content: {
      ...(incomingContent ?? {}),
      format: (incomingContent?.format as number | undefined) ?? (existingContent?.format as number | undefined) ?? 2,
      parts: (existingContent?.parts as unknown[] | undefined) ?? [],
    },
  };
}

export function enrichToolInvocationPart<T extends Record<string, unknown>>(
  part: T,
  normalizePath: (p: string) => string = genericNormalizePath,
): T {
  if (part.type !== "tool-invocation") return part;
  const inv = asRecord(part.toolInvocation);
  if (!inv || typeof inv.toolName !== "string") return part;
  const args = asRecord(inv.args) ?? undefined;
  const display = inferToolDisplay(inv.toolName, args, normalizePath);
  return {
    ...part,
    toolInvocation: {
      ...inv,
      display,
    },
  };
}

export function normalizeMastraMessage<T extends MastraLikeMessage>(
  message: T,
  normalizePath: (p: string) => string = genericNormalizePath,
): T | null {
  const kind = classifyMastraMessage(message);
  if (kind === "ignore") return null;

  const raw = message as unknown as Record<string, unknown>;
  const contentObj = getContentObject(raw);
  const existingParts = getRawParts(raw);
  const rawStringContent = getRawStringContent(raw);
  const baseContent: Record<string, unknown> = contentObj ? { ...contentObj } : { format: 2, parts: [] };

  if (kind === "user") {
    let hasNonEmptyTextPart = false;
    const normalizedParts: MastraLikePart[] = [];
    for (const part of existingParts) {
      const partText = extractTextFromPart(part);
      if (partText !== null) {
        const unwrapped = unwrapSignalUserText(partText);
        if (unwrapped.trim()) {
          hasNonEmptyTextPart = true;
          normalizedParts.push({ type: "text", text: unwrapped });
        }
      } else {
        normalizedParts.push(part);
      }
    }

    if (!hasNonEmptyTextPart && rawStringContent.trim()) {
      normalizedParts.unshift({
        type: "text",
        text: unwrapSignalUserText(rawStringContent),
      });
    }

    return {
      ...message,
      role: "user",
      content: {
        ...baseContent,
        format: (baseContent.format as number | undefined) ?? 2,
        parts: normalizedParts,
      },
    };
  }

  const assistantParts: MastraLikePart[] = [];
  for (const part of existingParts) {
    const partText = extractTextFromPart(part);
    if (partText !== null && part.type !== "text") {
      assistantParts.push({ type: "text", text: partText });
    } else if (part.type === "tool-invocation") {
      assistantParts.push(enrichToolInvocationPart(part, normalizePath));
    } else {
      assistantParts.push(part);
    }
  }
  if (assistantParts.length === 0 && rawStringContent.trim()) {
    assistantParts.push({ type: "text", text: rawStringContent });
  }

  return {
    ...message,
    role: "assistant",
    content: {
      ...baseContent,
      format: (baseContent.format as number | undefined) ?? 2,
      parts: assistantParts,
    },
  };
}

export function normalizeMastraMessages<T extends MastraLikeMessage>(
  messages: readonly T[],
  normalizePath: (p: string) => string = genericNormalizePath,
): T[] {
  const out: T[] = [];
  const indexById = new Map<string, number>();

  for (const msg of messages) {
    const normalized = normalizeMastraMessage(msg, normalizePath);
    if (!normalized) continue;
    const existingIdx = indexById.get(normalized.id);
    if (existingIdx !== undefined) {
      out[existingIdx] = mergeMessagePreservingContent(out[existingIdx]!, normalized);
    } else {
      indexById.set(normalized.id, out.length);
      out.push(normalized);
    }
  }

  return out;
}

export function upsertMastraMessage<T extends MastraLikeMessage>(
  messages: readonly T[],
  incoming: T,
): T[] {
  const idx = messages.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = [...messages];
    next[idx] = mergeMessagePreservingContent(next[idx]!, incoming);
    return next;
  }
  return [...messages, incoming];
}

function enrichPendingApproval(
  raw: Record<string, unknown>,
  normalizePath: (p: string) => string,
): Record<string, unknown> {
  if (typeof raw.toolName !== "string") return raw;
  const args = asRecord(raw.args) ?? undefined;
  return {
    ...raw,
    display: inferToolDisplay(raw.toolName, args, normalizePath),
    detail: formatApprovalDetail(args),
  };
}

function enrichPendingSuspension(
  raw: Record<string, unknown>,
  normalizePath: (p: string) => string,
): Record<string, unknown> {
  if (raw.toolName !== "submit_plan") return raw;
  const payload = asRecord(raw.suspendPayload);
  if (!payload) return raw;
  const details = extractPlanDetails(payload, normalizePath);
  return {
    ...raw,
    suspendPayload: {
      ...payload,
      title: details.title,
      plan: details.planBody,
      ...(details.planPath ? { path: details.planPath } : {}),
    },
  };
}

export function normalizeControllerEvent(
  event: Record<string, unknown>,
  normalizePath: (p: string) => string = genericNormalizePath,
): Record<string, unknown> | null {
  const type = typeof event.type === "string" ? event.type : "";
  switch (type) {
    case "message_start": {
      const msg = asRecord(event.message);
      if (!msg || typeof msg.id !== "string" || typeof msg.role !== "string") return event;
      const normalized = normalizeMastraMessage(msg as MastraLikeMessage, normalizePath);
      if (!normalized) return null;
      return { ...event, message: normalized };
    }
    case "message_end": {
      const msg = asRecord(event.message);
      if (!msg || typeof msg.id !== "string" || typeof msg.role !== "string") return event;
      const normalized = normalizeMastraMessage(msg as MastraLikeMessage, normalizePath);
      if (!normalized) return null;
      return { ...event, message: normalized };
    }
    case "message_update": {
      const inner = asRecord(event.event);
      if (!inner || inner.type !== "part") return event;
      const part = asRecord(inner.part);
      if (!part || part.type !== "tool-invocation") return event;
      return {
        ...event,
        event: {
          ...inner,
          part: enrichToolInvocationPart(part, normalizePath),
        },
      };
    }
    case "tool_approval_required":
      return enrichPendingApproval(event, normalizePath);
    case "tool_suspended":
      return enrichPendingSuspension(event, normalizePath);
    default:
      return event;
  }
}

export function normalizeSessionState(
  state: Record<string, unknown>,
  normalizePath: (p: string) => string = genericNormalizePath,
): Record<string, unknown> {
  let changed = false;
  const next: Record<string, unknown> = { ...state };

  if (Array.isArray(state.pendingApprovals)) {
    next.pendingApprovals = state.pendingApprovals.map((item) => {
      const rec = asRecord(item);
      return rec ? enrichPendingApproval(rec, normalizePath) : item;
    });
    changed = true;
  }

  if (Array.isArray(state.pendingSuspensions)) {
    next.pendingSuspensions = state.pendingSuspensions.map((item) => {
      const rec = asRecord(item);
      return rec ? enrichPendingSuspension(rec, normalizePath) : item;
    });
    changed = true;
  }

  return changed ? next : state;
}
