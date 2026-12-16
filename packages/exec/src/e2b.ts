import {
  CLOUD_DEFAULT_WORKSPACE,
  COMMAND_FOREGROUND_TIMEOUT_MS,
  E2B_IDLE_PAUSE_SECS,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_DIR_ENTRIES,
  MAX_SEARCH_RESULTS,
  MAX_TEXT_FILE_BYTES,
  OrchError,
  SKIP_DIRS,
  classifyViewerKind,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileSearchMatchDto,
} from "@orch/protocol";
import { Sandbox, type CommandHandle } from "e2b";
import ignore from "ignore";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  MAX_VISION_IMAGE_BYTES,
  appendBoundedOutput,
  applyExactReplacement,
  applyMultiReplacements,
  detectMimeType,
  isBinaryBuffer,
  isTextMimeType,
  isVisionMime,
  parseRipgrepJson,
  sliceTextLines,
  sortDirEntries,
} from "./shared.ts";
import type {
  CommandStatusResult,
  ExecutionDriver,
  FileEditSpec,
  RunCommandResult,
  ViewFileResult,
} from "./types.ts";

export const SANDBOX_USER = "user";
export const E2B_WORKSPACE_ROOT = "/home/user/workspace";
const SWEEP_INTERVAL_MS = 10_000;
const TIMEOUT_BUMP_INTERVAL_MS = 15_000;
const BG_COMMAND_RETENTION_MS = 15 * 60_000;
const BG_COMMAND_MAX_ENTRIES = 200;

export interface CloudE2bConfig {
  e2bApiKey: string;
  e2bTemplateId: string;
  maxSandboxLeasesPerUser: number;
  maxSandboxLeasesTotal: number;
}

interface SandboxLease {
  key: string;
  userId: string;
  workspaceUri: string;
  sandbox: Sandbox;
  lastUsedAt: number;
  lastTimeoutBumpAt: number;
}

