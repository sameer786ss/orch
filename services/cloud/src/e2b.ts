import {
  PermissionError,
  Workspace,
  type CopyOptions,
  type FileContent,
  type FileEntry,
  type FileStat,
  type FilesystemInfo,
  type ListOptions,
  type ProviderStatus,
  type ReadOptions,
  type RemoveOptions,
  type WorkspaceFilesystem,
  type WriteOptions,
} from "@mastra/core/workspace";
import { E2BSandbox } from "@mastra/e2b";
import {
  OrchError,
  createWorkspaceChangeHooks,
  detectMimeType,
  isBinaryBuffer,
  isTextMimeType,
  parseRipgrepJson,
  sortDirEntries,
} from "@orch/core";
import {
  CLOUD_SCRATCH_WORKSPACE,
  E2B_IDLE_PAUSE_SECS,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_DIR_ENTRIES,
  MAX_SEARCH_RESULTS,
  MAX_TEXT_FILE_BYTES,
  SKIP_DIRS,
  classifyViewerKind,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileSearchMatchDto,
} from "@orch/protocol";
import { Sandbox } from "e2b";
import path from "node:path";
import type { CloudConfig } from "./config.ts";

export const SANDBOX_USER = "user";
export const WORKSPACE_ROOT = "/home/user/workspace";
const SWEEP_INTERVAL_MS = 10_000;
const TIMEOUT_BUMP_INTERVAL_MS = 15_000;

interface SandboxLease {
  key: string;
  userId: string;
  workspaceUri: string;
  sandbox: Sandbox;
  workspace?: Workspace;
  lastUsedAt: number;
  lastTimeoutBumpAt: number;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function normalizeConfinedPath(inputPath: string): string | null {
  const raw = inputPath.trim().replace(/\\/g, "/");
  if (!raw || raw === "." || raw === "/" || raw === "~") {
    return WORKSPACE_ROOT;
  }

  const candidate = raw.startsWith("~/") ? raw.slice(2) : raw;
  const resolved = candidate.startsWith("/")
    ? path.posix.normalize(candidate)
    : path.posix.normalize(`${WORKSPACE_ROOT}/${candidate}`);

  if (resolved === WORKSPACE_ROOT || resolved.startsWith(`${WORKSPACE_ROOT}/`)) {
    return resolved;
  }
  return null;
}

function confineWorkspacePath(relPath: string): string {
  const resolved = normalizeConfinedPath(relPath);
  if (resolved) return resolved;
  throw OrchError.badRequest(
    `Path "${relPath}" is outside workspace root (${WORKSPACE_ROOT}). Use a relative path or a path inside ${WORKSPACE_ROOT}.`,
  );
}

class RootedE2bFilesystem implements WorkspaceFilesystem {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly basePath = WORKSPACE_ROOT;
  readonly readOnly?: boolean;

  constructor(private readonly inner: WorkspaceFilesystem) {
    this.id = inner.id;
    this.name = inner.name;
    this.provider = inner.provider;
    this.readOnly = inner.readOnly;
  }

  get status(): ProviderStatus {
    return this.inner.status;
  }
  set status(value: ProviderStatus) {
    this.inner.status = value;
  }

  get error(): string | undefined {
    return this.inner.error;
  }
  set error(value: string | undefined) {
    this.inner.error = value;
  }

  private resolveOrThrow(inputPath: string): string {
    const resolved = normalizeConfinedPath(inputPath);
    if (resolved) return resolved;
    throw new PermissionError(
      inputPath,
      `access (path is outside the workspace; use a relative path or a path inside ${WORKSPACE_ROOT})`,
    );
  }

  async getCommandCwd(): Promise<string> {
    return WORKSPACE_ROOT;
  }

  resolveAbsolutePath(inputPath: string): string | undefined {
    return normalizeConfinedPath(inputPath) ?? undefined;
  }

  getInstructions(): string {
    return `E2B workspace filesystem at "${WORKSPACE_ROOT}". Relative paths resolve from this directory. File access is restricted to this directory.`;
  }

  init(): void | Promise<void> {
    return this.inner.init?.();
  }

  destroy(): void | Promise<void> {
    return this.inner.destroy?.();
  }

  isReady(): boolean | Promise<boolean> {
    return this.inner.isReady?.() ?? this.status === "ready";
  }

  async getInfo(): Promise<FilesystemInfo> {
    const info = await this.inner.getInfo?.();
    return {
      id: this.id,
      name: this.name,
      provider: this.provider,
      readOnly: this.readOnly,
      status: this.status,
      error: this.error,
      ...info,
      metadata: {
        ...info?.metadata,
        basePath: WORKSPACE_ROOT,
        contained: true,
      },
    };
  }

  readFile(filePath: string, options?: ReadOptions): Promise<string | Buffer> {
    return this.inner.readFile(this.resolveOrThrow(filePath), options);
  }

