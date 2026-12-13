import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  OrchError,
  detectMimeType,
  isBinaryBuffer,
  isTextMimeType,
  parseRipgrepLines,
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

function resolveSandboxPath(inputPath: string): string {
  const raw = inputPath.trim().replace(/\\/g, "/");
  if (!raw || raw === ".") return WORKSPACE_ROOT;
  if (raw === "~") return SANDBOX_HOME;
  if (raw.startsWith("~/")) {
    return path.posix.resolve(SANDBOX_HOME, raw.slice(2));
  }
  return raw.startsWith("/")
    ? path.posix.normalize(raw)
    : path.posix.resolve(WORKSPACE_ROOT, raw);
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

export class CloudE2bManager {
  private readonly leases = new Map<string, SandboxLease>();
  private readonly inflight = new Map<string, Promise<SandboxLease>>();
  private readonly sandboxUsers = new Map<string, string>();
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

  private getSandboxUser(sandbox: Sandbox): string {
    return this.sandboxUsers.get(sandbox.sandboxId) ?? "user";
  }

  private async ensureWorkspacePermissions(sandbox: Sandbox): Promise<void> {
    const idRes = await sandbox.commands
      .run("id -un && id -u && id -g", { timeoutMs: 10_000 })
      .catch(() => null);
    const [username = "user", uid = "1000", gid = "1000"] = (idRes?.stdout ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const sandboxUser = username;
    this.sandboxUsers.set(sandbox.sandboxId, sandboxUser);

    const checkScript = [
      `test -w ${SANDBOX_HOME}`,
      `test -d ${WORKSPACE_ROOT}`,
      `test -w ${WORKSPACE_ROOT}`,
      `test -d ${CLOUD_UPLOADS_ROOT}`,
      `test -w ${CLOUD_UPLOADS_ROOT}`,
      `test -z "$(find ${WORKSPACE_ROOT} ${SANDBOX_HOME}/.orch ! -uid ${shellQuote(uid)} -print -quit 2>/dev/null)"`,
    ].join(" && ");

    const writable = await sandbox.commands
      .run(checkScript, { user: sandboxUser, timeoutMs: 10_000 })
      .then((r) => r.exitCode === 0)
      .catch(() => false);
    if (writable) return;

    const fixSteps = [
      `mkdir -p ${WORKSPACE_ROOT} ${CLOUD_UPLOADS_ROOT}`,
      ...(uid !== "0"
        ? [
            `chown ${uid}:${gid} ${SANDBOX_HOME}`,
            `chown -R ${uid}:${gid} ${WORKSPACE_ROOT} ${SANDBOX_HOME}/.orch`,
          ]
        : []),
      `chmod u+rwx ${SANDBOX_HOME}`,
      `chmod -R u+rwX ${WORKSPACE_ROOT} ${SANDBOX_HOME}/.orch`,
    ];
    await sandbox.commands.run(fixSteps.join(" && "), {
      user: "root",
      timeoutMs: 20_000,
    });
  }

  private async initializeWorkspaceDir(
    sandbox: Sandbox,
    repoUrl: string | null,
  ): Promise<void> {
    await this.ensureWorkspacePermissions(sandbox);
    const sandboxUser = this.getSandboxUser(sandbox);

    const hasGit = await sandbox.files
      .exists(`${WORKSPACE_ROOT}/.git`, { user: sandboxUser })
      .catch(() => false);
    if (hasGit) {
      await sandbox.commands
        .run(`git config --global --add safe.directory ${WORKSPACE_ROOT}`, {
          user: sandboxUser,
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
          user: sandboxUser,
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
      { user: sandboxUser, timeoutMs: 30_000 },
    );
  }

  createPiTools(sandbox: Sandbox): ToolDefinition[] {
    const sandboxUser = () => this.getSandboxUser(sandbox);

    const readTool = createReadToolDefinition(WORKSPACE_ROOT, {
      operations: {
        readFile: async (absPath) => {
          this.touchSandbox(sandbox);
          const target = resolveSandboxPath(absPath);
          const bytes = await sandbox.files.read(target, {
            format: "bytes",
            user: sandboxUser(),
          });
          return Buffer.from(bytes);
        },
        createReadStream: async function* (absPath, opts) {
          const target = resolveSandboxPath(absPath);
          const stream = await sandbox.files.read(target, {
            format: "stream",
            user: sandboxUser(),
          });
          for await (const chunk of stream) {
            if (opts.signal?.aborted) break;
            yield chunk;
          }
        },
        access: async (absPath) => {
          this.touchSandbox(sandbox);
          const target = resolveSandboxPath(absPath);
          const exists = await sandbox.files.exists(target, {
            user: sandboxUser(),
          });
          if (!exists) throw new Error(`ENOENT: ${target}`);
        },
        detectImageMimeType: async (absPath) => {
          const target = resolveSandboxPath(absPath);
          const stream = await sandbox.files.read(target, {
            format: "stream",
            user: sandboxUser(),
          });
          const reader = stream.getReader();
          try {
            const { value } = await reader.read();
            return value ? detectImageMagic(value) : null;
          } finally {
            await reader.cancel().catch(() => undefined);
            reader.releaseLock();
          }
        },
      },
    });

    const editTool = createEditToolDefinition(WORKSPACE_ROOT, {
      operations: {
        readFile: async (absPath) => {
          this.touchSandbox(sandbox);
          const target = resolveSandboxPath(absPath);
          const bytes = await sandbox.files.read(target, {
            format: "bytes",
            user: sandboxUser(),
          });
          return Buffer.from(bytes);
        },
        writeFile: async (absPath, content) => {
          this.touchSandbox(sandbox);
          const target = resolveSandboxPath(absPath);
          await sandbox.files.write(target, content, {
            user: sandboxUser(),
          });
        },
        access: async (absPath) => {
          const target = resolveSandboxPath(absPath);
          const exists = await sandbox.files.exists(target, {
            user: sandboxUser(),
          });
          if (!exists) throw new Error(`ENOENT: ${target}`);
        },
      },
    });

    const writeTool = createWriteToolDefinition(WORKSPACE_ROOT, {
      operations: {
        writeFile: async (absPath, content) => {
          this.touchSandbox(sandbox);
          const target = resolveSandboxPath(absPath);
          await sandbox.files.write(target, content, {
            user: sandboxUser(),
          });
        },
        mkdir: async (dir) => {
          const target = resolveSandboxPath(dir);
          if (target === WORKSPACE_ROOT) return;
          await sandbox.files.makeDir(target, {
            user: sandboxUser(),
          });
        },
      },
    });

    const bashTool = createBashToolDefinition(WORKSPACE_ROOT, {
      operations: {
        exec: async (command, cwd, opts) => {
          this.touchSandbox(sandbox);
          const safeCwd = resolveSandboxPath(cwd);
          const handle = await sandbox.commands.run(command, {
            user: sandboxUser(),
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
            user: sandboxUser(),
          }),
        glob: async (pattern, cwd, opts) => {
          this.touchSandbox(sandbox);
          const safeCwd = resolveSandboxPath(cwd);
          const limit = Math.min(Math.max(opts.limit || 200, 1), 1000);
          const cmd = `cd ${shellQuote(safeCwd)} && find . -maxdepth 8 -name ${shellQuote(pattern)} -not -path '*/.git/*' -not -path '*/node_modules/*' | head -n ${limit}`;
          let stdout = "";
          try {
            const res = await sandbox.commands.run(cmd, {
              user: sandboxUser(),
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
            user: sandboxUser(),
          }),
        stat: async (absPath) => {
          const info = await sandbox.files.getInfo(resolveSandboxPath(absPath), {
            user: sandboxUser(),
          });
          return { isDirectory: () => String(info.type).toLowerCase().includes("dir") };
        },
        readdir: async (absPath) => {
          this.touchSandbox(sandbox);
          const items = await sandbox.files.list(resolveSandboxPath(absPath), {
            user: sandboxUser(),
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

    const sandboxUser = this.getSandboxUser(sandbox);
    await sandbox.files.makeDir(`${CLOUD_UPLOADS_ROOT}/${safeSession}`, {
      user: sandboxUser,
    });
    await sandbox.files.write(fullPath, new Uint8Array(opts.bytes), {
      user: sandboxUser,
    });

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
      user: this.getSandboxUser(sandbox),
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
        user: this.getSandboxUser(sandbox),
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
      .getInfo(target, { user: this.getSandboxUser(sandbox) })
      .catch(() => null);
    if (!info) {
      throw OrchError.notFound(`File not found: ${target}`);
    }
    if (String(info.type).toLowerCase().includes("dir")) {
      throw OrchError.badRequest(`Path is a directory: ${target}`);
    }

    const stream = await sandbox.files.read(target, {
      format: "stream",
      user: this.getSandboxUser(sandbox),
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
      user: this.getSandboxUser(sandbox),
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
        user: this.getSandboxUser(sandbox),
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
    return parseRipgrepLines(stdout, MAX_SEARCH_RESULTS);
  }

  private async evictIfOverCapacity(userId: string): Promise<void> {
    const userLeases = Array.from(this.leases.values())
      .filter((l) => l.userId === userId)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    while (userLeases.length >= this.config.maxSandboxLeasesPerUser) {
      const oldest = userLeases.shift();
      if (oldest) {
        this.leases.delete(oldest.key);
        this.sandboxUsers.delete(oldest.sandbox.sandboxId);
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
        this.sandboxUsers.delete(oldest.sandbox.sandboxId);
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
        this.sandboxUsers.delete(lease.sandbox.sandboxId);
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
    this.sandboxUsers.clear();
    await Promise.race([
      Promise.allSettled(entries.map((l) => l.sandbox.pause().catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 25_000)),
    ]);
  }
}
