import {
  AUDIO_EXTENSIONS,
  BINARY_EXTENSIONS,
  IMAGE_VIEWER_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  PDF_EXTENSIONS,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "./constants.ts";
import type { ViewerKind } from "./schemas.ts";

const IMAGE_VIEWER_EXTS = new Set<string>(IMAGE_VIEWER_EXTENSIONS);
const VIDEO_VIEWER_EXTS = new Set<string>(VIDEO_EXTENSIONS);
const AUDIO_VIEWER_EXTS = new Set<string>(AUDIO_EXTENSIONS);
const MARKDOWN_VIEWER_EXTS = new Set<string>(MARKDOWN_EXTENSIONS);
const PDF_VIEWER_EXTS = new Set<string>(PDF_EXTENSIONS);
const BINARY_VIEWER_EXTS = new Set<string>(BINARY_EXTENSIONS);
const TEXT_CODE_EXTS = new Set<string>(TEXT_EXTENSIONS);

export function fileExt(filePath: string): string {
  const name = basenameOfPath(filePath);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function basenameOfPath(filePath: string): string {
  const clean = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const slash = clean.lastIndexOf("/");
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

export function classifyViewerKind(
  filePath: string,
  mime?: string | null,
  isBinary?: boolean,
): ViewerKind {
  const ext = fileExt(filePath);
  const lowerMime = (mime ?? "").toLowerCase();

  if (isBinary) {
    if (PDF_VIEWER_EXTS.has(ext) || lowerMime === "application/pdf") return "pdf";
    if (IMAGE_VIEWER_EXTS.has(ext) || lowerMime.startsWith("image/")) return "image";
    if (VIDEO_VIEWER_EXTS.has(ext) || lowerMime.startsWith("video/")) return "video";
    if (AUDIO_VIEWER_EXTS.has(ext) || lowerMime.startsWith("audio/")) return "audio";
    return "binary";
  }
  if (MARKDOWN_VIEWER_EXTS.has(ext) || lowerMime.startsWith("text/markdown")) return "markdown";
  if (TEXT_CODE_EXTS.has(ext)) return "text";
  if (PDF_VIEWER_EXTS.has(ext) || lowerMime === "application/pdf") return "pdf";
  if (IMAGE_VIEWER_EXTS.has(ext) || lowerMime.startsWith("image/")) return "image";
  if (VIDEO_VIEWER_EXTS.has(ext) || lowerMime.startsWith("video/")) return "video";
  if (AUDIO_VIEWER_EXTS.has(ext) || lowerMime.startsWith("audio/")) return "audio";
  if (BINARY_VIEWER_EXTS.has(ext)) return "binary";
  return "text";
}

export function createWorkspacePathNormalizer(workspaceRoot?: string): (raw: string) => string {
  const cleanRoot = workspaceRoot
    ? workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "") + "/"
    : null;
  return (raw: string): string => {
    const normalized = raw.replace(/\\/g, "/");
    if (cleanRoot && normalized.startsWith(cleanRoot)) {
      return normalized.slice(cleanRoot.length);
    }
    return normalized.replace(/^\.\//, "");
  };
}
