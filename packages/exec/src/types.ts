import type {
  DirEntryDto,
  FileContentResponseDto,
  FileSearchMatchDto,
  ViewerKind,
} from "@orch/protocol";

export type ViewFileResult =
  | {
      kind: "text";
      path: string;
      content: string;
      startLine: number;
      endLine: number;
      totalLines: number;
      truncated: boolean;
    }
  | {
      kind: "image";
      path: string;
      mime: string;
      dataUrl: string;
      sizeBytes: number;
    }
  | {
      kind: "binary";
      path: string;
      mime: string;
      viewerKind: ViewerKind;
      sizeBytes: number;
    };

export interface FileEditSpec {
  target: string;
  replacement: string;
}

export type RunCommandResult =
  | {
      status: "exited";
      exitCode: number;
      output: string;
    }
  | {
      status: "running";
      commandId: string;
      outputSoFar: string;
    };

export interface CommandStatusResult {
  commandId: string;
  status: "running" | "exited";
  exitCode: number | null;
  output: string;
}

export interface ExecutionDriver {
  readonly cwd: string;
  readonly workspaceUri: string;

  // Agent tools
  viewFile(
    filePath: string,
    opts?: { startLine?: number; endLine?: number; allowVision?: boolean },
  ): Promise<ViewFileResult>;
  writeFile(filePath: string, content: string): Promise<{ path: string; bytes: number }>;
  replaceFileContent(
    filePath: string,
    target: string,
    replacement: string,
  ): Promise<{ path: string }>;
  multiReplaceFileContent(
    filePath: string,
    edits: FileEditSpec[],
  ): Promise<{ path: string; count: number }>;
  listDir(
    dir?: string,
    depth?: number,
  ): Promise<{ entries: DirEntryDto[]; truncated: boolean }>;
  search(
    query: string,
    opts?: { path?: string; isRegex?: boolean; glob?: string },
  ): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }>;
  runCommand(
    command: string,
    opts?: { cwd?: string; waitMs?: number },
  ): Promise<RunCommandResult>;
  getCommandStatus(commandId: string, waitSecs?: number): Promise<CommandStatusResult>;
  sendCommandInput(commandId: string, input: string, eof?: boolean): Promise<{ ok: true }>;
  killCommand(commandId: string): Promise<{ ok: true }>;

  // UI file-browser APIs
  readFileContent(filePath: string): Promise<FileContentResponseDto>;
  readFileBytes(filePath: string): Promise<{ bytes: Buffer; mime: string }>;
  listFiles(dir?: string): Promise<{ entries: DirEntryDto[]; truncated: boolean }>;
  searchFiles(query: string): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }>;
}
