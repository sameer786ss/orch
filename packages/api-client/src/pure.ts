import type {
  ApprovalDecision,
  ClientLimitsDto,
  DirEntryDto,
  FileSearchMatchDto,
  InteractionDto,
  ModelModalitiesDto,
  ModelOptionDto,
  RunInfoDto,
  ThinkingLevel,
  ThreadSnapshotResponseDto,
  ThreadStatusDto,
  ThreadSummaryDto,
  TimelineBlockDto,
  UserEventDto,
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

export const ORCH_VERSION = "1.1.0";
export const COMPACTION_THRESHOLD_PCT = 80;

export const MAX_ATTACHMENT_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENT_COUNT = 20;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SEARCH_RESULTS = 200;

export const IMAGE_ATTACHMENT_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"] as const;
export const VISION_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const FILE_ATTACHMENT_MIME_TYPES = ["application/pdf"] as const;

export const IMAGE_VIEWER_EXTENSIONS = [
  "png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff", "heic", "heif", "avif", "svg",
] as const;
export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "avi", "mkv", "m4v", "mpeg", "mpg"] as const;
export const AUDIO_EXTENSIONS = ["mp3", "wav", "flac", "aac", "m4a", "opus"] as const;
export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkdn", "mdx"] as const;
export const PDF_EXTENSIONS = ["pdf"] as const;
export const BINARY_EXTENSIONS = [
  "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "wasm", "ttf", "otf", "woff",
  "woff2", "db", "sqlite", "sqlite3", "bin", "exe", "dll", "so", "dylib", "o", "a", "lib",
  "class", "jar", "war", "pyc", "pyo", "dmg", "iso", "apk", "ipa", "doc", "docx", "xls",
  "xlsx", "ppt", "pptx",
] as const;

