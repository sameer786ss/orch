import {
  CLOUD_DEFAULT_WORKSPACE,
  COMMAND_FOREGROUND_TIMEOUT_MS,
  E2B_IDLE_PAUSE_SECS,
  E2B_SANDBOX_SAFETY_TIMEOUT_SECS,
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
import path from "node:path";
import {
  BgCommandRegistry,
  MAX_VISION_IMAGE_BYTES,
  appendBoundedOutput,
  applyExactReplacement,
  applyMultiReplacements,
  buildGrepArgs,
  detectMimeType,
  isBinaryFile,
  isVisionMime,
  mergeFileAndContentSearch,
  parseGrepOutput,
  resolveCommandStatus,
  sliceTextLines,
  sortDirEntries,
  validateGitRepoUrl,
  waitForEntryCompletion,
  type BgCommandEntry,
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
const TIMEOUT_BUMP_INTERVAL_MS = 30_000;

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

interface E2bCommandMeta {
  sandbox: Sandbox;
  handle: CommandHandle;
}

type E2bBgCommand = BgCommandEntry<E2bCommandMeta>;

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
  private readonly bgRegistry = new BgCommandRegistry<E2bCommandMeta>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private reconciling = false;
  private capacityQueue: Promise<void> = Promise.resolve();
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
        void sandbox
          .setTimeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS * 1000)
          .catch(() => undefined);
      }
      break;
    }
  }

  async ensureSandbox(
    userId: string,
    workspaceUri: string,
    opts?: { repoUrl?: string | null; knownSandboxId?: string | null; initGit?: boolean },
  ): Promise<Sandbox> {
    const key = this.leaseKey(userId, workspaceUri);
    let fallbackSandboxId = opts?.knownSandboxId ?? null;
    const existing = this.leases.get(key);
    if (existing) {
      const running = await existing.sandbox.isRunning().catch(() => false);
      if (running) {
        const now = Date.now();
        existing.lastUsedAt = now;
        if (now - existing.lastTimeoutBumpAt >= TIMEOUT_BUMP_INTERVAL_MS) {
          existing.lastTimeoutBumpAt = now;
          await existing.sandbox
            .setTimeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS * 1000)
            .catch(() => undefined);
        }
        return existing.sandbox;
      }
      fallbackSandboxId ??= existing.sandbox.sandboxId;
      this.leases.delete(key);
    }

    const activePromise = this.inflight.get(key);
    if (activePromise) {
      const lease = await activePromise;
      return lease.sandbox;
    }

    const promise = (async () => {
      try {
        await this.evictIfOverCapacity(userId, key);

        let sandbox: Sandbox | null = null;
        let createdFresh = false;
        if (fallbackSandboxId) {
          sandbox = await Sandbox.connect(fallbackSandboxId, {
            apiKey: this.config.e2bApiKey,
          }).catch(() => null);
          if (sandbox) {
            await sandbox
              .setTimeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS * 1000)
              .catch(() => undefined);
          }
        }
        if (!sandbox) {
          sandbox = await Sandbox.create(this.config.e2bTemplateId, {
            apiKey: this.config.e2bApiKey,
            timeoutMs: E2B_SANDBOX_SAFETY_TIMEOUT_SECS * 1000,
            lifecycle: {
              onTimeout: "pause",
              autoResume: true,
            },
            metadata: { userId, workspaceUri },
          });
          createdFresh = true;
        }

        if (createdFresh || opts?.initGit) {
          await this.initializeWorkspaceDir(
            sandbox,
            opts?.repoUrl ?? null,
            workspaceUri === CLOUD_DEFAULT_WORKSPACE,
            opts?.initGit,
          );
        }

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
    initGit?: boolean,
  ): Promise<void> {
    await sandbox.commands.run(`mkdir -p ${E2B_WORKSPACE_ROOT}`, {
      user: SANDBOX_USER,
      timeoutMs: 15_000,
    });

    const trimmedRepo = repoUrl?.trim() || "";
    if (!trimmedRepo && isDefaultWorkspace && !initGit) {
      return;
    }

    const ensureSafeDirCmd = `(git config --global --get-all safe.directory 2>/dev/null | grep -Fxq ${shellQuote(E2B_WORKSPACE_ROOT)}) || git config --global --add safe.directory ${shellQuote(E2B_WORKSPACE_ROOT)}`;

    const hasGit = await sandbox.files
      .exists(`${E2B_WORKSPACE_ROOT}/.git`, { user: SANDBOX_USER })
      .catch(() => false);
    if (hasGit) {
      await sandbox.commands
        .run(ensureSafeDirCmd, {
          user: SANDBOX_USER,
          timeoutMs: 15_000,
        })
        .catch(() => undefined);
      return;
    }

    if (trimmedRepo) {
      const safeRepoUrl = validateGitRepoUrl(trimmedRepo);
      const script = [
        `if [ ! -d ${E2B_WORKSPACE_ROOT}/.git ]; then`,
        `  TMP_DIR=$(mktemp -d "${E2B_WORKSPACE_ROOT}.clone.XXXXXX")`,
        `  if git clone --depth 1 ${shellQuote(safeRepoUrl)} "$TMP_DIR"; then`,
        `    rm -rf ${E2B_WORKSPACE_ROOT} && mv "$TMP_DIR" ${E2B_WORKSPACE_ROOT}`,
        `    ${ensureSafeDirCmd}`,
        `  else`,
        `    rm -rf "$TMP_DIR"`,
        `    exit 1`,
        `  fi`,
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

    if (initGit ?? !isDefaultWorkspace) {
      await sandbox.commands.run(
        `cd ${E2B_WORKSPACE_ROOT} && git init -q && ${ensureSafeDirCmd}`,
        { user: SANDBOX_USER, timeoutMs: 30_000 },
      );
    }
  }

  registerBgCommand(
    userId: string,
    sandbox: Sandbox,
    handle: CommandHandle,
    initialOutput = "",
  ): E2bBgCommand {
    return this.bgRegistry.register(
      userId,
      { sandbox, handle },
      (entry) =>
        handle
          .wait()
          .then((res) => res.exitCode ?? 0)
          .catch((err: unknown) => {
            const exitRes = extractCommandExitResult(err);
            if (!entry.output && exitRes?.stderr) {
              entry.output = appendBoundedOutput(entry.output, exitRes.stderr);
            }
            return exitRes?.exitCode ?? 1;
          }),
      initialOutput,
    );
  }

  getBgCommand(userId: string, commandId: string): E2bBgCommand {
    return this.bgRegistry.get(commandId, userId);
  }

  private evictIfOverCapacity(userId: string, pendingKey: string): Promise<void> {
    const task = this.capacityQueue.then(async () => {
      const toPause: SandboxLease[] = [];
      const userPrefix = `${userId}::`;
      const inflightUserCount = Array.from(this.inflight.keys()).filter(
        (k) => k !== pendingKey && k.startsWith(userPrefix),
      ).length;
      const inflightTotalCount = Array.from(this.inflight.keys()).filter(
        (k) => k !== pendingKey,
      ).length;

      const userLeases = Array.from(this.leases.values())
        .filter((l) => l.userId === userId)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      while (userLeases.length + inflightUserCount >= this.config.maxSandboxLeasesPerUser) {
        const oldest = userLeases.shift();
        if (!oldest) break;
        this.leases.delete(oldest.key);
        toPause.push(oldest);
      }

      const remainingLeases = Array.from(this.leases.values()).sort(
        (a, b) => a.lastUsedAt - b.lastUsedAt,
      );
      while (remainingLeases.length + inflightTotalCount >= this.config.maxSandboxLeasesTotal) {
        const oldest = remainingLeases.shift();
        if (!oldest) break;
        this.leases.delete(oldest.key);
        toPause.push(oldest);
      }

      if (toPause.length > 0) {
        await Promise.allSettled(toPause.map((l) => l.sandbox.pause().catch(() => undefined)));
      }
    });
    this.capacityQueue = task.catch(() => undefined);
    return task;
  }

  private async reconcileLeases(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const now = Date.now();
      const cutoff = now - E2B_IDLE_PAUSE_SECS * 1000;
      const toPause: SandboxLease[] = [];

      for (const [key, lease] of this.leases) {
        if (this.activeCheck?.(lease.userId, lease.workspaceUri)) {
          lease.lastUsedAt = now;
          if (now - lease.lastTimeoutBumpAt >= TIMEOUT_BUMP_INTERVAL_MS) {
            lease.lastTimeoutBumpAt = now;
            void lease.sandbox
              .setTimeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS * 1000)
              .catch(() => undefined);
          }
          continue;
        }
        if (lease.lastUsedAt < cutoff) {
          this.leases.delete(key);
          toPause.push(lease);
        }
      }

      if (toPause.length > 0) {
        await Promise.allSettled(toPause.map((l) => l.sandbox.pause().catch(() => undefined)));
      }
    } finally {
      this.reconciling = false;
    }
  }

  async killSandbox(
    userId: string,
    workspaceUri: string,
    knownSandboxId?: string | null,
  ): Promise<void> {
    const key = this.leaseKey(userId, workspaceUri);
    const inflight = this.inflight.get(key);
    if (inflight) {
      await inflight.catch(() => undefined);
    }
    const lease = this.leases.get(key);
    if (lease) {
      this.leases.delete(key);
    }
    const sandboxId = lease?.sandbox.sandboxId ?? knownSandboxId ?? null;
    if (sandboxId) {
      this.bgRegistry.deleteMatching((entry) => entry.meta.sandbox.sandboxId === sandboxId);
    }
    if (!lease && !sandboxId) return;

    if (lease) {
      await lease.sandbox.kill();
    } else if (sandboxId) {
      await Sandbox.kill(sandboxId, { apiKey: this.config.e2bApiKey });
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

  private async assertNoSymlinkEscape(
    sandbox: Sandbox,
    target: string,
    mkdirParent?: string,
  ): Promise<void> {
    const script = [
      `ROOT=$(readlink -f ${shellQuote(E2B_WORKSPACE_ROOT)}) || exit 1`,
      `CUR=${shellQuote(target)}`,
      `while [ "$CUR" != "/" ] && [ ! -e "$CUR" ] && [ ! -L "$CUR" ]; do`,
      `  CUR=$(dirname "$CUR")`,
      `done`,
      `CHECK=$(readlink -m "$CUR") || exit 1`,
      `case "$CHECK" in`,
      `  "$ROOT"|"$ROOT"/*) ;;`,
      `  *) echo "ESCAPE"; exit 0 ;;`,
      `esac`,
      ...(mkdirParent ? [`mkdir -p ${shellQuote(mkdirParent)} || exit 1`] : []),
      `printf '%s\\n%s\\n' "$ROOT" "$CHECK"`,
    ].join("\n");
    const res = await sandbox.commands.run(script, { user: SANDBOX_USER, timeoutMs: 15_000 });
    const out = res.stdout.trim();
    if (out === "ESCAPE") {
      throw OrchError.badRequest("Symlink target escapes workspace root");
    }
    const [rootReal, targetReal] = out.split("\n");
    if (!rootReal || !targetReal) {
      throw OrchError.badRequest("Unable to verify workspace path confinement");
    }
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
    const binary = isBinaryFile(relPath, mimeType, bounded, sizeBytes);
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
    await this.assertNoSymlinkEscape(
      sandbox,
      target,
      parent && parent !== E2B_WORKSPACE_ROOT ? parent : undefined,
    );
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
    const maxDepth = depth ?? (isSubdir ? 2 : 6);
    const pruneArgs = Array.from(SKIP_DIRS)
      .map((d) => `-name ${shellQuote(d)}`)
      .join(" -o ");

    // Prune SKIP_DIRS on the sandbox side and emit NUL-delimited records to preserve special filenames
    const findCmd = `if [ -d ${shellQuote(target)} ]; then find ${shellQuote(target)} -mindepth 1 -maxdepth ${maxDepth} \\( ${pruneArgs} \\) -prune -o -printf '%y\\t%s\\t%T@\\t%p\\0'; fi`;

    const [findRes, ig] = await Promise.all([
      sandbox.commands.run(findCmd, { user: SANDBOX_USER, timeoutMs: 25_000 }),
      this.createIgnoreFilter(sandbox),
    ]);

    const entries: DirEntryDto[] = [];
    let truncated = false;

    for (const line of findRes.stdout.split("\0")) {
      if (!line) continue;
      const tab1 = line.indexOf("\t");
      const tab2 = line.indexOf("\t", tab1 + 1);
      const tab3 = line.indexOf("\t", tab2 + 1);
      if (tab1 < 0 || tab2 < 0 || tab3 < 0) continue;

      const ftype = line.slice(0, tab1);
      const sizeStr = line.slice(tab1 + 1, tab2);
      const mtimeStr = line.slice(tab2 + 1, tab3);
      const absPath = line.slice(tab3 + 1);

      const rel = toRelRemotePath(absPath);
      if (!rel || rel === "." || hasSkippedSegment(rel)) continue;
      const isDir = ftype === "d";
      const name = path.posix.basename(rel);
      if (isDir && SKIP_DIRS.has(name)) continue;
      if (ig.ignores(isDir ? `${rel}/` : rel)) continue;

      const mtimeSec = Number.parseFloat(mtimeStr);
      entries.push({
        name,
        path: rel,
        isDir,
        sizeBytes: isDir ? null : Number.parseInt(sizeStr, 10) || 0,
        modifiedAt: Number.isFinite(mtimeSec) ? new Date(mtimeSec * 1000).toISOString() : null,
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
    const grepArgs = buildGrepArgs(q, subTarget, opts).map(shellQuote).join(" ");
    const grepCmd = `cd ${shellQuote(E2B_WORKSPACE_ROOT)} && grep ${grepArgs}`;
    const cmd = `bash -o pipefail -c ${shellQuote(grepCmd)}`;

    let stdout = "";
    try {
      const res = await sandbox.commands.run(cmd, { user: SANDBOX_USER, timeoutMs: 25_000 });
      stdout = res.stdout;
    } catch (err) {
      const exitResult = extractCommandExitResult(err);
      if (exitResult?.exitCode === 2) {
        throw OrchError.badRequest(exitResult.stderr.trim() || "Invalid search pattern");
      }
      if (!exitResult || (exitResult.exitCode !== 1 && !exitResult.stdout)) {
        throw err;
      }
      stdout = exitResult.stdout;
    }
    return parseGrepOutput(stdout, MAX_SEARCH_RESULTS, (p) => ig.ignores(p));
  }

  async runCommand(
    command: string,
    opts?: { cwd?: string; waitMs?: number },
  ): Promise<RunCommandResult> {
    const sandbox = await this.getSandbox();
    const cwd = opts?.cwd ? confineWorkspacePath(opts.cwd) : E2B_WORKSPACE_ROOT;
    if (opts?.cwd) {
      await this.assertNoSymlinkEscape(sandbox, cwd);
    }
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

    const entry = this.opts.e2b.registerBgCommand(this.opts.userId, sandbox, handle, preAttachBuf);
    entryRef = entry;
    const waitMs = opts?.waitMs ?? COMMAND_FOREGROUND_TIMEOUT_MS;
    const exited = await waitForEntryCompletion(entry, waitMs);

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
    const entry = this.opts.e2b.getBgCommand(this.opts.userId, commandId);
    this.opts.e2b.touchSandbox(entry.meta.sandbox);
    return resolveCommandStatus(entry, waitSecs);
  }

  async sendCommandInput(commandId: string, input: string, eof = false): Promise<{ ok: true }> {
    const entry = this.opts.e2b.getBgCommand(this.opts.userId, commandId);
    this.opts.e2b.touchSandbox(entry.meta.sandbox);
    if (entry.exited) {
      throw OrchError.badRequest(`Command ${commandId} has already exited`);
    }
    if (input.length > 0) {
      await entry.meta.sandbox.commands.sendStdin(entry.meta.handle.pid, input);
    }
    if (eof) {
      await entry.meta.sandbox.commands
        .sendStdin(entry.meta.handle.pid, "\u0004")
        .catch(() => undefined);
    }
    return { ok: true };
  }

  async killCommand(commandId: string): Promise<{ ok: true }> {
    const entry = this.opts.e2b.getBgCommand(this.opts.userId, commandId);
    this.opts.e2b.touchSandbox(entry.meta.sandbox);
    if (!entry.exited) {
      await entry.meta.sandbox.commands.kill(entry.meta.handle.pid).catch(() => undefined);
    }
    return { ok: true };
  }

  async listFiles(dir?: string): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
    return this.listDir(dir, dir && dir !== "." ? 1 : 8);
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
    const binary = isBinaryFile(relPath, mimeType, bytes, sizeBytes);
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
    const { entries } = await this.listDir(".", 8);
    const filePaths = entries.filter((e) => !e.isDir).map((e) => e.path);
    return mergeFileAndContentSearch(needle, filePaths, (q) => this.search(q));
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
