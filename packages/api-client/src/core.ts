import initWasm, {
  WasmTimelineEngine,
  WasmWorkspaceFileIndex,
  approvalOptionsForCommand as wasmApprovalOptions,
  basenameOfPath as wasmBasenameOfPath,
  classifyAttachmentModality as wasmClassifyAttachmentModality,
  classifyViewerKind as wasmClassifyViewerKind,
  fileExt as wasmFileExt,
  formatBudgetResetDate as wasmFormatBudgetResetDate,
  formatDurationSeconds as wasmFormatDurationSeconds,
  formatRelativeIso as wasmFormatRelativeIso,
  formatRelativeTimeMs as wasmFormatRelativeTimeMs,
  formatTokens as wasmFormatTokens,
  formatUsd as wasmFormatUsd,
  getClientConstants as wasmGetClientConstants,
  mergeFilesAndContent as wasmMergeFilesAndContent,
  normalizeWorkspacePath as wasmNormalizeWorkspacePath,
  projectTimelineRows as wasmProjectTimelineRows,
  resolveFileMime as wasmResolveFileMime,
  searchFileNames as wasmSearchFileNames,
  toRelativeWorkspacePath as wasmToRelativeWorkspacePath,
  validateAttachments as wasmValidateAttachments,
} from "../wasm/orch_client.js";
import type {
  ApprovalDecision,
  AttachmentInputDto,
  ClientLimitsDto,
  DirEntryDto,
  FileSearchMatchDto,
  FileSearchResponseDto,
  ModelModalitiesDto,
  ModelOptionDto,
  ThinkingLevel,
  TimelineBlockDto,
  ViewerKind,
  WorkedItemDto,
} from "./index.ts";

export type AttachmentModality = "text" | "image" | "file";

export interface ClientConstants {
  orchVersion: string;
  compactionThresholdPct: number;
  attachmentLimits: ClientLimitsDto;
  terminalMinCols: number;
  terminalMaxCols: number;
  terminalMinRows: number;
  terminalMaxRows: number;
  cloudWorkspaceRoot: string;
  cloudDefaultWorkspace: string;
  localDefaultWorkspace: string;
  cloudWorkspacePrefix: string;
  defaultWorkspaceLabel: string;
  defaultThreadTitle: string;
  defaultCloudApiUrl: string;
  defaultWebAppUrl: string;
  defaultAppUrl: string;
  defaultModelId: string;
  defaultThinkingLevel: ThinkingLevel;
  imageViewerExtensions: string[];
  videoExtensions: string[];
  audioExtensions: string[];
  markdownExtensions: string[];
  textExtensions: string[];
  pdfExtensions: string[];
  binaryExtensions: string[];
  modelCatalog: ModelOptionDto[];
}

export interface ApprovalOption {
  decision: ApprovalDecision;
  label: string;
  icon: "check" | "terminal" | "folder" | "x";
}

export interface AttachmentCandidate {
  id: string;
  name: string;
  sizeBytes: number;
  mime: string;
  path: string;
}

export interface AttachmentValidationResult {
  acceptedIds: string[];
  rejectedIds: string[];
  errorMessage: string | null;
}

export type TimelineRow =
  | {
      type: "user";
      key: string;
      blockId: string;
      runId: string;
      text: string;
      attachments: AttachmentInputDto[];
      createdAt: number;
    }
  | {
      type: "assistant";
      key: string;
      blockId: string;
      runId: string;
      text: string;
      streaming: boolean;
      isLastInTurn: boolean;
    }
  | {
      type: "work";
      key: string;
      runId: string;
      items: WorkedItemDto[];
      startedAt: number;
      finishedAt: number | null;
      durationMs: number | null;
      live: boolean;
      hasFailure: boolean;
    }
  | {
      type: "compaction";
      key: string;
      block: TimelineBlockDto;
    }
  | {
      type: "changed_files";
      key: string;
      runId: string;
      files: string[];
    };

let initPromise: Promise<void> | null = null;
let cachedConstants: ClientConstants | null = null;

export async function initOrchWasm(): Promise<void> {
  if (cachedConstants) return;
  if (!initPromise) {
    initPromise = initWasm().then(() => {
      cachedConstants = wasmGetClientConstants() as ClientConstants;
    });
  }
  await initPromise;
}