export const CODE_MIME_TYPES: ReadonlyArray<readonly [string, string]> = [
  ["ts", "text/typescript"],
  ["tsx", "text/tsx"],
  ["mts", "text/typescript"],
  ["cts", "text/typescript"],
  ["js", "text/javascript"],
  ["jsx", "text/jsx"],
  ["mjs", "text/javascript"],
  ["cjs", "text/javascript"],
  ["html", "text/html"],
  ["htm", "text/html"],
  ["css", "text/css"],
  ["scss", "text/x-scss"],
  ["sass", "text/x-sass"],
  ["less", "text/x-less"],
  ["styl", "text/plain"],
  ["pcss", "text/css"],
  ["vue", "text/plain"],
  ["svelte", "text/plain"],
  ["astro", "text/plain"],
  ["json", "application/json"],
  ["jsonc", "application/json"],
  ["json5", "application/json"],
  ["jsonl", "application/x-ndjson"],
  ["ndjson", "application/x-ndjson"],
  ["yaml", "application/yaml"],
  ["yml", "application/yaml"],
  ["toml", "application/toml"],
  ["xml", "application/xml"],
  ["xsl", "application/xml"],
  ["xslt", "application/xml"],
  ["xsd", "application/xml"],
  ["plist", "application/xml"],
  ["csproj", "application/xml"],
  ["fsproj", "application/xml"],
  ["vbproj", "application/xml"],
  ["props", "application/xml"],
  ["targets", "application/xml"],
  ["xcconfig", "text/plain"],
  ["pbxproj", "text/plain"],
  ["csv", "text/csv"],
  ["tsv", "text/tab-separated-values"],
  ["ini", "text/plain"],
  ["cfg", "text/plain"],
  ["conf", "text/plain"],
  ["cnf", "text/plain"],
  ["env", "text/plain"],
  ["properties", "text/plain"],
  ["lock", "text/plain"],
  ["log", "text/plain"],
  ["txt", "text/plain"],
  ["text", "text/plain"],
  ["diff", "text/x-diff"],
  ["patch", "text/x-diff"],
  ["sh", "text/x-shellscript"],
  ["bash", "text/x-shellscript"],
  ["zsh", "text/x-shellscript"],
  ["fish", "text/x-shellscript"],
  ["csh", "text/x-shellscript"],
  ["ksh", "text/x-shellscript"],
  ["ash", "text/x-shellscript"],
  ["dash", "text/x-shellscript"],
  ["ps1", "text/plain"],
  ["psm1", "text/plain"],
  ["psd1", "text/plain"],
  ["bat", "text/plain"],
  ["cmd", "text/plain"],
  ["awk", "text/plain"],
  ["sed", "text/plain"],
  ["py", "text/x-python"],
  ["pyi", "text/x-python"],
  ["pyw", "text/x-python"],
  ["pyx", "text/x-python"],
  ["pxd", "text/x-python"],
  ["rb", "text/x-ruby"],
  ["erb", "text/plain"],
  ["rake", "text/x-ruby"],
  ["gemspec", "text/x-ruby"],
  ["ru", "text/x-ruby"],
  ["go", "text/x-go"],
  ["mod", "text/plain"],
  ["sum", "text/plain"],
  ["work", "text/plain"],
  ["rs", "text/x-rust"],
  ["ron", "text/plain"],
  ["java", "text/x-java-source"],
  ["kt", "text/x-kotlin"],
  ["kts", "text/x-kotlin"],
  ["scala", "text/x-scala"],
  ["sc", "text/x-scala"],
  ["sbt", "text/x-scala"],
  ["groovy", "text/x-groovy"],
  ["gradle", "text/x-groovy"],
  ["clj", "text/x-clojure"],
  ["cljs", "text/x-clojure"],
  ["cljc", "text/x-clojure"],
  ["edn", "text/plain"],
  ["c", "text/x-c"],
  ["h", "text/x-c"],
  ["cc", "text/x-c++"],
  ["cpp", "text/x-c++"],
  ["cxx", "text/x-c++"],
  ["hh", "text/x-c++"],
  ["hpp", "text/x-c++"],
  ["hxx", "text/x-c++"],
  ["inl", "text/x-c++"],
  ["ipp", "text/x-c++"],
  ["m", "text/x-objectivec"],
  ["mm", "text/x-objectivec"],
  ["swift", "text/x-swift"],
  ["cs", "text/x-csharp"],
  ["csx", "text/x-csharp"],
  ["fs", "text/plain"],
  ["fsi", "text/plain"],
  ["fsx", "text/plain"],
  ["vb", "text/plain"],
  ["php", "text/x-php"],
  ["phtml", "text/x-php"],
  ["pl", "text/x-perl"],
  ["pm", "text/x-perl"],
  ["pod", "text/plain"],
  ["r", "text/x-r"],
  ["rmd", "text/markdown"],
  ["jl", "text/plain"],
  ["lua", "text/x-lua"],
  ["dart", "text/x-dart"],
  ["ex", "text/x-elixir"],
  ["exs", "text/x-elixir"],
  ["eex", "text/plain"],
  ["heex", "text/plain"],
  ["erl", "text/x-erlang"],
  ["hrl", "text/x-erlang"],
  ["hs", "text/x-haskell"],
  ["lhs", "text/x-haskell"],
  ["ml", "text/x-ocaml"],
  ["mli", "text/x-ocaml"],
  ["elm", "text/plain"],
  ["purs", "text/plain"],
  ["zig", "text/plain"],
  ["nim", "text/plain"],
  ["nims", "text/plain"],
  ["cr", "text/plain"],
  ["v", "text/plain"],
  ["sv", "text/plain"],
  ["svh", "text/plain"],
  ["vhd", "text/plain"],
  ["vhdl", "text/plain"],
  ["sol", "text/plain"],
  ["move", "text/plain"],
  ["cairo", "text/plain"],
  ["wgsl", "text/plain"],
  ["glsl", "text/plain"],
  ["vert", "text/plain"],
  ["frag", "text/plain"],
  ["hlsl", "text/plain"],
  ["metal", "text/plain"],
  ["sql", "application/sql"],
  ["ddl", "application/sql"],
  ["dml", "application/sql"],
  ["prisma", "text/plain"],
  ["graphql", "application/graphql"],
  ["gql", "application/graphql"],
  ["proto", "text/plain"],
  ["tf", "text/plain"],
  ["tfvars", "text/plain"],
  ["hcl", "text/plain"],
  ["nix", "text/plain"],
  ["cmake", "text/plain"],
  ["mk", "text/plain"],
  ["bicep", "text/plain"],
  ["cue", "text/plain"],
  ["dhall", "text/plain"],
  ["tex", "text/x-tex"],
  ["latex", "text/x-tex"],
  ["ltx", "text/x-tex"],
  ["bib", "text/x-bibtex"],
  ["sty", "text/plain"],
  ["cls", "text/plain"],
  ["typ", "text/plain"],
  ["tcl", "text/x-tcl"],
  ["org", "text/plain"],
  ["rst", "text/x-rst"],
  ["adoc", "text/asciidoc"],
  ["asciidoc", "text/asciidoc"],
];