  writeFile(
    filePath: string,
    content: FileContent,
    options?: WriteOptions,
  ): Promise<void> {
    return this.inner.writeFile(this.resolveOrThrow(filePath), content, options);
  }

  appendFile(filePath: string, content: FileContent): Promise<void> {
    return this.inner.appendFile(this.resolveOrThrow(filePath), content);
  }

  deleteFile(filePath: string, options?: RemoveOptions): Promise<void> {
    return this.inner.deleteFile(this.resolveOrThrow(filePath), options);
  }

  copyFile(src: string, dest: string, options?: CopyOptions): Promise<void> {
    return this.inner.copyFile(
      this.resolveOrThrow(src),
      this.resolveOrThrow(dest),
      options,
    );
  }

  moveFile(src: string, dest: string, options?: CopyOptions): Promise<void> {
    return this.inner.moveFile(
      this.resolveOrThrow(src),
      this.resolveOrThrow(dest),
      options,
    );
  }

  mkdir(dirPath: string, options?: { recursive?: boolean }): Promise<void> {
    return this.inner.mkdir(this.resolveOrThrow(dirPath), options);
  }

  rmdir(dirPath: string, options?: RemoveOptions): Promise<void> {
    return this.inner.rmdir(this.resolveOrThrow(dirPath), options);
  }

  readdir(dirPath: string, options?: ListOptions): Promise<FileEntry[]> {
    return this.inner.readdir(this.resolveOrThrow(dirPath), options);
  }

  exists(targetPath: string): Promise<boolean> {
    return this.inner.exists(this.resolveOrThrow(targetPath));
  }

  async stat(targetPath: string): Promise<FileStat> {
    const res = await this.inner.stat(this.resolveOrThrow(targetPath));
    return {
      ...res,
      path: toRelRemotePath(res.path),
    };
  }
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

        await this.initializeWorkspaceDir(
          sandbox,
          opts?.repoUrl ?? null,
          workspaceUri === CLOUD_SCRATCH_WORKSPACE,
        );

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

  createMastraWorkspace(
    sandbox: Sandbox,
    opts: {
      workspaceUri: string;
      onFileWritten?: (relPath: string) => void;
    },
  ): Workspace {
    this.touchSandbox(sandbox);
    let activeLease: SandboxLease | undefined;
    for (const lease of this.leases.values()) {
      if (lease.sandbox.sandboxId === sandbox.sandboxId && lease.workspaceUri === opts.workspaceUri) {
        activeLease = lease;
        if (lease.workspace) {
          return lease.workspace;
        }
        break;
      }
    }

    const isScratch = opts.workspaceUri === CLOUD_SCRATCH_WORKSPACE;
    const mastraSandbox = new E2BSandbox({
      id: `e2b-${sandbox.sandboxId}`,
      sandboxId: sandbox.sandboxId,
      template: this.config.e2bTemplateId,
      apiKey: this.config.e2bApiKey,
      user: SANDBOX_USER,
      workingDirectory: WORKSPACE_ROOT,
      timeout: E2B_IDLE_PAUSE_SECS * 1000,
      lifecycle: {
        onTimeout: "pause",
        autoResume: true,
      },
      instructions: ({ defaultInstructions }) =>
        isScratch
          ? `${defaultInstructions}\nThe active working directory is ${WORKSPACE_ROOT}.`
          : `${defaultInstructions}\nThe active project repository directory is ${WORKSPACE_ROOT}.`,
    });

    const writeHooks = createWorkspaceChangeHooks({
      rootPath: WORKSPACE_ROOT,
      onFileWritten: opts.onFileWritten,
    });

    const workspace = new Workspace({
      id: `ws-${sandbox.sandboxId}`,
      name: opts.workspaceUri,
      filesystem: new RootedE2bFilesystem(mastraSandbox.filesystem),
      sandbox: mastraSandbox,
      tools: {
        ...writeHooks,
        mastra_workspace_execute_command: {
          backgroundProcesses: {
            abortSignal: null,
          },
        },
      },
    });
    if (activeLease) {
      activeLease.workspace = workspace;
    }
    return workspace;
  }

  private async initializeWorkspaceDir(
    sandbox: Sandbox,
    repoUrl: string | null,
    isScratch: boolean,
  ): Promise<void> {
    await sandbox.commands.run(
      `mkdir -p ${WORKSPACE_ROOT}`,
      { user: SANDBOX_USER, timeoutMs: 15_000 },
    );

    if (isScratch && !repoUrl?.trim()) {
      return;
    }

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
      .map((d) => `--glob ${shellQuote(`!${d}`)}`)
      .join(" ");
    const cmd = `cd ${shellQuote(WORKSPACE_ROOT)} && rg --json --ignore-case --fixed-strings --no-follow --max-count 5 --max-filesize 512K ${excludes} -- ${shellQuote(q)} . | head -n ${MAX_SEARCH_RESULTS * 2}; exit "\${PIPESTATUS[0]}"`;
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
    return parseRipgrepJson(stdout, MAX_SEARCH_RESULTS);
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
