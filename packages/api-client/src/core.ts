import constantsData from "./constants.json";
import type {
  ApprovalDecision,
  ClientLimitsDto,
  ModelModalitiesDto,
  ModelOptionDto,
  ThinkingLevel,
  ViewerKind,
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
  codeMimeTypes: Record<string, string>;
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

const CLIENT_CONSTANTS = constantsData as ClientConstants;
const IMAGE_VIEWER_EXT_SET = new Set(CLIENT_CONSTANTS.imageViewerExtensions);
const VIDEO_EXT_SET = new Set(CLIENT_CONSTANTS.videoExtensions);
const AUDIO_EXT_SET = new Set(CLIENT_CONSTANTS.audioExtensions);
const MARKDOWN_EXT_SET = new Set(CLIENT_CONSTANTS.markdownExtensions);
const PDF_EXT_SET = new Set(CLIENT_CONSTANTS.pdfExtensions);
const BINARY_EXT_SET = new Set(CLIENT_CONSTANTS.binaryExtensions);

const VISION_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const TEXT_APPLICATION_MIMES = new Set([
  "application/json",
  "application/yaml",
  "application/toml",
  "application/xml",
  "application/sql",
  "application/graphql",
  "application/x-ndjson",
  "image/svg+xml",
]);

const STATIC_EXT_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  avif: "image/avif",
  pdf: "application/pdf",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  m4a: "audio/mp4",
  opus: "audio/opus",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  wasm: "application/wasm",
};

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function getClientConstants(): ClientConstants {
  return CLIENT_CONSTANTS;
}

export function basenameOfPath(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function fileExt(path: string): string {
  const name = basenameOfPath(path);
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1).toLowerCase();
  }
  return "";
}

export function resolveFileMime(filePath: string, overrideMime?: string | null): string {
  const ext = fileExt(filePath);
  const codeMime = ext ? CLIENT_CONSTANTS.codeMimeTypes[ext] : undefined;
  if (codeMime) return codeMime;

  const ov = overrideMime?.split(";")[0]?.trim();
  if (ov) {
    const normalized = ov.toLowerCase();
    if (normalized !== "application/octet-stream" && normalized !== "binary/octet-stream") {
      return normalized === "image/jpg" ? "image/jpeg" : normalized;
    }
  }

  if (ext && STATIC_EXT_MIMES[ext]) {
    return STATIC_EXT_MIMES[ext];
  }
  if (MARKDOWN_EXT_SET.has(ext)) return "text/markdown";
  if (ext && CLIENT_CONSTANTS.codeMimeTypes[ext]) return "text/plain";
  return "application/octet-stream";
}

export function classifyViewerKind(
  filePath: string,
  mime?: string | null,
  isBinary = false,
): ViewerKind {
  const ext = fileExt(filePath);
  const lowerMime = (mime ?? "").toLowerCase();

  if (isBinary) {
    if (PDF_EXT_SET.has(ext) || lowerMime === "application/pdf") return "pdf";
    if (IMAGE_VIEWER_EXT_SET.has(ext) || lowerMime.startsWith("image/")) return "image";
    if (VIDEO_EXT_SET.has(ext) || lowerMime.startsWith("video/")) return "video";
    if (AUDIO_EXT_SET.has(ext) || lowerMime.startsWith("audio/")) return "audio";
    return "binary";
  }

  if (MARKDOWN_EXT_SET.has(ext) || lowerMime.startsWith("text/markdown")) return "markdown";
  if (ext && Boolean(CLIENT_CONSTANTS.codeMimeTypes[ext])) return "text";
  if (PDF_EXT_SET.has(ext) || lowerMime === "application/pdf") return "pdf";
  if (IMAGE_VIEWER_EXT_SET.has(ext) || lowerMime.startsWith("image/")) return "image";
  if (VIDEO_EXT_SET.has(ext) || lowerMime.startsWith("video/")) return "video";
  if (AUDIO_EXT_SET.has(ext) || lowerMime.startsWith("audio/")) return "audio";
  if (BINARY_EXT_SET.has(ext)) return "binary";
  return "text";
}

function cleanNormalizedPath(raw: string): string {
  const slash = raw.trim().replace(/\\/g, "/");
  return slash.length > 1 ? slash.replace(/\/+$/, "") : slash;
}