const CODE_MIME_MAP = new Map<string, string>(CODE_MIME_TYPES);
const IMAGE_VIEWER_SET = new Set<string>(IMAGE_VIEWER_EXTENSIONS);
const VIDEO_SET = new Set<string>(VIDEO_EXTENSIONS);
const AUDIO_SET = new Set<string>(AUDIO_EXTENSIONS);
const MARKDOWN_SET = new Set<string>(MARKDOWN_EXTENSIONS);
const PDF_SET = new Set<string>(PDF_EXTENSIONS);
const BINARY_SET = new Set<string>(BINARY_EXTENSIONS);
const VISION_MIME_SET = new Set<string>(VISION_MIME_TYPES);
const FILE_ATTACHMENT_MIME_SET = new Set<string>(FILE_ATTACHMENT_MIME_TYPES);

export const DEFAULT_MODEL_CATALOG: ModelOptionDto[] = [
  {
    id: "nvidia/nemotron-3.5-super-vl:free",
    provider: "nvidia",
    name: "Nemotron 3.5 Super VL 120B",
    reasoning: true,
    modalities: { image: true, file: false },
    structuredOutputs: true,
    contextWindow: 1_048_576,
    maxTokens: 32_768,
    thinkingLevels: ["low", "medium", "high"],
  },
  {
    id: "meta/muse-ember-1.1",
    provider: "google-vertex",
    name: "Muse Ember 1.1",
    reasoning: true,
    modalities: { image: true, file: false },
    structuredOutputs: true,
    contextWindow: 1_048_576,
    maxTokens: 32_768,
    thinkingLevels: ["low", "medium", "high"],
  },
];

export const CLIENT_CONSTANTS: ClientConstants = {
  orchVersion: ORCH_VERSION,
  compactionThresholdPct: COMPACTION_THRESHOLD_PCT,
  attachmentLimits: {
    maxAttachmentTotalBytes: MAX_ATTACHMENT_TOTAL_BYTES,
    maxAttachmentFileBytes: MAX_ATTACHMENT_SOURCE_BYTES,
    maxTextAttachmentBytes: MAX_TEXT_FILE_BYTES,
    maxAttachmentCount: MAX_ATTACHMENT_COUNT,
    imageExtensions: [...IMAGE_ATTACHMENT_EXTENSIONS],
    fileExtensions: [...PDF_EXTENSIONS],
    textExtensions: [
      ...MARKDOWN_EXTENSIONS,
      ...CODE_MIME_TYPES.map(([ext]) => ext),
    ],
  },
  terminalMinCols: 20,
  terminalMaxCols: 240,
  terminalMinRows: 10,
  terminalMaxRows: 100,
  cloudWorkspaceRoot: "/home/user/workspace",
  cloudDefaultWorkspace: "cloud://default",
  localDefaultWorkspace: "local://default",
  cloudWorkspacePrefix: "cloud://",
  defaultWorkspaceLabel: "Default",
  defaultThreadTitle: "New conversation",
  defaultCloudApiUrl: "https://api.orch.live",
  defaultWebAppUrl: "https://orch.live",
  defaultAppUrl: "https://code.orch.live",
  defaultModelId: DEFAULT_MODEL_CATALOG[0].id,
  defaultThinkingLevel: "medium",
  imageViewerExtensions: [...IMAGE_VIEWER_EXTENSIONS],
  videoExtensions: [...VIDEO_EXTENSIONS],
  audioExtensions: [...AUDIO_EXTENSIONS],
  markdownExtensions: [...MARKDOWN_EXTENSIONS],
  textExtensions: CODE_MIME_TYPES.map(([ext]) => ext),
  pdfExtensions: [...PDF_EXTENSIONS],
  binaryExtensions: [...BINARY_EXTENSIONS],
  modelCatalog: DEFAULT_MODEL_CATALOG,
};

export function getClientConstants(): ClientConstants {
  return CLIENT_CONSTANTS;
}

export function basenameOfPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function fileExt(filePath: string): string {
  const name = basenameOfPath(filePath);
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1).toLowerCase();
  }
  return "";
}

export function resolveFileMime(filePath: string, overrideMime?: string | null): string {
  const ext = fileExt(filePath);
  const codeMime = CODE_MIME_MAP.get(ext);
  if (codeMime) return codeMime;

  if (overrideMime) {
    const first = overrideMime.split(";")[0]?.trim().toLowerCase() ?? "";
    if (first && first !== "application/octet-stream" && first !== "binary/octet-stream") {
      return first === "image/jpg" ? "image/jpeg" : first;
    }
  }

  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "gif": return "image/gif";
    case "bmp": return "image/bmp";
    case "ico": return "image/x-icon";
    case "svg": return "image/svg+xml";
    case "avif": return "image/avif";
    case "pdf": return "application/pdf";
    case "mp4":
    case "m4v": return "video/mp4";
    case "mpeg":
    case "mpg": return "video/mpeg";
    case "webm": return "video/webm";
    case "mov": return "video/quicktime";
    case "mkv": return "video/x-matroska";
    case "mp3": return "audio/mpeg";
    case "wav": return "audio/wav";
    case "flac": return "audio/flac";
    case "aac": return "audio/aac";
    case "m4a": return "audio/mp4";
    case "opus": return "audio/opus";
    case "doc": return "application/msword";
    case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "xls": return "application/vnd.ms-excel";
    case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "ppt": return "application/vnd.ms-powerpoint";
    case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "zip": return "application/zip";
    case "wasm": return "application/wasm";
    default:
      if (MARKDOWN_SET.has(ext)) return "text/markdown";
      if (CODE_MIME_MAP.has(ext)) return "text/plain";
      return "application/octet-stream";
  }
}

