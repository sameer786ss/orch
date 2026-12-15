import type { MastraDBMessage, MastraMessagePart } from "@mastra/client-js";

export type NormalizedMessageRole = "user" | "assistant" | "ignore";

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

type RawMastraContent = MastraDBMessage["content"] & {
  content?: unknown;
  metadata?: Record<string, unknown>;
};

type RawMastraMessage = MastraDBMessage & {
  type?: unknown;
  content?: RawMastraContent;
};

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readLowerString(obj: Record<string, unknown> | null, key: string): string | null {
  const val = obj?.[key];
  return typeof val === "string" && val.trim() ? val.trim().toLowerCase() : null;
}

function hasInternalSignalMetadata(msg: RawMastraMessage): boolean {
  const topType = typeof msg.type === "string" ? msg.type.trim().toLowerCase() : null;
  if (topType && INTERNAL_SIGNAL_TYPES.has(topType)) return true;

  const meta = asRecord(msg.content?.metadata);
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

function hasExplicitUserSignalMetadata(msg: RawMastraMessage): boolean {
  const meta = asRecord(msg.content?.metadata);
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

function extractRawText(msg: RawMastraMessage): string {
  const parts = Array.isArray(msg.content?.parts) ? msg.content.parts : [];
  const fromParts = parts
    .filter((p): p is Extract<MastraMessagePart, { type: "text" }> => p.type === "text")
    .map((p) => p.text ?? "")
    .join("\n")
    .trim();
  if (fromParts) return fromParts;
  const fallback = msg.content?.content;
  return typeof fallback === "string" ? fallback.trim() : "";
}

export function unwrapSignalUserText(raw: string): string {
  const trimmed = raw.trim();
  const match = USER_XML_ENVELOPE.exec(trimmed);
  if (match && !match[1].includes("</user>")) {
    return match[1].trim();
  }
  return raw;
}

export function classifyMastraMessage(message: MastraDBMessage): NormalizedMessageRole {
  const raw = message as RawMastraMessage;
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
    const parts = Array.isArray(raw.content?.parts) ? raw.content.parts : [];
    const hasFiles = parts.some((p) => p.type === "file");
    if (text || hasFiles) return "user";
    return "ignore";
  }

  return "ignore";
}

export function extractUserMessageText(message: MastraDBMessage): string {
  const raw = message as RawMastraMessage;
  const text = extractRawText(raw);
  return text ? unwrapSignalUserText(text).trim() : "";
}

export function normalizeMastraMessage(message: MastraDBMessage): MastraDBMessage | null {
  const kind = classifyMastraMessage(message);
  if (kind === "ignore") return null;

  const raw = message as RawMastraMessage;
  const existingParts = Array.isArray(raw.content?.parts) ? raw.content.parts : [];
  const rawStringContent = typeof raw.content?.content === "string" ? raw.content.content : "";

  if (kind === "user") {
    let hasTextPart = false;
    const normalizedParts = existingParts.map((part) => {
      if (part.type === "text") {
        hasTextPart = true;
        const unwrapped = unwrapSignalUserText(part.text ?? "");
        return unwrapped === part.text ? part : ({ ...part, text: unwrapped } as MastraMessagePart);
      }
      return part;
    });

    if (!hasTextPart && rawStringContent.trim()) {
      normalizedParts.unshift({
        type: "text",
        text: unwrapSignalUserText(rawStringContent),
      } as MastraMessagePart);
    }

    return {
      ...message,
      role: "user",
      content: {
        ...message.content,
        format: message.content?.format ?? 2,
        parts: normalizedParts,
      },
    };
  }

  const assistantParts =
    existingParts.length > 0 || !rawStringContent.trim()
      ? existingParts
      : ([{ type: "text", text: rawStringContent }] as MastraMessagePart[]);

  return {
    ...message,
    role: "assistant",
    content: {
      ...message.content,
      format: message.content?.format ?? 2,
      parts: assistantParts,
    },
  };
}

export function normalizeMastraMessages(messages: readonly MastraDBMessage[]): MastraDBMessage[] {
  const out: MastraDBMessage[] = [];
  const indexById = new Map<string, number>();

  for (const msg of messages) {
    const normalized = normalizeMastraMessage(msg);
    if (!normalized) continue;
    const existingIdx = indexById.get(normalized.id);
    if (existingIdx !== undefined) {
      out[existingIdx] = normalized;
    } else {
      indexById.set(normalized.id, out.length);
      out.push(normalized);
    }
  }

  return out;
}

export function upsertMastraMessage(
  messages: readonly MastraDBMessage[],
  incoming: MastraDBMessage,
): MastraDBMessage[] {
  const idx = messages.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = [...messages];
    next[idx] = incoming;
    return next;
  }
  return [...messages, incoming];
}
