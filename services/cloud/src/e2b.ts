import { Workspace } from "@mastra/core/workspace";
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

    const mastraSandbox = new E2BSandbox({
      id: `e2b-${sandbox.sandboxId}`,
      sandboxId: sandbox.sandboxId,
      template: this.config.e2bTemplateId,
      apiKey: this.config.e2bApiKey,
      user: SANDBOX_USER,
      timeout: E2B_IDLE_PAUSE_SECS * 1000,
      lifecycle: {
        onTimeout: "pause",
        autoResume: true,
      },
      instructions: ({ defaultInstructions }) =>
        `${defaultInstructions}\nThe active repository directory is ${WORKSPACE_ROOT}.`,
    });

    const writeHooks = createWorkspaceChangeHooks({
      rootPath: WORKSPACE_ROOT,
      onFileWritten: opts.onFileWritten,
    });

    const workspace = new Workspace({
      id: `ws-${sandbox.sandboxId}`,
      name: opts.workspaceUri,
      filesystem: mastraSandbox.filesystem,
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
  ): Promise<void> {
    await sandbox.commands.run(
      `mkdir -p ${WORKSPACE_ROOT}`,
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
