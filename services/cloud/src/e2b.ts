import {
  DEFAULT_MAX_BYTES,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  formatDimensionNote,
  formatSize,
  generateDiffString,
  generateUnifiedPatch,
  resizeImage,
  truncateHead,
  type EditToolDetails,
  type EditToolInput,
  type ReadToolDetails,
  type ReadToolInput,
  type ToolDefinition,
  type WriteToolInput,
} from "@earendil-works/pi-coding-agent";
import {
  OrchError,
  detectMimeType,
  isBinaryBuffer,
  isTextMimeType,
  parseGrepLines,
  sanitizeUploadName,
  sortDirEntries,
} from "@orch/core";
import {
  E2B_IDLE_PAUSE_SECS,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_DIR_ENTRIES,
  MAX_SEARCH_RESULTS,
  MAX_TEXT_FILE_BYTES,
  SKIP_DIRS,
  classifyViewerKind,
  type AttachmentRefDto,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileSearchMatchDto,
} from "@orch/protocol";
import { Sandbox } from "e2b";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CloudConfig } from "./config.ts";

export const SANDBOX_USER = "user";
export const WORKSPACE_ROOT = "/home/user/workspace";
export const CLOUD_UPLOADS_ROOT = "/home/user/.orch/uploads";
const SWEEP_INTERVAL_MS = 10_000;
const TIMEOUT_BUMP_INTERVAL_MS = 15_000;
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

interface SandboxLease {
  key: string;
  userId: string;
  workspaceUri: string;
  sandbox: Sandbox;
  lastUsedAt: number;
  lastTimeoutBumpAt: number;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

const SANDBOX_HOME = "/home/user";

function resolveSandboxPath(inputPath: string, baseDir = WORKSPACE_ROOT): string {
  const raw = inputPath.trim().replace(/^@/, "").replace(/\\/g, "/");
  if (!raw || raw === ".") return baseDir;
  if (raw === "~") return SANDBOX_HOME;
  if (raw.startsWith("~/")) {
    return path.posix.resolve(SANDBOX_HOME, raw.slice(2));
  }
  return raw.startsWith("/")
    ? path.posix.normalize(raw)
    : path.posix.resolve(baseDir, raw);
}

function resolveToolTarget(rawPath: string, ctxCwd?: string): string {
  const baseDir = ctxCwd ? resolveSandboxPath(ctxCwd) : WORKSPACE_ROOT;
  return resolveSandboxPath(rawPath, baseDir);
}

function confineWorkspacePath(relPath: string): string {
  const raw = relPath.trim().replace(/\\/g, "/");
  if (!raw || raw === "." || raw === "/") return WORKSPACE_ROOT;

  let candidate = raw;
  if (candidate === "~") {
    return WORKSPACE_ROOT;
  }
  if (candidate.startsWith("~/")) {
    candidate = candidate.slice(2);
  }

  const isAbs = candidate.startsWith("/");
  const resolved = isAbs
    ? path.posix.normalize(candidate)
    : path.posix.normalize(`${WORKSPACE_ROOT}/${candidate}`);

  if (resolved === WORKSPACE_ROOT || resolved.startsWith(`${WORKSPACE_ROOT}/`)) {
    return resolved;
  }

  throw OrchError.badRequest(
    `Path "${relPath}" is outside workspace root (${WORKSPACE_ROOT}). Use a relative path or a path inside ${WORKSPACE_ROOT}.`,
  );
}

function buildSandboxCommandEnv(
  optsEnv: Record<string, string | undefined> | undefined,
  cwd: string,
): Record<string, string> {
  const envs: Record<string, string> = {
    HOME: SANDBOX_HOME,
    PWD: cwd,
    TERM: "xterm-256color",
  };
  if (optsEnv) {
    for (const [key, value] of Object.entries(optsEnv)) {
      if (
        typeof value === "string" &&
        key.startsWith("PI_") &&
        key !== "PI_SESSION_FILE"
      ) {
        envs[key] = value;
      }
    }
  }
  return envs;
}

function extractCommandExitResult(
  err: unknown,
): { exitCode: number; stdout: string; stderr: string } | null {
  if (!err || typeof err !== "object") return null;
  const candidate = err as {
    exitCode?: unknown;
    stdout?: unknown;
    stderr?: unknown;
  };
  if (typeof candidate.exitCode !== "number") return null;
  return {
    exitCode: candidate.exitCode,
    stdout: typeof candidate.stdout === "string" ? candidate.stdout : "",
    stderr: typeof candidate.stderr === "string" ? candidate.stderr : "",
  };
}

function assertSafeUploadSessionId(sessionId: string): string {
  if (!SESSION_ID_RE.test(sessionId) || sessionId === "." || sessionId === "..") {
    throw OrchError.badRequest("Invalid sessionId for upload storage");
  }
  return sessionId;
}

export function resolveRemoteUploadKeyPath(key: string): {
  sessionId: string;
  fileName: string;
  fullPath: string;
} {
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/");
  if (parts.length !== 2) {
    throw OrchError.badRequest("Invalid upload key");
  }
  const [sessionId, fileName] = parts;
  assertSafeUploadSessionId(sessionId!);
  if (!fileName || fileName === "." || fileName === "..") {
    throw OrchError.badRequest("Invalid upload filename");
  }
  const fullPath = path.posix.normalize(`${CLOUD_UPLOADS_ROOT}/${sessionId}/${fileName}`);
  if (!fullPath.startsWith(`${CLOUD_UPLOADS_ROOT}/`)) {
    throw OrchError.badRequest("Upload key escapes uploads directory");
  }
  return { sessionId: sessionId!, fileName, fullPath };
}

function toRelRemotePath(absPath: string): string {
  if (absPath === WORKSPACE_ROOT) return ".";
  if (absPath.startsWith(`${WORKSPACE_ROOT}/`)) {
    return absPath.slice(WORKSPACE_ROOT.length + 1);
  }
  return absPath.replace(/^\/+/, "");
}

function hasSkippedSegment(relPath: string): boolean {
  return relPath.split("/").some((segment) => SKIP_DIRS.has(segment));
}

function detectImageMagic(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function createPathMutex() {
  const queues = new Map<string, Promise<void>>();
  return async function withPathLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    queues.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (queues.get(key) === chained) {
        queues.delete(key);
      }
    }
  };
}

