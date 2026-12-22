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
import ignore from "ignore";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import {
  BgCommandRegistry,
  MAX_VISION_IMAGE_BYTES,
  appendBoundedOutput,
  applyExactReplacement,
  applyMultiReplacements,
  detectMimeType,
  isBinaryFile,
  isVisionMime,
  mergeFileAndContentSearch,
  parseRipgrepJson,
  resolveCommandStatus,
  sliceTextLines,
  sortDirEntries,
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

const execFileAsync = promisify(execFile);
const LOCAL_OWNER_KEY = "local";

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

function isWithinRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep);
}

async function assertNoSymlinkEscape(rootDir: string, fullPath: string): Promise<void> {
  const realRoot = await fs.realpath(rootDir);
  const rel = path.relative(path.resolve(rootDir), fullPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw OrchError.badRequest("Path escapes workspace root");
  }
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cursor = path.resolve(rootDir);

  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let st;
    try {
      st = await fs.lstat(cursor);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        break;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      let resolved: string;
      try {
        resolved = await fs.realpath(cursor);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          const linkTarget = await fs.readlink(cursor);
          resolved = path.resolve(path.dirname(cursor), linkTarget);
        } else {
          throw OrchError.badRequest("Unable to verify symlink target inside workspace");
        }
      }
      if (!isWithinRoot(realRoot, resolved)) {
        throw OrchError.badRequest("Symlink target escapes workspace root");
      }
    }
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

interface LocalCommandMeta {
  proc: ChildProcess;
}

type LocalCommandHandle = BgCommandEntry<LocalCommandMeta>;

export class LocalExecRegistry {
  private readonly registry = new BgCommandRegistry<LocalCommandMeta>();