export function toRelativeWorkspacePath(
  filePath: string,
  workspaceRoot?: string | null,
): string {
  const trimmed = filePath.trim();
  const withoutScheme = trimmed.startsWith("file://") ? trimmed.slice("file://".length) : trimmed;
  const clean = cleanNormalizedPath(withoutScheme);
  const root = workspaceRoot?.trim();
  if (!root) return clean;

  const base = root.startsWith(CLIENT_CONSTANTS.cloudWorkspacePrefix)
    ? CLIENT_CONSTANTS.cloudWorkspaceRoot
    : cleanNormalizedPath(root);
  if (!base) return clean;
  if (clean === base) return "";

  const prefix = base.endsWith("/") ? base : `${base}/`;
  return clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
}

function formatRelativeTimeMs(epochMs: number, nowMs: number): string {
  if (!Number.isFinite(epochMs) || !Number.isFinite(nowMs) || epochMs <= 0) return "";
  const ms = epochMs < 1_000_000_000_000 ? epochMs * 1000 : epochMs;
  const diffSec = Math.floor(Math.max(0, nowMs - ms) / 1000);
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

export function formatRelativeTime(ts?: number | string): string {
  if (ts === undefined || ts === null || ts === "") return "";
  const now = Date.now();
  if (typeof ts === "string") {
    const parsed = Date.parse(ts.trim());
    return Number.isFinite(parsed) ? formatRelativeTimeMs(parsed, now) : "";
  }
  return formatRelativeTimeMs(ts, now);
}

function trimTrailingZero(value: string): string {
  return value.endsWith(".0") ? value.slice(0, -2) : value;
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  const rounded = Math.round(tokens);
  if (rounded < 1_000) return String(rounded);
  if (rounded < 1_000_000) {
    const thousands = rounded / 1_000;
    return thousands < 100
      ? `${trimTrailingZero(thousands.toFixed(1))}k`
      : `${Math.round(thousands)}k`;
  }
  const millions = rounded / 1_000_000;
  return `${trimTrailingZero(millions.toFixed(1))}M`;
}

export function formatDurationSeconds(ms?: number | null, live = false): string | null {
  if (ms === undefined || ms === null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return live ? null : "<1s";
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  if (mins > 0) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${secs}s`;
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "$0.00";
  return amount < 0 ? `-$${(-amount).toFixed(2)}` : `$${amount.toFixed(2)}`;
}

export function formatBudgetResetDate(monthStart: string): string {
  const parts = monthStart.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return monthStart;
  }
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${SHORT_MONTHS[nextMonth - 1]} 1`;
}

export function approvalOptionsForCommand(workspaceName: string): ApprovalOption[] {
  const clean = workspaceName.trim();
  const wsLabel = clean ? `Always allow in ${clean}` : "Always allow in this workspace";
  return [
    { decision: "allow_once", label: "Allow once", icon: "check" },
    { decision: "always_allow_command", label: "Always allow this command", icon: "terminal" },
    { decision: "always_allow_workspace", label: wsLabel, icon: "folder" },
    { decision: "deny", label: "Deny", icon: "x" },
  ];
}

function canonicalMimeEssence(mimeType: string): string {
  const raw = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return raw === "image/jpg" ? "image/jpeg" : raw;
}

export function classifyAttachmentModality(
  name: string,
  mime?: string | null,
): AttachmentModality | null {
  const resolved = resolveFileMime(name, mime?.trim() ? mime : null);
  const essence = canonicalMimeEssence(resolved);
  if (VISION_MIME_TYPES.has(essence)) return "image";
  if (essence === "application/pdf") return "file";
  if (essence.startsWith("text/") || TEXT_APPLICATION_MIMES.has(essence)) return "text";
  return null;
}

function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)}MB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }
  return `${Math.max(1, Math.floor(bytes / 1024))}KB`;
}

function pushUniqueError(errors: string[], message: string): void {
  if (!errors.includes(message)) errors.push(message);
}