function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function normalizeForFuzzyMatch(text: string): string {
  return text
    .normalize("NFKC")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

function applySandboxEdits(
  rawText: string,
  edits: Array<{ oldText: string; newText: string }>,
  displayPath: string,
): { finalContent: string; baseContent: string; newContent: string } {
  const bom = rawText.startsWith("\uFEFF") ? "\uFEFF" : "";
  const original = bom ? rawText.slice(1) : rawText;
  const lineEnding = original.includes("\r\n") ? "\r\n" : "\n";
  const baseContent = normalizeToLF(original);

  const normalizedEdits = edits.map((edit, idx) => {
    const oldText = normalizeToLF(edit.oldText);
    const newText = normalizeToLF(edit.newText);
    if (!oldText) {
      throw new Error(
        edits.length === 1
          ? `oldText must not be empty in ${displayPath}.`
          : `edits[${idx}].oldText must not be empty in ${displayPath}.`,
      );
    }
    return { oldText, newText };
  });

  const exactAllMatch = normalizedEdits.every((e) => baseContent.includes(e.oldText));
  const searchBase = exactAllMatch ? baseContent : normalizeForFuzzyMatch(baseContent);

  const matched = normalizedEdits.map((edit, idx) => {
    const needle = exactAllMatch ? edit.oldText : normalizeForFuzzyMatch(edit.oldText);
    const index = searchBase.indexOf(needle);
    if (index === -1) {
      throw new Error(
        normalizedEdits.length === 1
          ? `Could not find the exact text in ${displayPath}. The old text must match exactly including all whitespace and newlines.`
          : `Could not find edits[${idx}] in ${displayPath}. The oldText must match exactly including all whitespace and newlines.`,
      );
    }
    const occurrences = searchBase.split(needle).length - 1;
    if (occurrences > 1) {
      throw new Error(
        normalizedEdits.length === 1
          ? `Found ${occurrences} occurrences of the text in ${displayPath}. The text must be unique. Please provide more context to make it unique.`
          : `Found ${occurrences} occurrences of edits[${idx}] in ${displayPath}. Each oldText must be unique. Please provide more context to make it unique.`,
      );
    }
    return {
      editIndex: idx,
      matchIndex: index,
      matchLength: needle.length,
      newText: edit.newText,
    };
  });

  matched.sort((a, b) => a.matchIndex - b.matchIndex);
  for (let i = 1; i < matched.length; i++) {
    const prev = matched[i - 1]!;
    const cur = matched[i]!;
    if (prev.matchIndex + prev.matchLength > cur.matchIndex) {
      throw new Error(
        `edits[${prev.editIndex}] and edits[${cur.editIndex}] overlap in ${displayPath}. Merge them into one edit or target disjoint regions.`,
      );
    }
  }

  let newContent = "";
  let cursor = 0;
  for (const m of matched) {
    newContent += searchBase.slice(cursor, m.matchIndex) + m.newText;
    cursor = m.matchIndex + m.matchLength;
  }
  newContent += searchBase.slice(cursor);

  if (searchBase === newContent) {
    throw new Error(
      normalizedEdits.length === 1
        ? `No changes made to ${displayPath}. The replacement produced identical content.`
        : `No changes made to ${displayPath}. The replacements produced identical content.`,
    );
  }

  const restored = lineEnding === "\r\n" ? newContent.replace(/\n/g, "\r\n") : newContent;
  return {
    finalContent: `${bom}${restored}`,
    baseContent: searchBase,
    newContent,
  };
}

async function readSandboxFileBytes(
  sandbox: Sandbox,
  targetPath: string,
  notFoundError: string,
  dirError: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const info = await sandbox.files
    .getInfo(targetPath, { user: SANDBOX_USER })
    .catch(() => null);
  if (!info) {
    throw new Error(notFoundError);
  }
  if (String(info.type).toLowerCase().includes("dir")) {
    throw new Error(dirError);
  }
  if (signal?.aborted) {
    throw new Error("Operation aborted");
  }
  const bytes = await sandbox.files.read(targetPath, {
    format: "bytes",
    user: SANDBOX_USER,
    signal,
  });
  if (signal?.aborted) {
    throw new Error("Operation aborted");
  }
  return Buffer.from(bytes);
}

async function writeSandboxBytes(
  sandbox: Sandbox,
  targetPath: string,
  data: string | Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw new Error("Operation aborted");
  }
  const bytes = typeof data === "string" ? Buffer.from(data, "utf-8") : data;
  const dir = path.posix.dirname(targetPath);
  const handle = await sandbox.commands.run(
    `mkdir -p -- ${shellQuote(dir)} && cat > ${shellQuote(targetPath)}`,
    {
      user: SANDBOX_USER,
      background: true,
      stdin: true,
      timeoutMs: 60_000,
    },
  );
  const onAbort = () => {
    void handle.kill().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const input = sandbox.commands.streamInput(handle.pid, { signal });
    if (bytes.byteLength > 0) {
      await input.send(bytes);
    }
    await input.close();
    await sandbox.commands.closeStdin(handle.pid, { signal });
    await handle.wait();
  } catch (err) {
    if (signal?.aborted) {
      throw new Error("Operation aborted");
    }
    const exitResult = extractCommandExitResult(err);
    if (exitResult) {
      throw new Error(
        exitResult.stderr.trim() ||
          exitResult.stdout.trim() ||
          `Failed to write ${targetPath} (exit ${exitResult.exitCode})`,
      );
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export class CloudE2bManager {
  private readonly leases = new Map<string, SandboxLease>();
  private readonly inflight = new Map<string, Promise<SandboxLease>>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private activeCheck?: (userId: string, workspaceUri: string) => boolean;

  constructor(private readonly config: CloudConfig) {}

  setActiveCheck(fn: (userId: string, workspaceUri: string) => boolean): void {
    this.activeCheck = fn;
  }

  startSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      void this.reconcileLeases();
    }, SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  private leaseKey(userId: string, workspaceUri: string): string {
    return `${userId}::${workspaceUri}`;
  }

  private touchSandbox(sandbox: Sandbox): void {
    const now = Date.now();
    for (const lease of this.leases.values()) {
      if (lease.sandbox.sandboxId !== sandbox.sandboxId) continue;
      lease.lastUsedAt = now;
      if (now - lease.lastTimeoutBumpAt >= TIMEOUT_BUMP_INTERVAL_MS) {
        lease.lastTimeoutBumpAt = now;
        void sandbox
          .setTimeout(E2B_IDLE_PAUSE_SECS * 1000)
          .catch(() => undefined);
      }
      break;
    }
  }

  async ensureSandbox(
    userId: string,
    workspaceUri: string,
    opts?: { repoUrl?: string | null; knownSandboxId?: string | null },
  ): Promise<Sandbox> {
    const key = this.leaseKey(userId, workspaceUri);
    const existing = this.leases.get(key);
    if (existing) {
      const running = await existing.sandbox.isRunning().catch(() => false);
      if (running) {
        const now = Date.now();
        existing.lastUsedAt = now;
        existing.lastTimeoutBumpAt = now;
        await existing.sandbox
          .setTimeout(E2B_IDLE_PAUSE_SECS * 1000)
          .catch(() => undefined);
        return existing.sandbox;
      }
      this.leases.delete(key);
    }

    const activePromise = this.inflight.get(key);
    if (activePromise) {
      const lease = await activePromise;
      return lease.sandbox;
    }

    const promise = (async () => {
      try {
        await this.evictIfOverCapacity(userId);

        let sandbox: Sandbox | null = null;
        if (opts?.knownSandboxId) {
          sandbox = await Sandbox.connect(opts.knownSandboxId, {
            apiKey: this.config.e2bApiKey,
          }).catch(() => null);
          if (sandbox) {
            await sandbox
              .setTimeout(E2B_IDLE_PAUSE_SECS * 1000)
              .catch(() => undefined);
          }
        }
        if (!sandbox) {
          sandbox = await Sandbox.create(this.config.e2bTemplateId, {
            apiKey: this.config.e2bApiKey,
            timeoutMs: E2B_IDLE_PAUSE_SECS * 1000,
            lifecycle: {
              onTimeout: "pause",
              autoResume: true,
            },
            metadata: { userId, workspaceUri },
          });
        }

        await this.initializeWorkspaceDir(sandbox, opts?.repoUrl ?? null);

        const now = Date.now();
        const lease: SandboxLease = {
          key,
          userId,
          workspaceUri,
          sandbox,
          lastUsedAt: now,
          lastTimeoutBumpAt: now,
        };
        this.leases.set(key, lease);
        return lease;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    const lease = await promise;
    return lease.sandbox;
  }

  private async initializeWorkspaceDir(
    sandbox: Sandbox,
    repoUrl: string | null,
  ): Promise<void> {
    await sandbox.commands.run(
      `mkdir -p ${WORKSPACE_ROOT} ${CLOUD_UPLOADS_ROOT}`,
      { user: SANDBOX_USER, timeoutMs: 15_000 },
    );

    const hasGit = await sandbox.files
      .exists(`${WORKSPACE_ROOT}/.git`, { user: SANDBOX_USER })
      .catch(() => false);
    if (hasGit) {
      await sandbox.commands
        .run(`git config --global --add safe.directory ${WORKSPACE_ROOT}`, {
          user: SANDBOX_USER,
          timeoutMs: 15_000,
        })
        .catch(() => undefined);
      return;
    }

    if (repoUrl && repoUrl.trim()) {
      const script = [
        `if [ ! -d ${WORKSPACE_ROOT}/.git ]; then`,
        `  rm -rf ${WORKSPACE_ROOT} && mkdir -p ${WORKSPACE_ROOT}`,
        `  git clone --depth 1 ${shellQuote(repoUrl.trim())} ${WORKSPACE_ROOT}`,
        `  git config --global --add safe.directory ${WORKSPACE_ROOT}`,
        `fi`,
      ].join("\n");
      try {
        const res = await sandbox.commands.run(script, {
          user: SANDBOX_USER,
          timeoutMs: 120_000,
        });
        if (res.exitCode !== 0) {
          throw OrchError.badRequest(
            `Failed to clone repository: ${res.stderr || res.stdout || "git clone failed"}`,
          );
        }
      } catch (err) {
        if (err instanceof OrchError) throw err;
        const exitErr = extractCommandExitResult(err);
        throw OrchError.badRequest(
          `Failed to clone repository: ${exitErr?.stderr || exitErr?.stdout || "git clone failed"}`,
        );
      }
      return;
    }

    await sandbox.commands.run(
      `cd ${WORKSPACE_ROOT} && git init -q && git config --global --add safe.directory ${WORKSPACE_ROOT}`,
      { user: SANDBOX_USER, timeoutMs: 30_000 },
    );
  }

  createPiTools(sandbox: Sandbox): ToolDefinition[] {
    const withPathLock = createPathMutex();
    const baseRead = createReadToolDefinition(WORKSPACE_ROOT);
    const baseEdit = createEditToolDefinition(WORKSPACE_ROOT);
    const baseWrite = createWriteToolDefinition(WORKSPACE_ROOT);

    const readTool = defineTool<typeof baseRead.parameters, ReadToolDetails | undefined>({
      name: baseRead.name,
      label: baseRead.label,
      description: baseRead.description,
      promptSnippet: baseRead.promptSnippet,
      promptGuidelines: baseRead.promptGuidelines,
      parameters: baseRead.parameters,
      constrainedSampling: baseRead.constrainedSampling,
      execute: async (_toolCallId, params: ReadToolInput, signal, _onUpdate, ctx) => {
        if (signal?.aborted) {
          throw new Error("Operation aborted");
        }
        this.touchSandbox(sandbox);
        const target = resolveToolTarget(params.path, ctx?.cwd);
        const raw = await readSandboxFileBytes(
          sandbox,
          target,
          `ENOENT: no such file or directory, open '${params.path}'`,
          `EISDIR: illegal operation on a directory, read '${params.path}'`,
          signal,
        );

        const imageMime = detectImageMagic(raw);
        if (imageMime) {
          const resized = await resizeImage(
            raw,
            imageMime,
            ctx?.model?.inputLimits?.images?.resize,
          );
          if (!resized) {
            const note = `Read image file [${imageMime}]`;
            return {
              content: [{ type: "text", text: note }],
              details: undefined,
            };
          }
          const dimNote = resized.wasResized ? formatDimensionNote(resized) : undefined;
          const note = dimNote
            ? `Read image file [${resized.mimeType}]\n${dimNote}`
            : `Read image file [${resized.mimeType}]`;
          const details: ReadToolDetails | undefined =
            ctx?.model && !ctx.model.input.includes("image")
              ? { imageUnsupportedByModel: ctx.model.id }
              : undefined;
          return {
            content: [
              { type: "text", text: note },
              { type: "image", data: resized.data, mimeType: resized.mimeType },
            ],
            details,
          };
        }

        const allLines = raw.toString("utf-8").split("\n");
        const totalFileLines = allLines.length;
        const startLine = params.offset ? Math.max(0, params.offset - 1) : 0;
        if (startLine >= totalFileLines) {
          throw new Error(
            `Offset ${params.offset} is beyond end of file (${totalFileLines} lines total)`,
          );
        }
        const startLineDisplay = startLine + 1;
        const endLine =
          params.limit === undefined
            ? undefined
            : Math.min(startLine + params.limit, totalFileLines);
        const userLimitedLines =
          params.limit === undefined
            ? undefined
            : Math.min(startLine + params.limit, totalFileLines) - startLine;
        const selected = allLines.slice(startLine, endLine).join("\n");
        const truncation = truncateHead(selected);

        let outputText: string;
        let details: ReadToolDetails | undefined;
        if (truncation.firstLineExceedsLimit) {
          const firstLineSize = formatSize(Buffer.byteLength(allLines[startLine] ?? "", "utf-8"));
          outputText = `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${params.path} | head -c ${DEFAULT_MAX_BYTES}]`;
          details = { truncation };
        } else if (truncation.truncated) {
          const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
          const nextOffset = endLineDisplay + 1;
          outputText =
            truncation.truncatedBy === "lines"
              ? `${truncation.content}\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`
              : `${truncation.content}\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Use offset=${nextOffset} to continue.]`;
          details = { truncation };
        } else if (
          userLimitedLines !== undefined &&
          startLine + userLimitedLines < totalFileLines
        ) {
          const remaining = totalFileLines - (startLine + userLimitedLines);
          const nextOffset = startLine + userLimitedLines + 1;
          outputText = `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`;
        } else {
          outputText = truncation.content;
        }

        return {
          content: [{ type: "text", text: outputText }],
          details,
        };
      },
    });

    const editTool = defineTool<typeof baseEdit.parameters, EditToolDetails | undefined>({
      name: baseEdit.name,
      label: baseEdit.label,
      description: baseEdit.description,
      promptSnippet: baseEdit.promptSnippet,
      promptGuidelines: baseEdit.promptGuidelines,
      parameters: baseEdit.parameters,
      constrainedSampling: baseEdit.constrainedSampling,
      prepareArguments: baseEdit.prepareArguments,
      execute: async (_toolCallId, params: EditToolInput, signal, _onUpdate, ctx) => {
        if (!Array.isArray(params.edits) || params.edits.length === 0) {
          throw new Error(
            "Edit tool input is invalid. edits must contain at least one replacement.",
          );
        }
        const target = resolveToolTarget(params.path, ctx?.cwd);
        return withPathLock(target, async () => {
          if (signal?.aborted) {
            throw new Error("Operation aborted");
          }
          this.touchSandbox(sandbox);
          const raw = (
            await readSandboxFileBytes(
              sandbox,
              target,
              `Could not edit file: ${params.path}. Error code: ENOENT.`,
              `Could not edit file: ${params.path}. Error code: EISDIR.`,
              signal,
            )
          ).toString("utf-8");
          const { finalContent, baseContent, newContent } = applySandboxEdits(
            raw,
            params.edits,
            params.path,
          );
          const { diff, firstChangedLine } = generateDiffString(baseContent, newContent);
          const patch = generateUnifiedPatch(params.path, baseContent, newContent);
          await writeSandboxBytes(sandbox, target, finalContent, signal);
          return {
            content: [
              {
                type: "text",
                text: `Successfully replaced ${params.edits.length} block(s) in ${params.path}.`,
              },
            ],
            details: { diff, patch, firstChangedLine },
          };
        });
      },
    });

    const writeTool = defineTool<typeof baseWrite.parameters, undefined>({
      name: baseWrite.name,
      label: baseWrite.label,
      description: baseWrite.description,
      promptSnippet: baseWrite.promptSnippet,
      promptGuidelines: baseWrite.promptGuidelines,
      parameters: baseWrite.parameters,
      constrainedSampling: baseWrite.constrainedSampling,
      execute: async (_toolCallId, params: WriteToolInput, signal, _onUpdate, ctx) => {
        const target = resolveToolTarget(params.path, ctx?.cwd);
        return withPathLock(target, async () => {
          if (signal?.aborted) {
            throw new Error("Operation aborted");
          }
          this.touchSandbox(sandbox);
          await writeSandboxBytes(sandbox, target, params.content, signal);
          return {
            content: [{ type: "text", text: `Successfully wrote to ${params.path}` }],
            details: undefined,
          };
        });
      },
    });

    const bashTool = createBashToolDefinition(WORKSPACE_ROOT, {
      operations: {
        exec: async (command, cwd, opts) => {
          this.touchSandbox(sandbox);
          const safeCwd = resolveSandboxPath(cwd);
          const handle = await sandbox.commands.run(command, {
            user: SANDBOX_USER,
            background: true,
            cwd: safeCwd,
            timeoutMs: (opts.timeout ?? 120) * 1000,
            envs: buildSandboxCommandEnv(opts.env, safeCwd),
            onStdout: (chunk) => {
              this.touchSandbox(sandbox);
              opts.onData(Buffer.from(chunk));
            },
            onStderr: (chunk) => {
              this.touchSandbox(sandbox);
              opts.onData(Buffer.from(chunk));
            },
          });

          const onAbort = () => {
            void handle.kill().catch(() => undefined);
          };
          if (opts.signal?.aborted) {
            onAbort();
          } else {
            opts.signal?.addEventListener("abort", onAbort, { once: true });
          }

          try {
            const res = await handle.wait();
            return { exitCode: res.exitCode ?? 0 };
          } catch (err) {
            const exitResult = extractCommandExitResult(err);
            if (exitResult) {
              return { exitCode: exitResult.exitCode };
            }
            throw err;
          } finally {
            opts.signal?.removeEventListener("abort", onAbort);
          }
        },
      },
    });

    const findTool = createFindToolDefinition(WORKSPACE_ROOT, {
      operations: {
        exists: async (absPath) =>
          sandbox.files.exists(resolveSandboxPath(absPath), {
            user: SANDBOX_USER,
          }),
        glob: async (pattern, cwd, opts) => {
          this.touchSandbox(sandbox);
          const safeCwd = resolveSandboxPath(cwd);
          const limit = Math.min(Math.max(opts.limit || 200, 1), 1000);
          const cmd = `cd ${shellQuote(safeCwd)} && find . -maxdepth 8 -name ${shellQuote(pattern)} -not -path '*/.git/*' -not -path '*/node_modules/*' | head -n ${limit}`;
          let stdout = "";
          try {
            const res = await sandbox.commands.run(cmd, {
              user: SANDBOX_USER,
              timeoutMs: 20_000,
            });
            stdout = res.stdout;
          } catch (err) {
            const exitResult = extractCommandExitResult(err);
            if (!exitResult) throw err;
            stdout = exitResult.stdout;
          }
          return stdout
            .split("\n")
            .map((l) => l.trim().replace(/^\.\//, ""))
            .filter(Boolean);
        },
      },
    });

    const lsTool = createLsToolDefinition(WORKSPACE_ROOT, {
      operations: {
        exists: async (absPath) =>
          sandbox.files.exists(resolveSandboxPath(absPath), {
            user: SANDBOX_USER,
          }),
        stat: async (absPath) => {
          const info = await sandbox.files.getInfo(resolveSandboxPath(absPath), {
            user: SANDBOX_USER,
          });
          return { isDirectory: () => String(info.type).toLowerCase().includes("dir") };
        },
        readdir: async (absPath) => {
          this.touchSandbox(sandbox);
          const items = await sandbox.files.list(resolveSandboxPath(absPath), {
            user: SANDBOX_USER,
          });
          return items.map((i) => i.name);
        },
      },
    });

    return [readTool, editTool, writeTool, bashTool, findTool, lsTool] as ToolDefinition[];
  }

  async saveUpload(
    sandbox: Sandbox,
    sessionId: string,
    opts: {
      bytes: Buffer;
      mime: string;
      name?: string | null;
      width?: number | null;
      height?: number | null;
    },
  ): Promise<AttachmentRefDto> {
    this.touchSandbox(sandbox);
    if (opts.bytes.byteLength > MAX_ATTACHMENT_SOURCE_BYTES) {
      throw OrchError.payloadTooLarge(
        `Upload exceeds max size of ${MAX_ATTACHMENT_SOURCE_BYTES} bytes`,
      );
    }
    const safeSession = assertSafeUploadSessionId(sessionId);
    const safeName = sanitizeUploadName(opts.name || "attachment");
    const uploadKey = `${safeSession}/${randomUUID()}-${safeName}`;
    const { fullPath } = resolveRemoteUploadKeyPath(uploadKey);

    await writeSandboxBytes(sandbox, fullPath, opts.bytes);

    return {
      uploadKey,
      name: opts.name?.trim() || safeName,
      mime: opts.mime || detectMimeType(safeName, opts.bytes),
      sizeBytes: opts.bytes.byteLength,
      width: opts.width ?? null,
      height: opts.height ?? null,
    };
  }

  async readUpload(
    sandbox: Sandbox,
    key: string,
  ): Promise<{ bytes: Buffer; mime: string; name?: string | null }> {
    this.touchSandbox(sandbox);
    const { fileName, fullPath } = resolveRemoteUploadKeyPath(key);
    const exists = await sandbox.files.exists(fullPath, {
      user: SANDBOX_USER,
    });
    if (!exists) {
      throw OrchError.notFound(`Upload not found: ${key}`);
    }
    const { bytes, truncated } = await this.readStreamBounded(
      sandbox,
      fullPath,
      MAX_ATTACHMENT_SOURCE_BYTES,
    );
    if (truncated) {
      throw OrchError.payloadTooLarge("Uploaded file exceeds max allowed size");
    }
    const displayName = fileName.replace(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
      "",
    );
    return {
      bytes,
      mime: detectMimeType(fullPath, bytes),
      name: displayName || fileName,
    };
  }

  async deleteSessionUploads(sandbox: Sandbox, sessionId: string): Promise<void> {
    this.touchSandbox(sandbox);
    const safeSession = assertSafeUploadSessionId(sessionId);
    await sandbox.commands
      .run(`rm -rf ${shellQuote(`${CLOUD_UPLOADS_ROOT}/${safeSession}`)}`, {
        user: SANDBOX_USER,
        timeoutMs: 10_000,
      })
      .catch(() => undefined);
  }

  private async readStreamBounded(
    sandbox: Sandbox,
    target: string,
    maxBytes: number,
  ): Promise<{ bytes: Buffer; truncated: boolean; totalSize?: number }> {
    const info = await sandbox.files
      .getInfo(target, { user: SANDBOX_USER })
      .catch(() => null);
    if (!info) {
      throw OrchError.notFound(`File not found: ${target}`);
    }
    if (String(info.type).toLowerCase().includes("dir")) {
      throw OrchError.badRequest(`Path is a directory: ${target}`);
    }

    const stream = await sandbox.files.read(target, {
      format: "stream",
      user: SANDBOX_USER,
    });
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let collected = 0;
    let truncated = false;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (collected + value.byteLength > maxBytes) {
          const remaining = maxBytes - collected;
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            collected += remaining;
          }
          truncated = true;
          break;
        }
        chunks.push(value);
        collected += value.byteLength;
      }
    } finally {
      if (truncated) {
        await reader.cancel().catch(() => undefined);
      }
      reader.releaseLock();
    }

    const bytes = Buffer.concat(chunks, collected);
    return {
      bytes,
      truncated,
      totalSize: typeof info.size === "number" ? info.size : undefined,
    };
  }

  async listFiles(
    sandbox: Sandbox,
    dir?: string,
  ): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
    this.touchSandbox(sandbox);
    const target = confineWorkspacePath(dir || ".");
    const isSubdir = Boolean(dir && dir !== "." && dir !== "/");
    const items = await sandbox.files.list(target, {
      depth: isSubdir ? 1 : 8,
      user: SANDBOX_USER,
    });
    const entries: DirEntryDto[] = [];
    let truncated = false;

    for (const item of items) {
      const isDir = String(item.type).toLowerCase().includes("dir");
      const rel = toRelRemotePath(item.path || `${target}/${item.name}`);
      if (!rel || rel === "." || hasSkippedSegment(rel)) continue;
      if (isDir && SKIP_DIRS.has(item.name)) continue;
      entries.push({
        name: item.name,
        path: rel,
        isDir,
        sizeBytes: isDir ? null : Number(item.size ?? 0),
        modifiedAt: item.modifiedTime ? new Date(item.modifiedTime).toISOString() : null,
      });
      if (entries.length >= MAX_DIR_ENTRIES) {
        truncated = true;
        break;
      }
    }

    return { entries: sortDirEntries(entries), truncated };
  }

  async readFileContent(
    sandbox: Sandbox,
    filePath: string,
  ): Promise<FileContentResponseDto> {
    this.touchSandbox(sandbox);
    const target = confineWorkspacePath(filePath);
    const { bytes, truncated, totalSize } = await this.readStreamBounded(
      sandbox,
      target,
      MAX_TEXT_FILE_BYTES,
    );
    const mimeType = detectMimeType(target, bytes);
    const binary = isBinaryBuffer(bytes) || !isTextMimeType(mimeType);
    const relPath = toRelRemotePath(target);
    const sizeBytes = totalSize ?? bytes.byteLength;
    if (binary) {
      return {
        path: relPath,
        mime: mimeType,
        isBinary: true,
        viewerKind: classifyViewerKind(relPath, mimeType, true),
        content: null,
        truncated: false,
        sizeBytes,
      };
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return {
      path: relPath,
      mime: mimeType,
      isBinary: false,
      viewerKind: classifyViewerKind(relPath, mimeType, false),
      content: text,
      truncated,
      sizeBytes,
    };
  }

  async readFileBytes(
    sandbox: Sandbox,
    filePath: string,
  ): Promise<{ bytes: Buffer; mime: string }> {
    this.touchSandbox(sandbox);
    const target = confineWorkspacePath(filePath);
    const { bytes, truncated } = await this.readStreamBounded(
      sandbox,
      target,
      MAX_ATTACHMENT_SOURCE_BYTES,
    );
    if (truncated) {
      throw OrchError.payloadTooLarge(
        `File exceeds max download size of ${MAX_ATTACHMENT_SOURCE_BYTES} bytes`,
      );
    }
    return {
      bytes,
      mime: detectMimeType(target, bytes),
    };
  }

  async searchFiles(
    sandbox: Sandbox,
    query: string,
  ): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
    this.touchSandbox(sandbox);
    const q = query.trim();
    if (!q) return { matches: [], truncated: false };
    const excludes = Array.from(SKIP_DIRS)
      .map((d) => `--exclude-dir=${shellQuote(d)}`)
      .join(" ");
    const cmd = `cd ${shellQuote(WORKSPACE_ROOT)} && grep -rnIHF --color=never -i --max-count=5 ${excludes} -- ${shellQuote(q)} . | head -n ${MAX_SEARCH_RESULTS + 1}; exit "\${PIPESTATUS[0]}"`;
    let stdout = "";
    try {
      const res = await sandbox.commands.run(cmd, {
        user: SANDBOX_USER,
        timeoutMs: 25_000,
      });
      stdout = res.stdout;
    } catch (err) {
      const exitResult = extractCommandExitResult(err);
      if (!exitResult || (exitResult.exitCode !== 1 && exitResult.exitCode !== 141)) {
        throw err;
      }
      stdout = exitResult.stdout;
    }
    return parseGrepLines(stdout, MAX_SEARCH_RESULTS);
  }

  private async evictIfOverCapacity(userId: string): Promise<void> {
    const userLeases = Array.from(this.leases.values())
      .filter((l) => l.userId === userId)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    while (userLeases.length >= this.config.maxSandboxLeasesPerUser) {
      const oldest = userLeases.shift();
      if (oldest) {
        this.leases.delete(oldest.key);
        await oldest.sandbox.pause().catch(() => undefined);
      }
    }

    const allLeases = Array.from(this.leases.values()).sort(
      (a, b) => a.lastUsedAt - b.lastUsedAt,
    );
    while (allLeases.length >= this.config.maxSandboxLeasesTotal) {
      const oldest = allLeases.shift();
      if (oldest) {
        this.leases.delete(oldest.key);
        await oldest.sandbox.pause().catch(() => undefined);
      }
    }
  }

  private async reconcileLeases(): Promise<void> {
    const now = Date.now();
    const cutoff = now - E2B_IDLE_PAUSE_SECS * 1000;
    for (const [key, lease] of this.leases) {
      if (this.activeCheck?.(lease.userId, lease.workspaceUri)) {
        lease.lastUsedAt = now;
        if (now - lease.lastTimeoutBumpAt >= TIMEOUT_BUMP_INTERVAL_MS) {
          lease.lastTimeoutBumpAt = now;
          void lease.sandbox
            .setTimeout(E2B_IDLE_PAUSE_SECS * 1000)
            .catch(() => undefined);
        }
        continue;
      }
      if (lease.lastUsedAt < cutoff) {
        this.leases.delete(key);
        await lease.sandbox.pause().catch(() => undefined);
      }
    }
  }

  async pauseAllActive(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    const entries = Array.from(this.leases.values());
    this.leases.clear();
    await Promise.race([
      Promise.allSettled(entries.map((l) => l.sandbox.pause().catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 25_000)),
    ]);
  }
}