  register(proc: ChildProcess): LocalCommandHandle {
    return this.registry.register(LOCAL_OWNER_KEY, { proc }, (entry) => {
      return new Promise<number>((resolve) => {
        const stdoutDecoder = new StringDecoder("utf8");
        const stderrDecoder = new StringDecoder("utf8");
        const append = (text: string) => {
          if (text) entry.output = appendBoundedOutput(entry.output, text);
        };
        proc.stdout?.on("data", (chunk: Buffer | string) => {
          append(typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk));
        });
        proc.stderr?.on("data", (chunk: Buffer | string) => {
          append(typeof chunk === "string" ? chunk : stderrDecoder.write(chunk));
        });
        proc.on("error", (err) => {
          append(stdoutDecoder.end() + stderrDecoder.end() + `\n${err.message}\n`);
          resolve(1);
        });
        proc.on("close", (code) => {
          append(stdoutDecoder.end() + stderrDecoder.end());
          resolve(code ?? 0);
        });
      });
    });
  }

  get(commandId: string): LocalCommandHandle {
    return this.registry.get(commandId, LOCAL_OWNER_KEY);
  }

  killAll(): void {
    for (const h of this.registry.values()) {
      if (!h.exited) {
        try {
          h.meta.proc.kill("SIGKILL");
        } catch {
        }
      }
    }
    this.registry.clear();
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
    await assertNoSymlinkEscape(rootReal, fullPath);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }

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
    const binary = isBinaryFile(relPath, mimeType, bytes, st.size);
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
    await assertNoSymlinkEscape(rootReal, fullPath);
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
    const maxDepth = depth ?? (dir && dir !== "." ? 2 : 6);
    const entries: DirEntryDto[] = [];
    let truncated = false;

    const walk = async (currentDir: string, currentDepth: number): Promise<void> => {
      if (truncated || currentDepth > maxDepth) return;
      const dirents = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
      for (const dirent of dirents) {
        if (truncated) return;
        if (dirent.isSymbolicLink()) continue;
        const isDir = dirent.isDirectory();
        if (isDir && SKIP_DIRS.has(dirent.name)) continue;
        const absItem = path.join(currentDir, dirent.name);
        const relFromRoot = normalizeRel(path.relative(rootReal, absItem));
        if (!relFromRoot || ig.ignores(isDir ? `${relFromRoot}/` : relFromRoot)) continue;

        const st = await fs.lstat(absItem).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        entries.push({
          name: dirent.name,
          path: relFromRoot,
          isDir,
          sizeBytes: isDir ? null : st.size,
          modifiedAt: st.mtime.toISOString(),
        });
        if (entries.length >= MAX_DIR_ENTRIES) {
          truncated = true;
          return;
        }
        if (isDir && currentDepth < maxDepth) {
          await walk(absItem, currentDepth + 1);
        }
      }
    };

    await walk(fullPath, 1);
    return { entries: sortDirEntries(entries), truncated };
  }

  async search(
    query: string,
    opts?: { path?: string; isRegex?: boolean; glob?: string },
  ): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
    const needle = query.trim();
    if (!needle) return { matches: [], truncated: false };
    const { rootReal, fullPath, relPath: subRel } = resolveLocalWorkspacePath(
      this.cwd,
      opts?.path ?? ".",
    );
    if (!existsSync(rootReal)) return { matches: [], truncated: false };
    await assertNoSymlinkEscape(rootReal, fullPath);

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
    const exited = await waitForEntryCompletion(handle, waitMs);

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
    return resolveCommandStatus(handle, waitSecs);
  }

  async sendCommandInput(commandId: string, input: string, eof = false): Promise<{ ok: true }> {
    const handle = this.registry.get(commandId);
    if (handle.exited || !handle.meta.proc.stdin) {
      throw OrchError.badRequest(`Command ${commandId} is not accepting input`);
    }
    const stdin = handle.meta.proc.stdin;
    if (input.length > 0) {
      await new Promise<void>((resolve, reject) => {
        stdin.write(input, "utf8", (err) => (err ? reject(err) : resolve()));
      });
    }
    if (eof) {
      stdin.end();
    }
    return { ok: true };
  }

  async killCommand(commandId: string): Promise<{ ok: true }> {
    const handle = this.registry.get(commandId);
    if (!handle.exited) {
      handle.meta.proc.kill("SIGTERM");
      const escalate = setTimeout(() => {
        if (!handle.exited) {
          try {
            handle.meta.proc.kill("SIGKILL");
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
    await assertNoSymlinkEscape(rootReal, fullPath);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    if (st.size > MAX_ATTACHMENT_SOURCE_BYTES) {
      throw OrchError.payloadTooLarge(
        `File exceeds max download size of ${MAX_ATTACHMENT_SOURCE_BYTES} bytes`,
      );
    }
    const bytes = await fs.readFile(fullPath);
    return { bytes, mime: detectMimeType(fullPath, bytes) };
  }

  async readFileContent(filePath: string): Promise<FileContentResponseDto> {
    const { rootReal, fullPath, relPath: normRel } = resolveLocalWorkspacePath(this.cwd, filePath);
    await assertNoSymlinkEscape(rootReal, fullPath);
    const st = await fs.stat(fullPath).catch(() => null);
    if (!st || !st.isFile()) {
      throw OrchError.notFound(`File not found: ${filePath}`);
    }
    const bytes = await this.readBounded(fullPath, MAX_TEXT_FILE_BYTES);
    const truncated = st.size > MAX_TEXT_FILE_BYTES;
    const mimeType = detectMimeType(fullPath, bytes);
    const binary = isBinaryFile(normRel, mimeType, bytes, st.size);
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

    const ig = await createIgnoreFilter(rootReal);
    const allFiles = await fg("**/*", {
      cwd: rootReal,
      dot: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      ignore: Array.from(SKIP_DIRS).map((d) => `**/${d}/**`),
    });
    const filteredPaths = allFiles
      .map(normalizeRel)
      .filter((norm) => !ig.ignores(norm));

    return mergeFileAndContentSearch(needle, filteredPaths, (q) => this.search(q));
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