export function validateAttachments(
  existingPaths: string[],
  existingTotalBytes: number,
  candidates: AttachmentCandidate[],
  limits: ClientLimitsDto,
  modalities: ModelModalitiesDto,
): AttachmentValidationResult {
  const fallback = CLIENT_CONSTANTS.attachmentLimits;
  const maxCount = limits.maxAttachmentCount > 0 ? limits.maxAttachmentCount : fallback.maxAttachmentCount;
  const maxFile =
    limits.maxAttachmentFileBytes > 0 ? limits.maxAttachmentFileBytes : fallback.maxAttachmentFileBytes;
  const maxText =
    limits.maxTextAttachmentBytes > 0
      ? limits.maxTextAttachmentBytes
      : fallback.maxTextAttachmentBytes;
  const maxTotal =
    limits.maxAttachmentTotalBytes > 0
      ? limits.maxAttachmentTotalBytes
      : fallback.maxAttachmentTotalBytes;

  const seen = new Set(existingPaths);
  let currentCount = seen.size;
  const acceptedIds: string[] = [];
  const rejectedIds: string[] = [];
  const errors: string[] = [];
  let totalBytes = Math.max(0, existingTotalBytes);
  let totalRejected = false;
  let countRejected = false;

  for (const item of candidates) {
    const key = item.path || item.name;
    if (seen.has(key)) {
      rejectedIds.push(item.id);
      continue;
    }

    const modality = classifyAttachmentModality(
      item.name,
      item.mime.trim() ? item.mime : null,
    );
    if (modality === null) {
      pushUniqueError(errors, "Unsupported attachment type.");
      rejectedIds.push(item.id);
      continue;
    }
    if (modality === "image" && !modalities.image) {
      pushUniqueError(errors, "The selected model does not support image attachments.");
      rejectedIds.push(item.id);
      continue;
    }
    if (modality === "file" && !modalities.file) {
      pushUniqueError(errors, "The selected model does not support PDF attachments.");
      rejectedIds.push(item.id);
      continue;
    }

    const maxItemBytes = modality === "text" ? maxText : maxFile;
    if (item.sizeBytes > maxItemBytes) {
      const label = modality === "text" ? "Text files" : "Files";
      pushUniqueError(errors, `${label} must be smaller than ${formatByteLimit(maxItemBytes)}.`);
      rejectedIds.push(item.id);
      continue;
    }

    if (currentCount >= maxCount) {
      countRejected = true;
      rejectedIds.push(item.id);
      continue;
    }

    const size = Math.max(0, item.sizeBytes);
    if (totalBytes + size > maxTotal) {
      totalRejected = true;
      rejectedIds.push(item.id);
      continue;
    }

    seen.add(key);
    currentCount += 1;
    totalBytes += size;
    acceptedIds.push(item.id);
  }

  if (countRejected) {
    pushUniqueError(errors, `Maximum ${maxCount} attachments allowed.`);
  }
  if (totalRejected) {
    pushUniqueError(errors, `Total attachment size must stay under ${formatByteLimit(maxTotal)}.`);
  }

  return {
    acceptedIds,
    rejectedIds,
    errorMessage: errors.length > 0 ? errors.join(" ") : null,
  };
}

export function searchFileNames(paths: string[], query: string, limit: number): string[] {
  const needle = query.trim().toLowerCase();
  const cap = Math.max(0, limit);
  if (!needle) return paths.slice(0, cap);

  const prefixOrBasename: string[] = [];
  const substring: string[] = [];
  for (const path of paths) {
    const lower = path.toLowerCase();
    const base = basenameOfPath(lower);
    if (base.startsWith(needle) || lower.startsWith(needle)) {
      prefixOrBasename.push(path);
    } else if (lower.includes(needle)) {
      substring.push(path);
    }
  }
  return prefixOrBasename.concat(substring).slice(0, cap);
}

const MODELS_DEV_LAB_ALIASES: Record<string, string> = {
  "x-ai": "xai",
  mistralai: "mistral",
  "z-ai": "zhipuai",
  zai: "zhipuai",
};

export function modelLogoUrl(modelId: string | null | undefined, provider?: string | null): string | null {
  const id = (modelId ?? "").trim();
  const slash = id.indexOf("/");
  const raw = (slash > 0 ? id.slice(0, slash) : (provider ?? "")).trim().toLowerCase();
  if (!raw) return null;
  const lab = MODELS_DEV_LAB_ALIASES[raw] ?? raw;
  return `https://models.dev/logos/labs/${encodeURIComponent(lab)}.svg`;
}