interface E2bBgCommand {
  id: string;
  sandbox: Sandbox;
  handle: CommandHandle;
  output: string;
  exited: boolean;
  exitedAt: number | null;
  exitCode: number | null;
  donePromise: Promise<number>;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function normalizeConfinedPath(inputPath: string): string | null {
  const raw = inputPath.trim().replace(/\\/g, "/");
  if (!raw || raw === "." || raw === "/" || raw === "~") {
    return E2B_WORKSPACE_ROOT;
  }
  const candidate = raw.startsWith("~/") ? raw.slice(2) : raw;
  const resolved = candidate.startsWith("/")
    ? path.posix.normalize(candidate)
    : path.posix.normalize(`${E2B_WORKSPACE_ROOT}/${candidate}`);

  if (resolved === E2B_WORKSPACE_ROOT || resolved.startsWith(`${E2B_WORKSPACE_ROOT}/`)) {
    return resolved;
  }
  return null;
}

function confineWorkspacePath(relPath: string): string {
  const resolved = normalizeConfinedPath(relPath);
  if (resolved) return resolved;
  throw OrchError.badRequest(
    `Path "${relPath}" is outside workspace root (${E2B_WORKSPACE_ROOT}). Use a relative path or a path inside ${E2B_WORKSPACE_ROOT}.`,
  );
}

function toRelRemotePath(absPath: string): string {
  if (absPath === E2B_WORKSPACE_ROOT) return ".";
  if (absPath.startsWith(`${E2B_WORKSPACE_ROOT}/`)) {
    return absPath.slice(E2B_WORKSPACE_ROOT.length + 1);
  }
  return absPath.replace(/^\/+/, "");
}

function hasSkippedSegment(relPath: string): boolean {
  return relPath.split("/").some((segment) => SKIP_DIRS.has(segment));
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

export class CloudE2bManager {
  private readonly leases = new Map<string, SandboxLease>();
  private readonly inflight = new Map<string, Promise<SandboxLease>>();
  private readonly bgCommands = new Map<string, E2bBgCommand>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private activeCheck?: (userId: string, workspaceUri: string) => boolean;

  constructor(private readonly config: CloudE2bConfig) {}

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

  touchSandbox(sandbox: Sandbox): void {
    const now = Date.now();
    for (const lease of this.leases.values()) {
      if (lease.sandbox.sandboxId !== sandbox.sandboxId) continue;
      lease.lastUsedAt = now;
      if (now - lease.lastTimeoutBumpAt >= TIMEOUT_BUMP_INTERVAL_MS) {
        lease.lastTimeoutBumpAt = now;
        void sandbox.setTimeout(E2B_IDLE_PAUSE_SECS * 1000).catch(() => undefined);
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
            await sandbox.setTimeout(E2B_IDLE_PAUSE_SECS * 1000).catch(() => undefined);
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
          workspaceUri === CLOUD_DEFAULT_WORKSPACE,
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

  private async initializeWorkspaceDir(
    sandbox: Sandbox,
    repoUrl: string | null,
    isDefaultWorkspace: boolean,
  ): Promise<void> {
    await sandbox.commands.run(`mkdir -p ${E2B_WORKSPACE_ROOT}`, {
      user: SANDBOX_USER,
      timeoutMs: 15_000,
    });

    if (isDefaultWorkspace && !repoUrl?.trim()) {
      return;
    }

    const hasGit = await sandbox.files
      .exists(`${E2B_WORKSPACE_ROOT}/.git`, { user: SANDBOX_USER })
      .catch(() => false);
    if (hasGit) {
      await sandbox.commands
        .run(`git config --global --add safe.directory ${E2B_WORKSPACE_ROOT}`, {
          user: SANDBOX_USER,
          timeoutMs: 15_000,
        })
        .catch(() => undefined);
      return;
    }

    if (repoUrl && repoUrl.trim()) {
      const script = [
        `if [ ! -d ${E2B_WORKSPACE_ROOT}/.git ]; then`,
        `  rm -rf ${E2B_WORKSPACE_ROOT} && mkdir -p ${E2B_WORKSPACE_ROOT}`,
        `  git clone --depth 1 ${shellQuote(repoUrl.trim())} ${E2B_WORKSPACE_ROOT}`,
        `  git config --global --add safe.directory ${E2B_WORKSPACE_ROOT}`,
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
      `cd ${E2B_WORKSPACE_ROOT} && git init -q && git config --global --add safe.directory ${E2B_WORKSPACE_ROOT}`,
      { user: SANDBOX_USER, timeoutMs: 30_000 },
    );
  }

  private pruneBgCommands(): void {
    const cutoff = Date.now() - BG_COMMAND_RETENTION_MS;
    for (const [id, entry] of this.bgCommands) {
      if (entry.exited && entry.exitedAt !== null && entry.exitedAt < cutoff) {
        this.bgCommands.delete(id);
      }
    }
    if (this.bgCommands.size > BG_COMMAND_MAX_ENTRIES) {
      for (const [id, entry] of this.bgCommands) {
        if (this.bgCommands.size <= BG_COMMAND_MAX_ENTRIES) break;
        if (entry.exited) this.bgCommands.delete(id);
      }
    }
  }

  registerBgCommand(
    sandbox: Sandbox,
    handle: CommandHandle,
    initialOutput = "",
  ): E2bBgCommand {
    this.pruneBgCommands();
    const id = `cmd_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const entry: E2bBgCommand = {
      id,
      sandbox,
      handle,
      output: initialOutput,
      exited: false,
      exitedAt: null,
      exitCode: null,
      donePromise: Promise.resolve(0),
    };
    entry.donePromise = handle
      .wait()
      .then((res) => {
        entry.exited = true;
        entry.exitedAt = Date.now();
        entry.exitCode = res.exitCode ?? 0;
        return entry.exitCode;
      })
      .catch((err: unknown) => {
        const exitRes = extractCommandExitResult(err);
        entry.exited = true;
        entry.exitedAt = Date.now();
        entry.exitCode = exitRes?.exitCode ?? 1;
        return entry.exitCode;
      });

    this.bgCommands.set(id, entry);
    return entry;
  }

  getBgCommand(commandId: string): E2bBgCommand {
    this.pruneBgCommands();
    const entry = this.bgCommands.get(commandId);
    if (!entry) throw OrchError.notFound(`Command not found: ${commandId}`);
    return entry;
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
          void lease.sandbox.setTimeout(E2B_IDLE_PAUSE_SECS * 1000).catch(() => undefined);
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

export class E2bExecDriver implements ExecutionDriver {
  readonly cwd = E2B_WORKSPACE_ROOT;
  readonly workspaceUri: string;

  constructor(
    private readonly opts: {
      userId: string;
      workspaceUri: string;
      e2b: CloudE2bManager;
      resolveSandbox: () => Promise<Sandbox>;
      onFileWritten?: (relPath: string) => void;
    },
  ) {
    this.workspaceUri = opts.workspaceUri;
  }

  private async getSandbox(): Promise<Sandbox> {
    const sandbox = await this.opts.resolveSandbox();
    this.opts.e2b.touchSandbox(sandbox);
    return sandbox;
  }

  private async assertNoSymlinkEscape(sandbox: Sandbox, target: string): Promise<void> {
    const quoted = shellQuote(target);
    const parentQuoted = shellQuote(path.posix.dirname(target));
    const cmd = `ROOT=$(readlink -f ${shellQuote(E2B_WORKSPACE_ROOT)}); CHECK=$(if [ -e ${quoted} ] || [ -L ${quoted} ]; then readlink -f ${quoted}; else readlink -f ${parentQuoted}; fi); printf '%s\\n%s\\n' "$ROOT" "$CHECK"`;
    const res = await sandbox.commands.run(cmd, { user: SANDBOX_USER, timeoutMs: 10_000 });
    const [rootReal, targetReal] = res.stdout.trim().split("\n");
    if (!rootReal || !targetReal) return;
    if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}/`)) {
      throw OrchError.badRequest("Symlink target escapes workspace root");
    }
  }

  private async createIgnoreFilter(sandbox: Sandbox) {
    const ig = ignore();
    for (const dir of SKIP_DIRS) {
      ig.add(dir);
      ig.add(`${dir}/`);
    }
    const raw = await sandbox.files
      .read(`${E2B_WORKSPACE_ROOT}/.gitignore`, { user: SANDBOX_USER })
      .catch(() => null);
    if (typeof raw === "string") {
      ig.add(raw);
    }
    return ig;
  }

  async viewFile(
    filePath: string,
    opts?: { startLine?: number; endLine?: number; allowVision?: boolean },
  ): Promise<ViewFileResult> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(filePath);
    await this.assertNoSymlinkEscape(sandbox, target);
    const relPath = toRelRemotePath(target);

    const { bytes, truncated, totalSize } = await this.readStreamBounded(
      sandbox,
      target,
      Math.max(MAX_TEXT_FILE_BYTES, MAX_VISION_IMAGE_BYTES),
    );
    const mimeType = detectMimeType(target, bytes);
    const sizeBytes = totalSize ?? bytes.byteLength;

    if (opts?.allowVision && isVisionMime(mimeType) && sizeBytes <= MAX_VISION_IMAGE_BYTES && !truncated) {
      return {
        kind: "image",
        path: relPath,
        mime: mimeType,
        dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
        sizeBytes,
      };
    }

    const bounded = bytes.subarray(0, MAX_TEXT_FILE_BYTES);
    const textTruncated = bytes.byteLength > MAX_TEXT_FILE_BYTES || truncated;
    const binary = isBinaryBuffer(bounded) || (!isTextMimeType(mimeType) && sizeBytes > 0);
    if (binary) {
      return {
        kind: "binary",
        path: relPath,
        mime: mimeType,
        viewerKind: classifyViewerKind(relPath, mimeType, true),
        sizeBytes,
      };
    }

    const sliced = sliceTextLines(
      new TextDecoder("utf-8", { fatal: false }).decode(bounded),
      opts?.startLine,
      opts?.endLine,
    );
    return {
      kind: "text",
      path: relPath,
      content: sliced.content,
      startLine: sliced.startLine,
      endLine: sliced.endLine,
      totalLines: sliced.totalLines,
      truncated: sliced.truncated || textTruncated,
    };
  }

  async writeFile(filePath: string, content: string): Promise<{ path: string; bytes: number }> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(filePath);
    const relPath = toRelRemotePath(target);
    const parent = path.posix.dirname(target);
    if (parent && parent !== E2B_WORKSPACE_ROOT) {
      await sandbox.commands.run(`mkdir -p ${shellQuote(parent)}`, {
        user: SANDBOX_USER,
        timeoutMs: 15_000,
      });
    }
    await this.assertNoSymlinkEscape(sandbox, target);
    await sandbox.files.write(target, content, { user: SANDBOX_USER });
    this.opts.onFileWritten?.(relPath);
    return { path: relPath, bytes: Buffer.byteLength(content, "utf8") };
  }

  async replaceFileContent(
    filePath: string,
    targetText: string,
    replacement: string,
  ): Promise<{ path: string }> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(filePath);
    await this.assertNoSymlinkEscape(sandbox, target);
    const relPath = toRelRemotePath(target);
    const current = await sandbox.files.read(target, { user: SANDBOX_USER }).catch(() => null);
    if (typeof current !== "string") {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    const next = applyExactReplacement(current, targetText, replacement, relPath);
    await sandbox.files.write(target, next, { user: SANDBOX_USER });
    this.opts.onFileWritten?.(relPath);
    return { path: relPath };
  }

  async multiReplaceFileContent(
    filePath: string,
    edits: FileEditSpec[],
  ): Promise<{ path: string; count: number }> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(filePath);
    await this.assertNoSymlinkEscape(sandbox, target);
    const relPath = toRelRemotePath(target);
    const current = await sandbox.files.read(target, { user: SANDBOX_USER }).catch(() => null);
    if (typeof current !== "string") {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    const next = applyMultiReplacements(current, edits, relPath);
    await sandbox.files.write(target, next, { user: SANDBOX_USER });
    this.opts.onFileWritten?.(relPath);
    return { path: relPath, count: edits.length };
  }

  async listDir(
    dir?: string,
    depth?: number,
  ): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(dir || ".");
    await this.assertNoSymlinkEscape(sandbox, target);
    const isSubdir = Boolean(dir && dir !== "." && dir !== "/");
    const [items, ig] = await Promise.all([
      sandbox.files.list(target, {
        depth: depth ?? (isSubdir ? 1 : 8),
        user: SANDBOX_USER,
      }),
      this.createIgnoreFilter(sandbox),
    ]);
    const entries: DirEntryDto[] = [];
    let truncated = false;

    for (const item of items) {
      const isDir = String(item.type).toLowerCase().includes("dir");
      const rel = toRelRemotePath(item.path || `${target}/${item.name}`);
      if (!rel || rel === "." || hasSkippedSegment(rel)) continue;
      if (isDir && SKIP_DIRS.has(item.name)) continue;
      if (ig.ignores(isDir ? `${rel}/` : rel)) continue;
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

  async search(
    query: string,
    opts?: { path?: string; isRegex?: boolean; glob?: string },
  ): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
    const sandbox = await this.getSandbox();
    const q = query.trim();
    if (!q) return { matches: [], truncated: false };
    const target = opts?.path ? confineWorkspacePath(opts.path) : E2B_WORKSPACE_ROOT;
    await this.assertNoSymlinkEscape(sandbox, target);
    const subTarget = toRelRemotePath(target);
    const ig = await this.createIgnoreFilter(sandbox);
    const excludes = Array.from(SKIP_DIRS)
      .map((d) => `--glob ${shellQuote(`!${d}`)}`)
      .join(" ");
    const extraGlob = opts?.glob ? `--glob ${shellQuote(opts.glob)}` : "";
    const fixedFlag = opts?.isRegex ? "" : "--fixed-strings";
    const cmd = `cd ${shellQuote(E2B_WORKSPACE_ROOT)} && rg --json --ignore-case ${fixedFlag} --no-follow --max-count 10 --max-filesize 512K ${excludes} ${extraGlob} -- ${shellQuote(q)} ${shellQuote(subTarget)} | head -n ${MAX_SEARCH_RESULTS * 2}; exit "\${PIPESTATUS[0]}"`;

    let stdout = "";
    try {
      const res = await sandbox.commands.run(cmd, { user: SANDBOX_USER, timeoutMs: 25_000 });
      stdout = res.stdout;
    } catch (err) {
      const exitResult = extractCommandExitResult(err);
      if (!exitResult || (exitResult.exitCode !== 1 && exitResult.exitCode !== 141)) {
        throw err;
      }
      stdout = exitResult.stdout;
    }
    const parsed = parseRipgrepJson(stdout, MAX_SEARCH_RESULTS);
    return {
      matches: parsed.matches.filter((m) => !ig.ignores(m.path)),
      truncated: parsed.truncated,
    };
  }

  async runCommand(
    command: string,
    opts?: { cwd?: string; waitMs?: number },
  ): Promise<RunCommandResult> {
    const sandbox = await this.getSandbox();
    const cwd = opts?.cwd ? confineWorkspacePath(opts.cwd) : E2B_WORKSPACE_ROOT;
    let entryRef: E2bBgCommand | null = null;
    let preAttachBuf = "";

    const handle = await sandbox.commands.run(command, {
      background: true,
      user: SANDBOX_USER,
      cwd,
      timeoutMs: 0,
      onStdout: (data) => {
        if (entryRef) entryRef.output = appendBoundedOutput(entryRef.output, data);
        else preAttachBuf = appendBoundedOutput(preAttachBuf, data);
      },
      onStderr: (data) => {
        if (entryRef) entryRef.output = appendBoundedOutput(entryRef.output, data);
        else preAttachBuf = appendBoundedOutput(preAttachBuf, data);
      },
    });

    const entry = this.opts.e2b.registerBgCommand(sandbox, handle, preAttachBuf);
    entryRef = entry;
    const waitMs = opts?.waitMs ?? COMMAND_FOREGROUND_TIMEOUT_MS;

    const exited = await Promise.race([
      entry.donePromise.then(() => true),
      new Promise<false>((resolve) => {
        const t = setTimeout(() => resolve(false), waitMs);
        t.unref();
      }),
    ]);

    if (exited) {
      return {
        status: "exited",
        exitCode: entry.exitCode ?? 0,
        output: entry.output,
      };
    }

    return {
      status: "running",
      commandId: entry.id,
      outputSoFar: entry.output,
    };
  }

  async getCommandStatus(commandId: string, waitSecs = 0): Promise<CommandStatusResult> {
    const entry = this.opts.e2b.getBgCommand(commandId);
    this.opts.e2b.touchSandbox(entry.sandbox);
    if (!entry.exited && waitSecs > 0) {
      await Promise.race([
        entry.donePromise,
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, Math.min(waitSecs, 30) * 1000);
          t.unref();
        }),
      ]);
    }
    return {
      commandId,
      status: entry.exited ? "exited" : "running",
      exitCode: entry.exitCode,
      output: entry.output,
    };
  }

  async sendCommandInput(commandId: string, input: string, eof = false): Promise<{ ok: true }> {
    const entry = this.opts.e2b.getBgCommand(commandId);
    this.opts.e2b.touchSandbox(entry.sandbox);
    if (entry.exited) {
      throw OrchError.badRequest(`Command ${commandId} has already exited`);
    }
    if (input.length > 0) {
      await entry.sandbox.commands.sendStdin(entry.handle.pid, input);
    }
    if (eof) {
      await entry.sandbox.commands.sendStdin(entry.handle.pid, "\u0004").catch(() => undefined);
    }
    return { ok: true };
  }

  async killCommand(commandId: string): Promise<{ ok: true }> {
    const entry = this.opts.e2b.getBgCommand(commandId);
    this.opts.e2b.touchSandbox(entry.sandbox);
    if (!entry.exited) {
      await entry.sandbox.commands.kill(entry.handle.pid).catch(() => undefined);
    }
    return { ok: true };
  }

  async listFiles(dir?: string): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
    return this.listDir(dir);
  }

  async readFileContent(filePath: string): Promise<FileContentResponseDto> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(filePath);
    await this.assertNoSymlinkEscape(sandbox, target);
    const { bytes, truncated, totalSize } = await this.readStreamBounded(
      sandbox,
      target,
      MAX_TEXT_FILE_BYTES,
    );
    const mimeType = detectMimeType(target, bytes);
    const relPath = toRelRemotePath(target);
    const sizeBytes = totalSize ?? bytes.byteLength;
    const binary = isBinaryBuffer(bytes) || (!isTextMimeType(mimeType) && sizeBytes > 0);
    return {
      path: relPath,
      mime: mimeType,
      isBinary: binary,
      viewerKind: classifyViewerKind(relPath, mimeType, binary),
      content: binary ? null : new TextDecoder("utf-8", { fatal: false }).decode(bytes),
      truncated: binary ? false : truncated,
      sizeBytes,
    };
  }

  async readFileBytes(filePath: string): Promise<{ bytes: Buffer; mime: string }> {
    const sandbox = await this.getSandbox();
    const target = confineWorkspacePath(filePath);
    await this.assertNoSymlinkEscape(sandbox, target);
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
    return { bytes, mime: detectMimeType(target, bytes) };
  }

  async searchFiles(query: string): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
    const needle = query.trim();
    if (!needle) return { matches: [], truncated: false };
    const lowerNeedle = needle.toLowerCase();
    const matches: FileSearchMatchDto[] = [];

    const { entries } = await this.listDir(".", 8);
    for (const entry of entries) {
      if (entry.isDir) continue;
      if (entry.path.toLowerCase().includes(lowerNeedle)) {
        matches.push({ path: entry.path, line: null, text: null });
        if (matches.length >= MAX_SEARCH_RESULTS) {
          return { matches, truncated: true };
        }
      }
    }

    const contentMatches = await this.search(needle);
    for (const m of contentMatches.matches) {
      matches.push(m);
      if (matches.length >= MAX_SEARCH_RESULTS) {
        return { matches, truncated: true };
      }
    }
    return { matches, truncated: contentMatches.truncated };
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

    const stream = await sandbox.files.read(target, { format: "stream", user: SANDBOX_USER });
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
      if (truncated) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }

    return {
      bytes: Buffer.concat(chunks, collected),
      truncated,
      totalSize: typeof info.size === "number" ? info.size : undefined,
    };
  }
}