export function getClientConstants(): ClientConstants {
  if (!cachedConstants) {
    cachedConstants = wasmGetClientConstants() as ClientConstants;
  }
  return cachedConstants;
}

export function basenameOfPath(path: string): string {
  return wasmBasenameOfPath(path);
}

export function fileExt(path: string): string {
  return wasmFileExt(path);
}

export function classifyViewerKind(
  filePath: string,
  mime?: string | null,
  isBinary = false,
): ViewerKind {
  return wasmClassifyViewerKind(filePath, mime ?? null, isBinary) as ViewerKind;
}

export function resolveFileMime(filePath: string, overrideMime?: string | null): string {
  return wasmResolveFileMime(filePath, overrideMime ?? null);
}

export function normalizeWorkspacePath(
  workspaceRoot: string | null | undefined,
  raw: string,
): string {
  return wasmNormalizeWorkspacePath(workspaceRoot ?? null, raw);
}

export function toRelativeWorkspacePath(
  filePath: string,
  workspaceRoot?: string | null,
): string {
  return wasmToRelativeWorkspacePath(filePath, workspaceRoot ?? null);
}

export function formatRelativeTime(ts?: number | string): string {
  if (ts === undefined || ts === null || ts === "") return "";
  const now = Date.now();
  if (typeof ts === "string") {
    return wasmFormatRelativeIso(ts, now);
  }
  return wasmFormatRelativeTimeMs(ts, now);
}

export function formatTokens(tokens: number): string {
  return wasmFormatTokens(tokens);
}

export function formatDurationSeconds(ms?: number | null, live = false): string | null {
  return wasmFormatDurationSeconds(ms ?? null, live) ?? null;
}

export function formatUsd(amount: number): string {
  return wasmFormatUsd(amount);
}

export function formatBudgetResetDate(monthStart: string): string {
  return wasmFormatBudgetResetDate(monthStart);
}

export function approvalOptionsForCommand(workspaceName: string): ApprovalOption[] {
  return wasmApprovalOptions(workspaceName) as ApprovalOption[];
}

export function classifyAttachmentModality(
  name: string,
  mime?: string | null,
): AttachmentModality | null {
  return (wasmClassifyAttachmentModality(name, mime ?? null) as AttachmentModality | null) ?? null;
}

export function validateAttachments(
  existingPaths: string[],
  existingTotalBytes: number,
  candidates: AttachmentCandidate[],
  limits: ClientLimitsDto,
  modalities: ModelModalitiesDto,
): AttachmentValidationResult {
  return wasmValidateAttachments(
    existingPaths,
    existingTotalBytes,
    candidates,
    limits,
    modalities,
  ) as AttachmentValidationResult;
}

export function searchFileNames(paths: string[], query: string, limit: number): string[] {
  return wasmSearchFileNames(paths, query, limit) as string[];
}

export function mergeFilesAndContent(
  needle: string,
  filePaths: string[],
  contentMatches: FileSearchMatchDto[],
  contentTruncated: boolean,
): FileSearchResponseDto {
  return wasmMergeFilesAndContent(
    needle,
    filePaths,
    contentMatches,
    contentTruncated,
  ) as FileSearchResponseDto;
}

export function projectTimelineRows(
  blocks: TimelineBlockDto[],
  activeRunId?: string | null,
): TimelineRow[] {
  return wasmProjectTimelineRows(blocks, activeRunId ?? null) as TimelineRow[];
}

export class OrchFileIndex {
  private readonly inner = new WasmWorkspaceFileIndex();

  replaceEntries(entries: DirEntryDto[]): void {
    this.inner.replaceEntries(entries);
  }

  applyChangedPaths(paths: string[]): void {
    this.inner.applyChangedPaths(paths);
  }

  allFilePaths(): string[] {
    return this.inner.allFilePaths() as string[];
  }

  allEntries(): DirEntryDto[] {
    return this.inner.allEntries() as DirEntryDto[];
  }

  searchNames(query: string, limit: number): string[] {
    return this.inner.searchNames(query, limit) as string[];
  }

  mergeSearch(
    needle: string,
    contentMatches: FileSearchMatchDto[],
    contentTruncated: boolean,
  ): FileSearchResponseDto {
    return this.inner.mergeSearch(needle, contentMatches, contentTruncated) as FileSearchResponseDto;
  }

  dispose(): void {
    this.inner.free();
  }
}

export { WasmTimelineEngine };
