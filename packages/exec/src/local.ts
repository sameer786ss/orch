import {
  COMMAND_FOREGROUND_TIMEOUT_MS,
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
import { rgPath as bundledRgPath } from "@vscode/ripgrep";
import fg from "fast-glob";
import ignore from "ignore";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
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

const execFileAsync = promisify(execFile);

function resolvedRipgrepPath(): string {
  return bundledRgPath.replace(/\bapp\.asar([/\\])/, "app.asar.unpacked$1");
}

function normalizeRel(p: string): string {
  return p.split(path.sep).join("/").replace(/^\.\//, "");
}

export function resolveLocalWorkspacePath(
  rootDir: string,
  relPath = ".",
): { rootReal: string; fullPath: string; relPath: string } {
  const rootReal = path.resolve(rootDir);
  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const fullPath = path.resolve(rootReal, cleaned || ".");
  if (fullPath !== rootReal && !fullPath.startsWith(rootReal + path.sep)) {
    throw OrchError.badRequest(`Path escapes workspace root: ${relPath}`);
  }
  const rel = normalizeRel(path.relative(rootReal, fullPath)) || ".";
  return { rootReal, fullPath, relPath: rel };
}

async function assertNoSymlinkEscape(rootReal: string, fullPath: string): Promise<void> {
  const realRoot = await fs.realpath(rootReal).catch(() => rootReal);
  const checkTarget = existsSync(fullPath) ? fullPath : path.dirname(fullPath);
  const targetReal = await fs.realpath(checkTarget).catch(() => checkTarget);
  if (targetReal !== realRoot && !targetReal.startsWith(realRoot + path.sep)) {
    throw OrchError.badRequest("Symlink target escapes workspace root");
  }
}

async function createIgnoreFilter(rootReal: string) {
  const ig = ignore();
  for (const dir of SKIP_DIRS) {
    ig.add(dir);
    ig.add(`${dir}/`);
  }
  const gitignorePath = path.join(rootReal, ".gitignore");
  try {
    const raw = await fs.readFile(gitignorePath, "utf8");
    ig.add(raw);
  } catch {
  }
  return ig;
}

export function getPowerShellConfig(): { shell: string; argsPrefix: string[] } {
  if (process.platform === "win32") {
    return { shell: "powershell.exe", argsPrefix: ["-NoProfile", "-Command"] };
  }
  return { shell: "pwsh", argsPrefix: ["-NoProfile", "-Command"] };
}

export async function initLocalGitRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init"], { cwd: dir });
}

const BG_COMMAND_RETENTION_MS = 15 * 60_000;
const BG_COMMAND_MAX_ENTRIES = 200;

interface LocalCommandHandle {
  id: string;
  proc: ChildProcess;
  output: string;
  exited: boolean;
  exitedAt: number | null;
  exitCode: number | null;
  donePromise: Promise<number>;
}

export class LocalExecRegistry {
  private readonly commands = new Map<string, LocalCommandHandle>();

  private pruneExited(): void {
    const cutoff = Date.now() - BG_COMMAND_RETENTION_MS;
    for (const [id, entry] of this.commands) {
      if (entry.exited && entry.exitedAt !== null && entry.exitedAt < cutoff) {
        this.commands.delete(id);
      }
    }
    if (this.commands.size > BG_COMMAND_MAX_ENTRIES) {
      for (const [id, entry] of this.commands) {
        if (this.commands.size <= BG_COMMAND_MAX_ENTRIES) break;
        if (entry.exited) this.commands.delete(id);
      }
    }
  }

  register(proc: ChildProcess): LocalCommandHandle {
    this.pruneExited();
    const id = `cmd_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const handle: LocalCommandHandle = {
      id,
      proc,
      output: "",
      exited: false,
      exitedAt: null,
      exitCode: null,
      donePromise: Promise.resolve(0),
    };

    handle.donePromise = new Promise<number>((resolve) => {
      const append = (chunk: Buffer | string) => {
        handle.output = appendBoundedOutput(
          handle.output,
          typeof chunk === "string" ? chunk : chunk.toString("utf8"),
        );
      };
      proc.stdout?.on("data", append);
      proc.stderr?.on("data", append);
      proc.on("error", (err) => {
        append(`\n${err.message}\n`);
        handle.exited = true;
        handle.exitedAt = Date.now();
        handle.exitCode = 1;
        resolve(1);
      });
      proc.on("close", (code) => {
        handle.exited = true;
        handle.exitedAt = Date.now();
        handle.exitCode = code ?? 0;
        resolve(handle.exitCode);
      });
    });

    this.commands.set(id, handle);
    return handle;
  }

  get(commandId: string): LocalCommandHandle {
    this.pruneExited();
    const h = this.commands.get(commandId);
    if (!h) throw OrchError.notFound(`Command not found: ${commandId}`);
    return h;
  }

  killAll(): void {
    for (const h of this.commands.values()) {
      if (!h.exited) {
        try {
          h.proc.kill("SIGKILL");
        } catch {
        }
      }
    }
    this.commands.clear();
  }
}

export class LocalExecDriver implements ExecutionDriver {
  readonly cwd: string;
  readonly workspaceUri: string;

  constructor(
    opts: {
      rootDir: string;
      workspaceUri: string;
      registry: LocalExecRegistry;
      onFileWritten?: (relPath: string) => void;
    },
  ) {
    this.cwd = path.resolve(opts.rootDir);
    this.workspaceUri = opts.workspaceUri;
    this.registry = opts.registry;
    this.onFileWritten = opts.onFileWritten;
    mkdirSync(this.cwd, { recursive: true });
  }

  private readonly registry: LocalExecRegistry;
  private readonly onFileWritten?: (relPath: string) => void;

  async viewFile(
    filePath: string,
    opts?: { startLine?: number; endLine?: number; allowVision?: boolean },
  ): Promise<ViewFileResult> {
    const { rootReal, fullPath, relPath } = resolveLocalWorkspacePath(this.cwd, filePath);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    await assertNoSymlinkEscape(rootReal, fullPath);

    const sample = await this.readBounded(fullPath, Math.min(st.size, 8192));
    const mimeType = detectMimeType(fullPath, sample);
    if (opts?.allowVision && isVisionMime(mimeType) && st.size <= MAX_VISION_IMAGE_BYTES) {
      const allBytes = await fs.readFile(fullPath);
      return {
        kind: "image",
        path: relPath,
        mime: mimeType,
        dataUrl: `data:${mimeType};base64,${allBytes.toString("base64")}`,
        sizeBytes: st.size,
      };
    }

    const bytes = await this.readBounded(fullPath, MAX_TEXT_FILE_BYTES);
    const binary = isBinaryBuffer(bytes) || (!isTextMimeType(mimeType) && st.size > 0);
    if (binary) {
      return {
        kind: "binary",
        path: relPath,
        mime: mimeType,
        viewerKind: classifyViewerKind(relPath, mimeType, true),
        sizeBytes: st.size,
      };
    }

    const sliced = sliceTextLines(bytes.toString("utf8"), opts?.startLine, opts?.endLine);
    return {
      kind: "text",
      path: relPath,
      content: sliced.content,
      startLine: sliced.startLine,
      endLine: sliced.endLine,
      totalLines: sliced.totalLines,
      truncated: sliced.truncated || st.size > MAX_TEXT_FILE_BYTES,
    };
  }

  async writeFile(filePath: string, content: string): Promise<{ path: string; bytes: number }> {
    const { rootReal, fullPath, relPath } = resolveLocalWorkspacePath(this.cwd, filePath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await assertNoSymlinkEscape(rootReal, fullPath);
    const buf = Buffer.from(content, "utf8");
    await fs.writeFile(fullPath, buf);
    this.onFileWritten?.(relPath);
    return { path: relPath, bytes: buf.byteLength };
  }

  async replaceFileContent(
    filePath: string,
    target: string,
    replacement: string,
  ): Promise<{ path: string }> {
    const { rootReal, fullPath, relPath } = resolveLocalWorkspacePath(this.cwd, filePath);
    await assertNoSymlinkEscape(rootReal, fullPath);
    const current = await fs.readFile(fullPath, "utf8").catch(() => null);
    if (current === null) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    const next = applyExactReplacement(current, target, replacement, relPath);
    await fs.writeFile(fullPath, next, "utf8");
    this.onFileWritten?.(relPath);
    return { path: relPath };
  }

  async multiReplaceFileContent(
    filePath: string,
    edits: FileEditSpec[],
  ): Promise<{ path: string; count: number }> {
    const { rootReal, fullPath, relPath } = resolveLocalWorkspacePath(this.cwd, filePath);
    await assertNoSymlinkEscape(rootReal, fullPath);
    const current = await fs.readFile(fullPath, "utf8").catch(() => null);
    if (current === null) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    const next = applyMultiReplacements(current, edits, relPath);
    await fs.writeFile(fullPath, next, "utf8");
    this.onFileWritten?.(relPath);
    return { path: relPath, count: edits.length };
  }

  async listDir(
    dir = ".",
    depth?: number,
  ): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
    const { rootReal, fullPath } = resolveLocalWorkspacePath(this.cwd, dir);
    if (!existsSync(fullPath)) {
      return { entries: [], truncated: false };
    }
    await assertNoSymlinkEscape(rootReal, fullPath);
    const ig = await createIgnoreFilter(rootReal);
    const ignorePatterns = Array.from(SKIP_DIRS).map((d) => `**/${d}/**`);

    const rawEntries = await fg("**/*", {
      cwd: fullPath,
      dot: true,
      deep: depth ?? (dir && dir !== "." ? 2 : 6),
      onlyFiles: false,
      markDirectories: false,
      followSymbolicLinks: false,
      stats: true,
      ignore: ignorePatterns,
    });

    const entries: DirEntryDto[] = [];
    let truncated = false;
    for (const item of rawEntries) {
      const absItem = path.join(fullPath, item.path);
      const relFromRoot = normalizeRel(path.relative(rootReal, absItem));
      const isDir = item.dirent.isDirectory();
      if (!relFromRoot || ig.ignores(isDir ? `${relFromRoot}/` : relFromRoot)) continue;
      entries.push({
        name: item.name,
        path: relFromRoot,
        isDir,
        sizeBytes: isDir ? null : item.stats?.size ?? null,
        modifiedAt: item.stats?.mtime ? item.stats.mtime.toISOString() : null,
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
    const needle = query.trim();
    if (!needle) return { matches: [], truncated: false };
    const { rootReal, relPath: subRel } = resolveLocalWorkspacePath(this.cwd, opts?.path ?? ".");
    if (!existsSync(rootReal)) return { matches: [], truncated: false };
    await assertNoSymlinkEscape(rootReal, rootReal);

    const ig = await createIgnoreFilter(rootReal);
    const rgArgs = [
      "--json",
      "--ignore-case",
      ...(opts?.isRegex ? [] : ["--fixed-strings"]),
      "--no-follow",
      "--max-count",
      "10",
      "--max-filesize",
      "512K",
      ...Array.from(SKIP_DIRS).flatMap((d) => ["--glob", `!${d}`]),
      ...(opts?.glob ? ["--glob", opts.glob] : []),
      "--",
      needle,
      subRel,
    ];

    const rgOut = await execFileAsync(resolvedRipgrepPath(), rgArgs, {
      cwd: rootReal,
      maxBuffer: 8 * 1024 * 1024,
    })
      .then((res) => res.stdout)
      .catch((err: unknown) => {
        const code = (err as { code?: number })?.code;
        const stdout = (err as { stdout?: string })?.stdout ?? "";
        if (code === 1) return "";
        if (stdout) return stdout;
        throw err;
      });

    if (!rgOut) return { matches: [], truncated: false };
    const parsed = parseRipgrepJson(rgOut, MAX_SEARCH_RESULTS);
    return {
      matches: parsed.matches.filter((m) => !ig.ignores(m.path)),
      truncated: parsed.truncated,
    };
  }

  async runCommand(
    command: string,
    opts?: { cwd?: string; waitMs?: number },
  ): Promise<RunCommandResult> {
    const { rootReal, fullPath } = resolveLocalWorkspacePath(this.cwd, opts?.cwd ?? ".");
    await assertNoSymlinkEscape(rootReal, fullPath);

    const isWin = process.platform === "win32";
    const shell = isWin ? getPowerShellConfig().shell : process.env.SHELL || "/bin/bash";
    const args = isWin ? ["-NoProfile", "-Command", command] : ["-lc", command];

    const proc = spawn(shell, args, {
      cwd: fullPath,
      env: { ...process.env, TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const handle = this.registry.register(proc);
    const waitMs = opts?.waitMs ?? COMMAND_FOREGROUND_TIMEOUT_MS;

    const exited = await Promise.race([
      handle.donePromise.then(() => true),
      new Promise<false>((resolve) => {
        const t = setTimeout(() => resolve(false), waitMs);
        t.unref();
      }),
    ]);

    if (exited) {
      return {
        status: "exited",
        exitCode: handle.exitCode ?? 0,
        output: handle.output,
      };
    }

    return {
      status: "running",
      commandId: handle.id,
      outputSoFar: handle.output,
    };
  }

  async getCommandStatus(commandId: string, waitSecs = 0): Promise<CommandStatusResult> {
    const handle = this.registry.get(commandId);
    if (!handle.exited && waitSecs > 0) {
      await Promise.race([
        handle.donePromise,
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, Math.min(waitSecs, 30) * 1000);
          t.unref();
        }),
      ]);
    }
    return {
      commandId,
      status: handle.exited ? "exited" : "running",
      exitCode: handle.exitCode,
      output: handle.output,
    };
  }

  async sendCommandInput(commandId: string, input: string, eof = false): Promise<{ ok: true }> {
    const handle = this.registry.get(commandId);
    if (handle.exited || !handle.proc.stdin) {
      throw OrchError.badRequest(`Command ${commandId} is not accepting input`);
    }
    if (input.length > 0) {
      await new Promise<void>((resolve, reject) => {
        handle.proc.stdin!.write(input, "utf8", (err) => (err ? reject(err) : resolve()));
      });
    }
    if (eof) {
      handle.proc.stdin.end();
    }
    return { ok: true };
  }

  async killCommand(commandId: string): Promise<{ ok: true }> {
    const handle = this.registry.get(commandId);
    if (!handle.exited) {
      handle.proc.kill("SIGTERM");
      const escalate = setTimeout(() => {
        if (!handle.exited) {
          try {
            handle.proc.kill("SIGKILL");
          } catch {
          }
        }
      }, 2000);
      escalate.unref();
    }
    return { ok: true };
  }

  async listFiles(dir?: string): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
    return this.listDir(dir, dir && dir !== "." ? 1 : 8);
  }

  async readFileBytes(filePath: string): Promise<{ bytes: Buffer; mime: string }> {
    const { rootReal, fullPath } = resolveLocalWorkspacePath(this.cwd, filePath);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    if (st.size > MAX_ATTACHMENT_SOURCE_BYTES) {
      throw OrchError.payloadTooLarge(
        `File exceeds max download size of ${MAX_ATTACHMENT_SOURCE_BYTES} bytes`,
      );
    }
    await assertNoSymlinkEscape(rootReal, fullPath);
    const bytes = await fs.readFile(fullPath);
    return { bytes, mime: detectMimeType(fullPath, bytes) };
  }

  async readFileContent(filePath: string): Promise<FileContentResponseDto> {
    const { rootReal, fullPath, relPath: normRel } = resolveLocalWorkspacePath(this.cwd, filePath);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    await assertNoSymlinkEscape(rootReal, fullPath);
    const bytes = await this.readBounded(fullPath, MAX_TEXT_FILE_BYTES);
    const truncated = st.size > MAX_TEXT_FILE_BYTES;
    const mimeType = detectMimeType(fullPath, bytes);
    const binary = isBinaryBuffer(bytes) || (!isTextMimeType(mimeType) && st.size > 0);
    return {
      path: normRel,
      mime: mimeType,
      isBinary: binary,
      viewerKind: classifyViewerKind(normRel, mimeType, binary),
      content: binary ? null : bytes.toString("utf8"),
      truncated,
      sizeBytes: st.size,
    };
  }

  async searchFiles(query: string): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
    const needle = query.trim();
    if (!needle) return { matches: [], truncated: false };
    const { rootReal } = resolveLocalWorkspacePath(this.cwd, ".");
    if (!existsSync(rootReal)) return { matches: [], truncated: false };
    await assertNoSymlinkEscape(rootReal, rootReal);

    const matches: FileSearchMatchDto[] = [];
    const ig = await createIgnoreFilter(rootReal);
    const lowerNeedle = needle.toLowerCase();
    const allFiles = await fg("**/*", {
      cwd: rootReal,
      dot: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      ignore: Array.from(SKIP_DIRS).map((d) => `**/${d}/**`),
    });

    for (const rel of allFiles) {
      const norm = normalizeRel(rel);
      if (ig.ignores(norm)) continue;
      if (norm.toLowerCase().includes(lowerNeedle)) {
        matches.push({ path: norm, line: null, text: null });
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

  private async readBounded(fullPath: string, maxBytes: number): Promise<Buffer> {
    const handle = await fs.open(fullPath, "r");
    try {
      const st = await handle.stat();
      const readLen = Math.min(st.size, maxBytes);
      const buf = Buffer.allocUnsafe(readLen);
      let offset = 0;
      while (offset < readLen) {
        const { bytesRead } = await handle.read(buf, offset, readLen - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return buf.subarray(0, offset);
    } finally {
      await handle.close();
    }
  }
}
