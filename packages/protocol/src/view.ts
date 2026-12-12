import type {
  AgentMessage,
  AgentSessionEvent,
  AssistantMessage,
  AttachmentViewDto,
  ChatMessageViewDto,
  DiffChangeKind,
  DiffHunkDto,
  DiffLineDto,
  EditToolDetails,
  FileDiffDocumentDto,
  MessageItemViewDto,
  SessionEntry,
  ToolDisplayInfoDto,
  ToolDiffSummaryDto,
  ToolIcon,
  ToolResultMessage,
  TurnUsageDto,
  UiStreamEventDto,
  Usage,
  UserMessage,
  ViewerKind,
} from "./schemas.ts";

const MAX_DIFF_LINES = 2000;

const IMAGE_VIEWER_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "ico",
  "tiff",
  "heic",
  "heif",
  "avif",
  "svg",
]);

const VIDEO_VIEWER_EXTS = new Set(["mp4", "webm", "mov", "avi", "mkv", "m4v"]);
const AUDIO_VIEWER_EXTS = new Set(["mp3", "wav", "flac", "aac", "m4a", "opus"]);
const MARKDOWN_VIEWER_EXTS = new Set(["md", "markdown", "mdown", "mkdn", "mdx"]);
const BINARY_VIEWER_EXTS = new Set([
  "zip",
  "tar",
  "gz",
  "bz2",
  "7z",
  "rar",
  "wasm",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "db",
  "sqlite",
  "sqlite3",
  "bin",
  "exe",
  "dll",
  "so",
  "dylib",
  "docx",
  "xlsx",
  "pptx",
]);