export function classifyViewerKind(
  filePath: string,
  mime?: string | null,
  isBinary = false,
): ViewerKind {
  const ext = fileExt(filePath);
  const lowerMime = (mime ?? "").toLowerCase();

  if (isBinary) {
    if (PDF_SET.has(ext) || lowerMime === "application/pdf") return "pdf";
    if (IMAGE_VIEWER_SET.has(ext) || lowerMime.startsWith("image/")) return "image";
    if (VIDEO_SET.has(ext) || lowerMime.startsWith("video/")) return "video";
    if (AUDIO_SET.has(ext) || lowerMime.startsWith("audio/")) return "audio";
    return "binary";
  }

  if (MARKDOWN_SET.has(ext) || lowerMime.startsWith("text/markdown")) return "markdown";
  if (CODE_MIME_MAP.has(ext)) return "text";
  if (PDF_SET.has(ext) || lowerMime === "application/pdf") return "pdf";
  if (IMAGE_VIEWER_SET.has(ext) || lowerMime.startsWith("image/")) return "image";
  if (VIDEO_SET.has(ext) || lowerMime.startsWith("video/")) return "video";
  if (AUDIO_SET.has(ext) || lowerMime.startsWith("audio/")) return "audio";
  if (BINARY_SET.has(ext)) return "binary";
  return "text";
}