function fileExt(filePath: string): string {
  const name = filePath.split("/").pop() ?? filePath;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function basenameOfPath(filePath: string): string {
  const clean = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const slash = clean.lastIndexOf("/");
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

export function classifyViewerKind(
  filePath: string,
  mime?: string | null,
  isBinary?: boolean,
): ViewerKind {
  const ext = fileExt(filePath);
  const lowerMime = (mime ?? "").toLowerCase();

  if (ext === "pdf" || lowerMime === "application/pdf") return "pdf";
  if (IMAGE_VIEWER_EXTS.has(ext) || lowerMime.startsWith("image/")) return "image";
  if (VIDEO_VIEWER_EXTS.has(ext) || lowerMime.startsWith("video/")) return "video";
  if (AUDIO_VIEWER_EXTS.has(ext) || lowerMime.startsWith("audio/")) return "audio";
  if (MARKDOWN_VIEWER_EXTS.has(ext) || lowerMime === "text/markdown") return "markdown";
  if (isBinary || BINARY_VIEWER_EXTS.has(ext)) return "binary";
  return "text";
}

const UNIFIED_HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const PI_COMPACT_DIFF_RE = /^([+-])\s*(\d+)\s?(.*)$/;
const PI_COMPACT_CONTEXT_RE = /^\s{2,}(\d+)\s?(.*)$/;

export function parseUnifiedPatch(
  filePath: string,
  patchText: string,
  kind: DiffChangeKind = "modified",
): FileDiffDocumentDto {
  const rawLines = patchText.split("\n");
  const hasStandardHunks = rawLines.some((l) => UNIFIED_HUNK_RE.test(l));
  const hunks: DiffHunkDto[] = [];
  let added = 0;
  let removed = 0;
  let truncated = false;
  let totalParsedLines = 0;
  let current: DiffHunkDto | null = null;
  let oldLn = 1;
  let newLn = 1;

  for (const rawLine of rawLines) {
    const hunkMatch = rawLine.match(UNIFIED_HUNK_RE);
    if (hunkMatch) {
      const oldStart = Number.parseInt(hunkMatch[1]!, 10);
      const oldLines = Number.parseInt(hunkMatch[2] ?? "1", 10);
      const newStart = Number.parseInt(hunkMatch[3]!, 10);
      const newLines = Number.parseInt(hunkMatch[4] ?? "1", 10);
      oldLn = oldStart;
      newLn = newStart;
      current = {
        header: rawLine,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
      };
      hunks.push(current);
      continue;
    }

    if (
      rawLine.startsWith("---") ||
      rawLine.startsWith("+++") ||
      rawLine.startsWith("diff ") ||
      rawLine.startsWith("index ")
    ) {
      continue;
    }

    if (!current) {
      current = {
        header: "@@ -1,1 +1,1 @@",
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: [],
      };
      oldLn = 1;
      newLn = 1;
      hunks.push(current);
    }

    if (totalParsedLines >= MAX_DIFF_LINES) {
      truncated = true;
      break;
    }

    if (!hasStandardHunks) {
      const compactDiff = rawLine.match(PI_COMPACT_DIFF_RE);
      if (compactDiff) {
        const sign = compactDiff[1]!;
        const lineNo = Number.parseInt(compactDiff[2]!, 10);
        const text = compactDiff[3] ?? "";
        totalParsedLines += 1;
        if (sign === "+") {
          added += 1;
          current.lines.push({ kind: "add", oldLine: null, newLine: lineNo, text });
        } else {
          removed += 1;
          current.lines.push({ kind: "remove", oldLine: lineNo, newLine: null, text });
        }
        continue;
      }
      const compactCtx = rawLine.match(PI_COMPACT_CONTEXT_RE);
      if (compactCtx) {
        const lineNo = Number.parseInt(compactCtx[1]!, 10);
        const text = compactCtx[2] ?? "";
        totalParsedLines += 1;
        current.lines.push({ kind: "context", oldLine: lineNo, newLine: lineNo, text });
        continue;
      }
    }

    if (rawLine.startsWith("+")) {
      added += 1;
      totalParsedLines += 1;
      current.lines.push({
        kind: "add",
        oldLine: null,
        newLine: newLn++,
        text: rawLine.slice(1),
      });
    } else if (rawLine.startsWith("-")) {
      removed += 1;
      totalParsedLines += 1;
      current.lines.push({
        kind: "remove",
        oldLine: oldLn++,
        newLine: null,
        text: rawLine.slice(1),
      });
    } else if (rawLine.startsWith(" ") || rawLine === "") {
      totalParsedLines += 1;
      current.lines.push({
        kind: "context",
        oldLine: oldLn++,
        newLine: newLn++,
        text: rawLine.startsWith(" ") ? rawLine.slice(1) : "",
      });
    }
  }

  for (const hunk of hunks) {
    if (hunk.lines.length > 0 && !hasStandardHunks) {
      const firstOld = hunk.lines.find((l) => l.oldLine != null)?.oldLine ?? 1;
      const firstNew = hunk.lines.find((l) => l.newLine != null)?.newLine ?? 1;
      hunk.oldStart = firstOld;
      hunk.newStart = firstNew;
      hunk.oldLines = hunk.lines.filter((l) => l.kind !== "add").length;
      hunk.newLines = hunk.lines.filter((l) => l.kind !== "remove").length;
      hunk.header = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
    }
  }

  return {
    path: filePath,
    kind,
    added,
    removed,
    truncated,
    hunks,
  };
}

export function buildWriteDiffDocument(
  filePath: string,
  content: string,
): FileDiffDocumentDto {
  const allLines = content.split("\n");
  const truncated = allLines.length > MAX_DIFF_LINES;
  const shown = truncated ? allLines.slice(0, MAX_DIFF_LINES) : allLines;
  const lines: DiffLineDto[] = shown.map((text, idx) => ({
    kind: "add",
    oldLine: null,
    newLine: idx + 1,
    text,
  }));
  return {
    path: filePath,
    kind: "created",
    added: allLines.length,
    removed: 0,
    truncated,
    hunks: [
      {
        header: `@@ -0,0 +1,${allLines.length} @@`,
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: allLines.length,
        lines,
      },
    ],
  };
}

export function summarizeDiff(
  id: string,
  doc: FileDiffDocumentDto,
  firstChangedLine?: number | null,
): ToolDiffSummaryDto {
  return {
    id,
    path: doc.path,
    kind: doc.kind,
    added: doc.added,
    removed: doc.removed,
    firstChangedLine: firstChangedLine ?? doc.hunks[0]?.newStart ?? null,
  };
}

export function formatUnifiedPatch(doc: FileDiffDocumentDto): string {
  const out = [`--- a/${doc.path}`, `+++ b/${doc.path}`];
  for (const hunk of doc.hunks) {
    out.push(hunk.header);
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
      out.push(`${prefix}${line.text}`);
    }
  }
  return out.join("\n");
}

export function diffChangeLabel(kind: DiffChangeKind): string {
  switch (kind) {
    case "created":
      return "Created";
    case "deleted":
      return "Deleted";
    case "renamed":
      return "Renamed";
    default:
      return "Edited";
  }
}

function defaultNormalizePath(raw: string): string {
  if (raw.startsWith("/home/user/workspace/")) {
    return raw.slice("/home/user/workspace/".length);
  }
  return raw.replace(/^\.\//, "");
}

export function inferToolDisplay(
  toolName: string,
  args: Record<string, unknown> | undefined,
  diff?: ToolDiffSummaryDto | null,
  normalizePath: (p: string) => string = defaultNormalizePath,
): ToolDisplayInfoDto {
  const rawPath = typeof args?.path === "string" ? args.path : diff?.path ?? null;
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
    case "read":
      return {
        label: "Read",
        activeLabel: "Reading",
        icon: "file",
        filename,
        fullPath: relPath,
        lineRange,
        opensArtifact: Boolean(relPath),
      };
    case "edit":
      return {
        label: "Edited",
        activeLabel: "Editing",
        icon: "file",
        filename,
        fullPath: relPath,
        addedLines: diff?.added ?? null,
        removedLines: diff?.removed ?? null,
        opensArtifact: Boolean(relPath),
      };
    case "write":
      return {
        label: "Wrote",
        activeLabel: "Writing",
        icon: "file",
        filename,
        fullPath: relPath,
        addedLines: diff?.added ?? null,
        removedLines: diff?.removed ?? null,
        opensArtifact: Boolean(relPath),
      };
    case "bash":
      return {
        label: "Ran command",
        activeLabel: "Running",
        icon: "terminal",
        targetText:
          typeof args?.command === "string"
            ? args.command.split("\n")[0]!.slice(0, 100)
            : null,
        opensArtifact: false,
      };
    case "grep":
      return {
        label: "Searched code",
        activeLabel: "Searching",
        icon: "search",
        targetText: typeof args?.pattern === "string" ? args.pattern : null,
        opensArtifact: false,
      };
    case "find":
    case "ls":
      return {
        label: toolName === "find" ? "Found files" : "Listed directory",
        activeLabel: toolName === "find" ? "Finding files" : "Listing",
        icon: "folder",
        targetText:
          (typeof args?.pattern === "string" ? args.pattern : null) ?? relPath,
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
      const connector = slug ? slug.split("_")[0]?.toLowerCase() ?? null : null;
      return {
        label:
          toolName === "connector_search" ? "Integration lookup" : "Integration action",
        activeLabel: "Calling integration",
        icon: "book" as ToolIcon,
        connector,
        targetText: slug ?? (typeof args?.query === "string" ? args.query : null),
        opensArtifact: false,
      };
    }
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

export function toolResultText(res: unknown): string {
  if (!res || typeof res !== "object") return "";
  const content = (res as { content?: Array<{ type?: string; text?: string }> }).content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text!)
    .join("\n");
}

function toTurnUsage(u?: Usage | null): TurnUsageDto {
  const inputTokens = u?.input ?? 0;
  const cachedTokens = u?.cacheRead ?? 0;
  return {
    contextTokens: inputTokens + cachedTokens,
    cachedTokens,
    inputTokens,
    outputTokens: u?.output ?? 0,
    reasoningTokens: (u as { reasoning?: number } | undefined)?.reasoning ?? 0,
  };
}

function extractDiffDocFromEditDetails(
  filePath: string,
  details: unknown,
): { doc: FileDiffDocumentDto; firstChangedLine?: number | null } | null {
  if (!details || typeof details !== "object") return null;
  const d = details as Partial<EditToolDetails> & { patch?: string };
  const rawPatch = d.patch || d.diff;
  if (!rawPatch || typeof rawPatch !== "string") return null;
  return {
    doc: parseUnifiedPatch(filePath, rawPatch, "modified"),
    firstChangedLine: d.firstChangedLine ?? null,
  };
}

function buildUserMessageView(
  msg: UserMessage & {
    orchText?: string;
    orchAttachments?: AttachmentViewDto[];
  },
  id: string,
  fallbackTs: number,
): ChatMessageViewDto {
  const texts: string[] = [];
  const atts: AttachmentViewDto[] = [];
  if (typeof msg.orchText === "string") {
    if (msg.orchText) texts.push(msg.orchText);
  } else if (typeof msg.content === "string") {
    texts.push(msg.content);
  } else if (Array.isArray(msg.content)) {
    for (const c of msg.content) {
      if (c.type === "text") texts.push(c.text);
    }
  }
  if (Array.isArray(msg.orchAttachments) && msg.orchAttachments.length > 0) {
    atts.push(...msg.orchAttachments);
  } else if (Array.isArray(msg.content)) {
    for (const c of msg.content) {
      if (c.type === "image") {
        const img = c as { mimeType: string; name?: string; uploadKey?: string };
        atts.push({
          name: img.name ?? "image",
          uploadKey: img.uploadKey ?? null,
          mime: img.mimeType,
          isImage: true,
        });
      }
    }
  }
  return {
    id,
    role: "user",
    ts: msg.timestamp || fallbackTs,
    text: texts.join("\n"),
    attachments: atts,
    items: [],
  };
}

export function reduceSessionEntriesToView(
  entries: SessionEntry[],
  opts?: { normalizePath?: (p: string) => string },
): {
  messages: ChatMessageViewDto[];
  latestUsage: TurnUsageDto;
  diffs: Record<string, FileDiffDocumentDto>;
} {
  const normalize = opts?.normalizePath ?? defaultNormalizePath;
  const messages: ChatMessageViewDto[] = [];
  const diffs: Record<string, FileDiffDocumentDto> = {};
  const toolCallsById = new Map<
    string,
    Extract<MessageItemViewDto, { type: "toolCall" }>
  >();

  let currentBot: ChatMessageViewDto | null = null;
  let latestUsage: TurnUsageDto = {
    contextTokens: 0,
    cachedTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };

  const flushBot = () => {
    if (!currentBot) return;
    for (const item of currentBot.items) {
      if (item.type === "work") item.active = false;
      if (item.type === "reasoning") item.active = false;
    }
    messages.push(currentBot);
    currentBot = null;
  };

  for (const entry of entries) {
    if (entry.type === "compaction") {
      if (!currentBot) {
        currentBot = {
          id: `bot-${entry.id}`,
          role: "assistant",
          ts: Date.parse(entry.timestamp) || Date.now(),
          attachments: [],
          items: [],
        };
      }
      currentBot.items.push({
        type: "compacted",
        id: entry.id,
        ts: Date.parse(entry.timestamp) || Date.now(),
        originalMessageCount: 0,
      });
      continue;
    }

    if (entry.type !== "message") continue;
    const msg = entry.message as AgentMessage;
    const role = (msg as { role?: string }).role;

    if (role === "user") {
      flushBot();
      messages.push(
        buildUserMessageView(
          msg as UserMessage & {
            orchText?: string;
            orchAttachments?: AttachmentViewDto[];
          },
          entry.id,
          Date.parse(entry.timestamp) || Date.now(),
        ),
      );
    } else if (role === "assistant") {
      const am = msg as AssistantMessage & { durationMs?: number };
      if (am.usage) {
        latestUsage = toTurnUsage(am.usage);
      }
      if (!currentBot) {
        currentBot = {
          id: entry.id,
          role: "assistant",
          ts: am.timestamp || Date.parse(entry.timestamp) || Date.now(),
          attachments: [],
          items: [],
          error: am.errorMessage ?? null,
        };
      } else if (am.errorMessage) {
        currentBot.error = am.errorMessage;
      }

      const workId = `work-${entry.id}`;
      const hasWork = am.content.some(
        (b) => b.type === "thinking" || b.type === "toolCall",
      );
      if (hasWork) {
        currentBot.items.push({
          type: "work",
          id: workId,
          active: false,
          stopped: am.stopReason === "aborted" || am.stopReason === "error",
          durationMs: typeof am.durationMs === "number" ? am.durationMs : null,
        });
      }

      am.content.forEach((block, idx) => {
        if (block.type === "thinking" && block.thinking.trim()) {
          currentBot!.items.push({
            type: "reasoning",
            id: `${entry.id}-t-${idx}`,
            text: block.thinking,
            active: false,
            durationMs: typeof am.durationMs === "number" ? am.durationMs : null,
          });
        } else if (block.type === "toolCall") {
          let writeSummary: ToolDiffSummaryDto | null = null;
          if (
            block.name === "write" &&
            typeof block.arguments?.path === "string" &&
            typeof block.arguments?.content === "string"
          ) {
            const rel = normalize(block.arguments.path);
            const doc = buildWriteDiffDocument(rel, block.arguments.content);
            diffs[block.id] = doc;
            writeSummary = summarizeDiff(block.id, doc, 1);
          }
          const item: Extract<MessageItemViewDto, { type: "toolCall" }> = {
            type: "toolCall",
            id: block.id,
            name: block.name,
            status: "completed",
            display: inferToolDisplay(block.name, block.arguments, writeSummary, normalize),
            diff: writeSummary,
          };
          toolCallsById.set(block.id, item);
          currentBot!.items.push(item);
        } else if (block.type === "text" && block.text.trim()) {
          currentBot!.items.push({
            type: "text",
            id: `${entry.id}-txt-${idx}`,
            text: block.text,
          });
        }
      });
    } else if (role === "toolResult") {
      const tr = msg as ToolResultMessage & { durationMs?: number };
      const targetTool = toolCallsById.get(tr.toolCallId);
      if (targetTool) {
        targetTool.status = tr.isError ? "error" : "completed";
        targetTool.output = toolResultText(tr);
        targetTool.durationMs = typeof tr.durationMs === "number" ? tr.durationMs : null;
        if (tr.toolName === "edit") {
          const filePath = targetTool.display.fullPath || "file";
          const extracted = extractDiffDocFromEditDetails(filePath, tr.details);
          if (extracted) {
            diffs[tr.toolCallId] = extracted.doc;
            const summary = summarizeDiff(
              tr.toolCallId,
              extracted.doc,
              extracted.firstChangedLine,
            );
            targetTool.diff = summary;
            targetTool.display.addedLines = summary.added;
            targetTool.display.removedLines = summary.removed;
          }
        }
      }
    }
  }

  flushBot();
  return { messages, latestUsage, diffs };
}

export function findToolDiffInEntries(
  entries: SessionEntry[],
  toolCallId: string,
  normalize: (p: string) => string = defaultNormalizePath,
): FileDiffDocumentDto | null {
  let matchedPath = "file";
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const msg = entry.message as AgentMessage;
    const role = (msg as { role?: string }).role;
    if (role === "assistant") {
      const am = msg as AssistantMessage;
      for (const block of am.content) {
        if (block.type === "toolCall" && block.id === toolCallId) {
          if (typeof block.arguments?.path === "string") {
            matchedPath = normalize(block.arguments.path);
          }
          if (
            block.name === "write" &&
            typeof block.arguments?.content === "string"
          ) {
            return buildWriteDiffDocument(matchedPath, block.arguments.content);
          }
        }
      }
    } else if (role === "toolResult") {
      const tr = msg as ToolResultMessage;
      if (tr.toolCallId === toolCallId && tr.toolName === "edit") {
        const extracted = extractDiffDocFromEditDetails(matchedPath, tr.details);
        if (extracted) return extracted.doc;
      }
    }
  }
  return null;
}

export class LiveTurnMapper {
  private activeMsgId: string | null = null;
  private workId = "";
  private activeReasoningId: string | null = null;
  private activeTextId: string | null = null;
  private hasAssistantContent = false;
  private seqCounter = 0;
  private settled = false;
  private activeTurn: ChatMessageViewDto | null = null;
  private activeDiffs: Record<string, FileDiffDocumentDto> = {};
  private readonly toolCalls = new Map<
    string,
    Extract<MessageItemViewDto, { type: "toolCall" }>
  >();

  constructor(private readonly normalizePath: (p: string) => string = defaultNormalizePath) {}

  getSnapshot(): {
    activeTurn: ChatMessageViewDto | null;
    diffs: Record<string, FileDiffDocumentDto>;
  } {
    return {
      activeTurn: this.activeTurn ? structuredClone(this.activeTurn) : null,
      diffs: { ...this.activeDiffs },
    };
  }

  private recordMappedEvents(events: UiStreamEventDto[]): UiStreamEventDto[] {
    for (const uEv of events) {
      if (uEv.type === "turn_start") {
        this.activeTurn = {
          id: uEv.messageId,
          role: "assistant",
          ts: uEv.ts,
          attachments: [],
          items: [
            { type: "work", id: uEv.workId, active: true, stopped: false },
          ],
          streaming: true,
        };
      } else if (uEv.type === "diff_ready") {
        this.activeDiffs[uEv.toolCallId] = uEv.diff;
      } else if (
        this.activeTurn &&
        (uEv.type === "item_delta" ||
          uEv.type === "item_upsert" ||
          uEv.type === "turn_notice" ||
          uEv.type === "turn_error" ||
          uEv.type === "turn_done")
      ) {
        applyUiStreamEvent(this.activeTurn, uEv);
        if (uEv.type === "turn_done") {
          this.activeTurn = null;
          this.activeDiffs = {};
        }
      }
    }
    return events;
  }

  private ensureStarted(out: UiStreamEventDto[]): void {
    if (this.activeMsgId) return;
    this.seqCounter += 1;
    this.activeMsgId = `bot-${Date.now()}-${this.seqCounter}`;
    this.workId = `work-${this.activeMsgId}`;
    this.settled = false;
    out.push({
      type: "turn_start",
      messageId: this.activeMsgId,
      workId: this.workId,
      ts: Date.now(),
    });
  }

  private resetTurnState(): void {
    this.activeMsgId = null;
    this.workId = "";
    this.activeReasoningId = null;
    this.activeTextId = null;
    this.hasAssistantContent = false;
    this.activeTurn = null;
    this.toolCalls.clear();
  }

  mapEvent(ev: AgentSessionEvent): UiStreamEventDto[] {
    return this.recordMappedEvents(this.mapRawEvent(ev));
  }

  private mapRawEvent(ev: AgentSessionEvent): UiStreamEventDto[] {
    const out: UiStreamEventDto[] = [];
    const anyEv = ev as unknown as {
      type: string;
      aborted?: boolean;
      durationMs?: number;
      willRetry?: boolean;
    };

    switch (anyEv.type) {
      case "queue_update": {
        const qEv = ev as Extract<AgentSessionEvent, { type: "queue_update" }>;
        out.push({
          type: "queue_updated",
          steering: [...qEv.steering],
          followUp: [...qEv.followUp],
        });
        return out;
      }

      case "agent_start": {
        this.resetTurnState();
        this.ensureStarted(out);
        return out;
      }

      case "message_start": {
        this.ensureStarted(out);
        const startEv = ev as Extract<AgentSessionEvent, { type: "message_start" }>;
        if (startEv.message.role === "user") {
          const um = startEv.message as UserMessage & {
            id?: string;
            orchText?: string;
            orchAttachments?: AttachmentViewDto[];
          };
          this.seqCounter += 1;
          const userView = buildUserMessageView(
            um,
            um.id || `u-${Date.now()}-${this.seqCounter}`,
            Date.now(),
          );
          const splitPriorTurn = this.hasAssistantContent;
          out.push({ type: "user_committed", message: userView });
          if (splitPriorTurn) {
            this.resetTurnState();
            this.ensureStarted(out);
          }
        }
        return out;
      }

      case "message_update": {
        this.ensureStarted(out);
        const upd = ev as Extract<AgentSessionEvent, { type: "message_update" }>;
        const ame = upd.assistantMessageEvent;
        if (ame.type === "thinking_delta") {
          this.hasAssistantContent = true;
          if (!this.activeReasoningId) {
            this.seqCounter += 1;
            this.activeReasoningId = `r-${this.seqCounter}`;
          }
          out.push({
            type: "item_delta",
            itemId: this.activeReasoningId,
            itemType: "reasoning",
            delta: ame.delta,
          });
        } else if (ame.type === "thinking_end") {
          this.hasAssistantContent = true;
          if (this.activeReasoningId) {
            out.push({
              type: "item_upsert",
              item: {
                type: "reasoning",
                id: this.activeReasoningId,
                text: ame.content,
                active: false,
              },
            });
            this.activeReasoningId = null;
          }
        } else if (ame.type === "text_delta") {
          this.hasAssistantContent = true;
          if (this.activeReasoningId) {
            this.activeReasoningId = null;
          }
          if (!this.activeTextId) {
            this.seqCounter += 1;
            this.activeTextId = `t-${this.seqCounter}`;
          }
          out.push({
            type: "item_delta",
            itemId: this.activeTextId,
            itemType: "text",
            delta: ame.delta,
          });
        } else if (ame.type === "text_end") {
          this.activeTextId = null;
        } else if (ame.type === "error") {
          this.hasAssistantContent = true;
          out.push({
            type: "turn_error",
            message: ame.error.errorMessage || "Generation failed",
          });
        }
        return out;
      }

      case "message_end": {
        const endEv = ev as Extract<AgentSessionEvent, { type: "message_end" }>;
        if (endEv.message.role === "assistant") {
          const am = endEv.message as AssistantMessage;
          if (am.content.length > 0 || am.errorMessage) {
            this.hasAssistantContent = true;
          }
          if (am.usage) {
            out.push({
              type: "usage_updated",
              usage: toTurnUsage(am.usage),
            });
          }
          if (am.errorMessage) {
            out.push({ type: "turn_error", message: am.errorMessage });
          }
        }
        return out;
      }

      case "tool_execution_start": {
        this.ensureStarted(out);
        this.hasAssistantContent = true;
        this.activeTextId = null;
        this.activeReasoningId = null;
        const tsEv = ev as Extract<AgentSessionEvent, { type: "tool_execution_start" }>;
        let writeSummary: ToolDiffSummaryDto | null = null;
        if (
          tsEv.toolName === "write" &&
          typeof tsEv.args?.path === "string" &&
          typeof tsEv.args?.content === "string"
        ) {
          const rel = this.normalizePath(tsEv.args.path);
          const doc = buildWriteDiffDocument(rel, tsEv.args.content);
          writeSummary = summarizeDiff(tsEv.toolCallId, doc, 1);
          out.push({
            type: "diff_ready",
            toolCallId: tsEv.toolCallId,
            diff: doc,
          });
        }
        const item: Extract<MessageItemViewDto, { type: "toolCall" }> = {
          type: "toolCall",
          id: tsEv.toolCallId,
          name: tsEv.toolName,
          status: "running",
          display: inferToolDisplay(
            tsEv.toolName,
            tsEv.args,
            writeSummary,
            this.normalizePath,
          ),
          diff: writeSummary,
        };
        this.toolCalls.set(tsEv.toolCallId, item);
        out.push({ type: "item_upsert", item, workActive: true });
        return out;
      }

      case "tool_execution_update": {
        const tuEv = ev as Extract<AgentSessionEvent, { type: "tool_execution_update" }>;
        const tc = this.toolCalls.get(tuEv.toolCallId);
        if (tc) {
          const updated = { ...tc, output: toolResultText(tuEv.partialResult) };
          this.toolCalls.set(tuEv.toolCallId, updated);
          out.push({ type: "item_upsert", item: updated });
        }
        return out;
      }

      case "tool_execution_end": {
        const teEv = ev as Extract<AgentSessionEvent, { type: "tool_execution_end" }>;
        const tc = this.toolCalls.get(teEv.toolCallId);
        if (tc) {
          const updated: Extract<MessageItemViewDto, { type: "toolCall" }> = {
            ...tc,
            status: teEv.isError ? "error" : "completed",
            durationMs: typeof anyEv.durationMs === "number" ? anyEv.durationMs : null,
            output: toolResultText(teEv.result),
            display: { ...tc.display },
          };
          if (teEv.toolName === "edit") {
            const filePath = updated.display.fullPath || "file";
            const extracted = extractDiffDocFromEditDetails(
              filePath,
              (teEv.result as { details?: unknown } | undefined)?.details,
            );
            if (extracted) {
              out.push({
                type: "diff_ready",
                toolCallId: teEv.toolCallId,
                diff: extracted.doc,
              });
              const summary = summarizeDiff(
                teEv.toolCallId,
                extracted.doc,
                extracted.firstChangedLine,
              );
              updated.diff = summary;
              updated.display.addedLines = summary.added;
              updated.display.removedLines = summary.removed;
            }
          }
          this.toolCalls.set(teEv.toolCallId, updated);
          out.push({ type: "item_upsert", item: updated });
          if (
            (teEv.toolName === "edit" || teEv.toolName === "write") &&
            updated.display.fullPath
          ) {
            out.push({ type: "file_written", path: updated.display.fullPath });
          }
        }
        return out;
      }

      case "compaction_start": {
        this.ensureStarted(out);
        this.hasAssistantContent = true;
        out.push({ type: "turn_notice", notice: "Compacting conversation context…" });
        return out;
      }

      case "compaction_end": {
        const ceEv = ev as Extract<AgentSessionEvent, { type: "compaction_end" }>;
        out.push({ type: "turn_notice", notice: null });
        if (ceEv.result) {
          this.hasAssistantContent = true;
          this.seqCounter += 1;
          out.push({
            type: "item_upsert",
            item: {
              type: "compacted",
              id: `cmp-${Date.now()}-${this.seqCounter}`,
              ts: Date.now(),
              originalMessageCount: 0,
            },
          });
        }
        return out;
      }

      case "auto_retry_end": {
        const arEv = ev as Extract<AgentSessionEvent, { type: "auto_retry_end" }>;
        if (!arEv.success && arEv.finalError) {
          this.hasAssistantContent = true;
          out.push({ type: "turn_error", message: arEv.finalError });
        }
        return out;
      }

      case "agent_end": {
        if (!anyEv.willRetry && !this.settled) {
          this.settled = true;
          this.resetTurnState();
          out.push({ type: "turn_done", aborted: Boolean(anyEv.aborted) });
        }
        return out;
      }

      case "agent_settled": {
        if (!this.settled) {
          this.settled = true;
          this.resetTurnState();
          out.push({ type: "turn_done", aborted: Boolean(anyEv.aborted) });
        }
        return out;
      }

      default:
        return out;
    }
  }
}

export function applyUiStreamEvent(
  msg: ChatMessageViewDto,
  ev: UiStreamEventDto,
): void {
  switch (ev.type) {
    case "item_delta": {
      if (ev.itemType === "text") {
        for (const item of msg.items) {
          if (item.type === "work") item.active = false;
          if (item.type === "reasoning") item.active = false;
        }
      }
      const existing = msg.items.find((i) => i.id === ev.itemId);
      if (existing && existing.type === ev.itemType) {
        existing.text += ev.delta;
        if (existing.type === "reasoning") existing.active = true;
      } else if (ev.itemType === "reasoning") {
        msg.items.push({
          type: "reasoning",
          id: ev.itemId,
          text: ev.delta,
          active: true,
        });
      } else {
        msg.items.push({
          type: "text",
          id: ev.itemId,
          text: ev.delta,
        });
      }
      break;
    }

    case "item_upsert": {
      if (ev.workActive) {
        const hasActiveWork = msg.items.some((i) => i.type === "work" && i.active);
        if (!hasActiveWork) {
          msg.items.push({
            type: "work",
            id: `work-${msg.items.length}`,
            active: true,
            stopped: false,
          });
        }
      }
      const idx = msg.items.findIndex((i) => i.id === ev.item.id);
      if (idx >= 0) {
        msg.items[idx] = ev.item;
      } else {
        msg.items.push(ev.item);
      }
      if (ev.notice !== undefined) msg.notice = ev.notice;
      if (ev.error !== undefined) msg.error = ev.error;
      break;
    }

    case "turn_notice": {
      msg.notice = ev.notice ?? null;
      break;
    }

    case "turn_error": {
      msg.error = ev.message;
      break;
    }

    case "turn_done": {
      msg.streaming = false;
      for (const item of msg.items) {
        if (item.type === "work") {
          item.active = false;
          item.stopped = ev.aborted;
        }
        if (item.type === "reasoning") {
          item.active = false;
        }
      }
      break;
    }
  }
}