export function normalizeWorkspacePath(
  workspaceRoot: string | null | undefined,
  raw: string,
): string {
  const normalized = raw.replace(/\\/g, "/");
  if (workspaceRoot) {
    const cleanRoot = `${workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
    if (normalized.startsWith(cleanRoot)) {
      return normalized.slice(cleanRoot.length);
    }
  }
  return normalized.replace(/^(\.\/)+/, "");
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
  const withoutScheme = trimmed.startsWith("file://") ? trimmed.slice(7) : trimmed;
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

export function formatRelativeTimeMs(epochMs: number, nowMs = Date.now()): string {
  if (epochMs <= 0) return "";
  const ms = epochMs < 1_000_000_000_000 ? epochMs * 1000 : epochMs;
  const diffSec = Math.floor(Math.max(0, nowMs - ms) / 1000);
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

export function formatRelativeIso(isoTs: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoTs.trim());
  if (!Number.isFinite(parsed)) return "";
  return formatRelativeTimeMs(parsed, nowMs);
}

export function formatRelativeTime(ts?: number | string): string {
  if (ts === undefined || ts === null || ts === "") return "";
  const now = Date.now();
  return typeof ts === "string" ? formatRelativeIso(ts, now) : formatRelativeTimeMs(ts, now);
}

function trimTrailingZero(value: string): string {
  return value.endsWith(".0") ? value.slice(0, -2) : value;
}

export function formatTokens(tokens: number): string {
  if (tokens <= 0) return "0";
  if (tokens < 1_000) return String(tokens);
  if (tokens < 1_000_000) {
    const thousands = tokens / 1_000;
    return thousands < 100
      ? `${trimTrailingZero(thousands.toFixed(1))}k`
      : `${Math.round(thousands)}k`;
  }
  const millions = tokens / 1_000_000;
  return `${trimTrailingZero(millions.toFixed(1))}M`;
}

export function formatDurationSeconds(ms?: number | null, live = false): string | null {
  if (ms === undefined || ms === null || ms < 0) return null;
  if (ms < 1000) {
    return live ? null : "<1s";
  }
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

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatBudgetResetDate(monthStart: string): string {
  const parts = monthStart.split("-");
  const year = Number.parseInt(parts[0] ?? "", 10);
  const month = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return monthStart;
  }
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${MONTH_NAMES[nextMonth - 1]} 1`;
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

function isTextAttachmentMime(mimeType: string): boolean {
  const essence = canonicalMimeEssence(mimeType);
  return (
    essence.startsWith("text/") ||
    essence === "application/json" ||
    essence === "application/yaml" ||
    essence === "application/toml" ||
    essence === "application/xml" ||
    essence === "application/sql" ||
    essence === "application/graphql" ||
    essence === "application/x-ndjson" ||
    essence === "image/svg+xml"
  );
}

export function classifyAttachmentModality(
  name: string,
  mime?: string | null,
): AttachmentModality | null {
  const resolved = resolveFileMime(name, mime?.trim() ? mime : null);
  const essence = canonicalMimeEssence(resolved);
  if (VISION_MIME_SET.has(essence)) return "image";
  if (FILE_ATTACHMENT_MIME_SET.has(essence)) return "file";
  if (isTextAttachmentMime(essence)) return "text";
  return null;
}

function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) {
    return `${Math.floor(bytes / (1024 * 1024))}MB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }
  return `${Math.max(1, Math.floor(bytes / 1024))}KB`;
}

export function validateAttachments(
  existingPaths: string[],
  existingTotalBytes: number,
  candidates: AttachmentCandidate[],
  limits: ClientLimitsDto,
  modalities: ModelModalitiesDto,
): AttachmentValidationResult {
  const maxCount = limits.maxAttachmentCount > 0 ? limits.maxAttachmentCount : MAX_ATTACHMENT_COUNT;
  const maxFile = limits.maxAttachmentFileBytes > 0 ? limits.maxAttachmentFileBytes : MAX_ATTACHMENT_SOURCE_BYTES;
  const maxText = limits.maxTextAttachmentBytes > 0 ? limits.maxTextAttachmentBytes : MAX_TEXT_FILE_BYTES;
  const maxTotal = limits.maxAttachmentTotalBytes > 0 ? limits.maxAttachmentTotalBytes : MAX_ATTACHMENT_TOTAL_BYTES;

  const seen = new Set(existingPaths);
  let currentCount = seen.size;
  const acceptedIds: string[] = [];
  const rejectedIds: string[] = [];
  const errors: string[] = [];
  const pushUniqueError = (msg: string) => {
    if (!errors.includes(msg)) errors.push(msg);
  };

  let totalBytes = Math.max(0, existingTotalBytes);
  let totalRejected = false;
  let countRejected = false;

  for (const item of candidates) {
    const key = item.path || item.name;
    if (seen.has(key)) {
      rejectedIds.push(item.id);
      continue;
    }
    const resolved = resolveFileMime(item.name, item.mime.trim() ? item.mime : null);
    const modality = classifyAttachmentModality(item.name, canonicalMimeEssence(resolved));
    if (!modality) {
      pushUniqueError("Unsupported attachment type.");
      rejectedIds.push(item.id);
      continue;
    }
    if (modality === "image" && !modalities.image) {
      pushUniqueError("The selected model does not support image attachments.");
      rejectedIds.push(item.id);
      continue;
    }
    if (modality === "file" && !modalities.file) {
      pushUniqueError("The selected model does not support PDF attachments.");
      rejectedIds.push(item.id);
      continue;
    }

    const maxItemBytes = modality === "text" ? maxText : maxFile;
    if (item.sizeBytes > maxItemBytes) {
      const label = modality === "text" ? "Text files" : "Files";
      pushUniqueError(`${label} must be smaller than ${formatByteLimit(maxItemBytes)}.`);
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
    pushUniqueError(`Maximum ${maxCount} attachments allowed.`);
  }
  if (totalRejected) {
    pushUniqueError(`Total attachment size must stay under ${formatByteLimit(maxTotal)}.`);
  }

  return {
    acceptedIds,
    rejectedIds,
    errorMessage: errors.length > 0 ? errors.join(" ") : null,
  };
}

export function searchFileNames(paths: string[], query: string, limit: number): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return paths.slice(0, Math.max(0, limit));
  const prefixOrBasename: string[] = [];
  const substring: string[] = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const base = basenameOfPath(lower);
    if (base.startsWith(needle) || lower.startsWith(needle)) {
      prefixOrBasename.push(p);
    } else if (lower.includes(needle)) {
      substring.push(p);
    }
  }
  return [...prefixOrBasename, ...substring].slice(0, Math.max(0, limit));
}

export function mergeFilesAndContent(
  needle: string,
  filePaths: string[],
  contentMatches: FileSearchMatchDto[],
  contentTruncated: boolean,
) {
  const lowerNeedle = needle.trim().toLowerCase();
  const nameMatches: FileSearchMatchDto[] = lowerNeedle
    ? searchFileNames(filePaths, lowerNeedle, MAX_SEARCH_RESULTS).map((p) => ({
        path: p,
        line: null,
        text: null,
      }))
    : [];
  const combined = [...nameMatches, ...contentMatches];
  const truncated = contentTruncated || combined.length > MAX_SEARCH_RESULTS;
  return {
    matches: combined.slice(0, MAX_SEARCH_RESULTS),
    truncated,
  };
}

export class WorkspaceFileIndex {
  private entries: DirEntryDto[] = [];
  private filePaths: string[] = [];

  replaceEntries(nextEntries: DirEntryDto[]): void {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const entry of nextEntries) {
      if (!entry.isDir && !seen.has(entry.path)) {
        seen.add(entry.path);
        paths.push(entry.path);
      }
    }
    paths.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    this.entries = nextEntries;
    this.filePaths = paths;
  }

  applyChangedPaths(paths: string[]): void {
    if (paths.length === 0) return;
    const existing = new Set(this.filePaths);
    for (const raw of paths) {
      const clean = normalizeWorkspacePath(null, raw);
      if (!clean || existing.has(clean)) continue;
      existing.add(clean);
      this.filePaths.push(clean);
      this.entries.push({
        name: basenameOfPath(clean),
        path: clean,
        isDir: false,
        sizeBytes: null,
        modifiedAt: null,
      });
    }
    this.filePaths.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }

  allFilePaths(): string[] {
    return this.filePaths;
  }

  allEntries(): DirEntryDto[] {
    return this.entries;
  }

  searchNames(query: string, limit: number): string[] {
    return searchFileNames(this.filePaths, query, limit);
  }

  mergeSearch(needle: string, contentMatches: FileSearchMatchDto[], contentTruncated: boolean) {
    return mergeFilesAndContent(needle, this.filePaths, contentMatches, contentTruncated);
  }
}

export function isWriteToolName(name: string): boolean {
  return name === "write_file" || name === "replace_file_content" || name === "multi_replace_file_content";
}

export function isThinkingLevel(raw: string | null | undefined): raw is ThinkingLevel {
  return raw === "low" || raw === "medium" || raw === "high";
}

export function buildAuthAuthorizeUrl(params: {
  webAppUrl: string;
  redirectUri: string;
  challenge: string;
  state: string;
  platform: string;
}): string {
  const base = params.webAppUrl.trim().replace(/\/+$/, "");
  const url = new URL(`${base}/signin`);
  url.searchParams.set("platform", params.platform);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function parseAuthCallbackUrl(callbackUrl: string): { code: string; state: string } {
  const parsed = new URL(callbackUrl);
  const code = parsed.searchParams.get("code")?.trim();
  const state = parsed.searchParams.get("state")?.trim();
  if (!code || !state) {
    throw new Error("Missing code or state in auth callback");
  }
  return { code, state };
}

export function userEventThreadId(event: UserEventDto): string | null {
  switch (event.type) {
    case "thread_created":
    case "thread_updated":
      return event.thread.id;
    case "thread_deleted":
    case "run_started":
    case "run_finished":
    case "block_started":
    case "block_delta":
    case "block_finished":
    case "worked_item_started":
    case "worked_item_delta":
    case "worked_item_finished":
    case "interaction_required":
    case "interaction_resolved":
    case "usage_updated":
    case "compaction_started":
    case "compaction_finished":
    case "status_updated":
      return event.threadId;
    case "budget_updated":
    case "workspace_files_changed":
    case "workspace_deleted":
    case "resync_required":
    case "heartbeat":
      return null;
  }
}

export function sortThreadsDesc(threads: ThreadSummaryDto[]): ThreadSummaryDto[] {
  return [...threads].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function upsertThreadInList(
  threads: ThreadSummaryDto[],
  next: ThreadSummaryDto,
): ThreadSummaryDto[] {
  const idx = threads.findIndex((t) => t.id === next.id);
  if (idx >= 0) {
    const prev = threads[idx]!;
    const updated = threads.map((t, i) => (i === idx ? next : t));
    return prev.updatedAt === next.updatedAt ? updated : sortThreadsDesc(updated);
  }
  return sortThreadsDesc([next, ...threads]);
}

export function isRunActive(run: RunInfoDto | null | undefined): boolean {
  return run?.status === "running" || run?.status === "waiting_interaction";
}

export class PureTimelineEngine {
  threadId = "";
  blocks: TimelineBlockDto[] = [];
  activeRun: RunInfoDto | null = null;
  pendingInteractions: InteractionDto[] = [];
  taskStatus: ThreadStatusDto | null = null;
  appliedSeq = 0;
  compacting = false;
  promptTokens = 0;
  cachedTokens = 0;
  totalInputTokens = 0;
  totalOutputTokens = 0;
  totalReasoningTokens = 0;
  totalCachedTokens = 0;
  contextWindow = 0;

  loadSnapshot(snapshot: ThreadSnapshotResponseDto): void {
    this.threadId = snapshot.thread.id;
    this.blocks = snapshot.blocks.map((b) => structuredCloneBlock(b));
    this.activeRun = snapshot.activeRun ?? null;
    this.pendingInteractions = [...snapshot.pendingInteractions];
    this.taskStatus = snapshot.thread.taskStatus ?? null;
    this.appliedSeq = snapshot.snapshotSeq ?? 0;
    this.compacting = snapshot.blocks.some(
      (b) => b.kind === "compaction" && b.status === "running",
    );
    this.promptTokens = snapshot.thread.lastPromptTokens ?? 0;
    this.cachedTokens = snapshot.thread.lastCachedTokens ?? 0;
    this.totalInputTokens = snapshot.thread.totalInputTokens ?? 0;
    this.totalOutputTokens = snapshot.thread.totalOutputTokens ?? 0;
    this.totalReasoningTokens = snapshot.thread.totalReasoningTokens ?? 0;
    this.totalCachedTokens = snapshot.thread.totalCachedTokens ?? 0;
  }

  clear(): void {
    this.threadId = "";
    this.blocks = [];
    this.activeRun = null;
    this.pendingInteractions = [];
    this.taskStatus = null;
    this.appliedSeq = 0;
    this.compacting = false;
    this.promptTokens = 0;
    this.cachedTokens = 0;
    this.totalInputTokens = 0;
    this.totalOutputTokens = 0;
    this.totalReasoningTokens = 0;
    this.totalCachedTokens = 0;
    this.contextWindow = 0;
  }

  appendOptimisticRun(run: RunInfoDto, userBlock: TimelineBlockDto): void {
    this.threadId = run.threadId;
    this.activeRun = run;
    this.upsertBlock(structuredCloneBlock(userBlock));
  }

  private upsertBlock(block: TimelineBlockDto): void {
    const idx = this.blocks.findIndex((b) => b.id === block.id);
    if (idx >= 0) {
      const next = [...this.blocks];
      next[idx] = block;
      this.blocks = next;
    } else {
      const last = this.blocks[this.blocks.length - 1];
      const next = [...this.blocks, block];
      if (last && block.seq < last.seq) {
        next.sort((a, b) => a.seq - b.seq);
      }
      this.blocks = next;
    }
  }

  private upsertWorkedItem(blockId: string, item: WorkedItemDto): void {
    const bIdx = this.blocks.findIndex((b) => b.id === blockId);
    if (bIdx < 0) return;
    const block = this.blocks[bIdx]!;
    if (block.kind !== "worked") return;

    const pos = block.items.findIndex((i) => i.id === item.id);
    const nextItems =
      pos >= 0
        ? block.items.map((it, i) => (i === pos ? item : it))
        : [...block.items, item];

    const nextBlocks = [...this.blocks];
    nextBlocks[bIdx] = { ...block, items: nextItems };
    this.blocks = nextBlocks;
  }

  private appendBlockDelta(blockId: string, delta: string): void {
    if (!delta) return;
    const bIdx = this.blocks.findIndex((b) => b.id === blockId);
    if (bIdx < 0) return;
    const block = this.blocks[bIdx]!;
    if (block.kind !== "response") return;

    const nextBlocks = [...this.blocks];
    nextBlocks[bIdx] = { ...block, text: block.text + delta };
    this.blocks = nextBlocks;
  }

  private appendWorkedItemDelta(blockId: string, itemId: string, delta: string): void {
    if (!delta) return;
    const bIdx = this.blocks.findIndex((b) => b.id === blockId);
    if (bIdx < 0) return;
    const block = this.blocks[bIdx]!;
    if (block.kind !== "worked") return;

    const iIdx = block.items.findIndex((i) => i.id === itemId);
    if (iIdx < 0) return;
    const item = block.items[iIdx]!;
    if (item.type !== "thought") return;

    const nextItems = [...block.items];
    nextItems[iIdx] = { ...item, text: item.text + delta };
    const nextBlocks = [...this.blocks];
    nextBlocks[bIdx] = { ...block, items: nextItems };
    this.blocks = nextBlocks;
  }

  private finalizeRun(run: RunInfoDto): void {
    const isTerminal =
      run.status === "completed" || run.status === "failed" || run.status === "cancelled";
    if (!this.activeRun || this.activeRun.id === run.id) {
      this.activeRun = run;
    }
    this.compacting = false;
    if (isTerminal) {
      this.pendingInteractions = this.pendingInteractions.filter((i) => i.runId !== run.id);
    }
  }

  applyEvent(event: UserEventDto): boolean {
    const activeId = this.threadId;
    if (!activeId) return false;
    if ("seq" in event && event.seq > 0 && event.seq <= this.appliedSeq) {
      return false;
    }

    switch (event.type) {
      case "run_started":
        if (event.threadId !== activeId) return false;
        this.activeRun = event.run;
        this.pendingInteractions = [];
        break;
      case "run_finished":
        if (event.threadId !== activeId) return false;
        this.finalizeRun(event.run);
        break;
      case "block_started":
      case "block_finished":
        if (event.threadId !== activeId) return false;
        this.upsertBlock(structuredCloneBlock(event.block));
        break;
      case "compaction_started":
        if (event.threadId !== activeId) return false;
        this.compacting = true;
        this.upsertBlock(structuredCloneBlock(event.block));
        break;
      case "compaction_finished":
        if (event.threadId !== activeId) return false;
        this.compacting = false;
        this.upsertBlock(structuredCloneBlock(event.block));
        if (event.block.kind === "compaction" && event.block.tokensAfter != null) {
          this.promptTokens = event.block.tokensAfter;
          this.cachedTokens = 0;
          this.contextWindow = event.block.contextWindow;
        }
        break;
      case "block_delta":
        if (event.threadId !== activeId) return false;
        this.appendBlockDelta(event.blockId, event.delta);
        break;
      case "worked_item_started":
      case "worked_item_finished":
        if (event.threadId !== activeId) return false;
        this.upsertWorkedItem(event.blockId, structuredCloneWorkedItem(event.item));
        break;
      case "worked_item_delta":
        if (event.threadId !== activeId) return false;
        this.appendWorkedItemDelta(event.blockId, event.itemId, event.delta);
        break;
      case "interaction_required":
        if (event.threadId !== activeId) return false;
        {
          const idx = this.pendingInteractions.findIndex((i) => i.id === event.interaction.id);
          if (idx >= 0) {
            this.pendingInteractions = this.pendingInteractions.map((it, i) =>
              i === idx ? event.interaction : it,
            );
          } else if (event.interaction.status === "pending") {
            this.pendingInteractions = [...this.pendingInteractions, event.interaction];
          }
          if (this.activeRun && this.activeRun.status !== "waiting_interaction") {
            this.activeRun = { ...this.activeRun, status: "waiting_interaction" };
          }
        }
        break;
      case "interaction_resolved":
        if (event.threadId !== activeId) return false;
        this.pendingInteractions = this.pendingInteractions.filter(
          (i) => i.id !== event.interaction.id,
        );
        if (
          this.activeRun &&
          this.pendingInteractions.length === 0 &&
          this.activeRun.status === "waiting_interaction"
        ) {
          this.activeRun = { ...this.activeRun, status: "running" };
        }
        break;
      case "usage_updated":
        if (event.threadId !== activeId) return false;
        this.promptTokens = event.promptTokens;
        this.cachedTokens = event.cachedTokens ?? 0;
        this.totalInputTokens = event.totalInputTokens ?? this.totalInputTokens;
        this.totalOutputTokens = event.totalOutputTokens ?? this.totalOutputTokens;
        this.totalReasoningTokens = event.totalReasoningTokens ?? this.totalReasoningTokens;
        this.totalCachedTokens = event.totalCachedTokens ?? this.totalCachedTokens;
        this.contextWindow = event.contextWindow;
        break;
      case "status_updated":
        if (event.threadId !== activeId) return false;
        this.taskStatus = event.status ?? null;
        break;
      default:
        return false;
    }

    if ("seq" in event && event.seq > 0) {
      this.appliedSeq = event.seq;
    }
    return true;
  }

  resolveInteractionLocal(interactionId: string): void {
    this.pendingInteractions = this.pendingInteractions.filter((i) => i.id !== interactionId);
    if (
      this.activeRun &&
      this.pendingInteractions.length === 0 &&
      this.activeRun.status === "waiting_interaction"
    ) {
      this.activeRun = { ...this.activeRun, status: "running" };
    }
  }

  getSortedBlocks(): TimelineBlockDto[] {
    return [...this.blocks].sort((a, b) => a.seq - b.seq);
  }
}

function structuredCloneWorkedItem(item: WorkedItemDto): WorkedItemDto {
  if (item.type === "thought") {
    return { ...item };
  }
  return { ...item, display: { ...item.display } };
}

function structuredCloneBlock(block: TimelineBlockDto): TimelineBlockDto {
  if (block.kind === "worked") {
    return { ...block, items: block.items.map(structuredCloneWorkedItem) };
  }
  if (block.kind === "user") {
    return { ...block, attachments: block.attachments ? block.attachments.map((a) => ({ ...a })) : undefined };
  }
  return { ...block };
}

export type { ApprovalDecision };
