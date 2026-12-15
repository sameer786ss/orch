import { useEffect, useState } from "react";
import { classifyViewerKind, type ViewerKind } from "@orch/protocol";
import { useArtifactsStore } from "../../lib/artifacts";
import { readBinaryFile, readTextFile } from "../../lib/files";
import { useWorkspaceImageUrl } from "../../lib/images";
import { errorMessage } from "../../lib/transport";
import { getBasename, getExt, useCopy } from "../../lib/utils";
import { FileIcon } from "../common/FileIcon";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { ShimmerBlock } from "../ui/Shimmer";
import { Markdown } from "../chat/Markdown";
import { Crumbs } from "./Crumbs";
import { SourceView } from "./SourceView";

type FileKind = ViewerKind;

const MIMES = {
  video: { mp4: "video/mp4", webm: "video/webm", ogg: "video/ogg", mov: "video/quicktime", avi: "video/x-msvideo", mkv: "video/x-matroska", m4v: "video/mp4" },
  audio: { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", aac: "audio/aac", ogg: "audio/ogg", m4a: "audio/mp4", opus: "audio/opus" },
} as const;

function mimeFor(kind: "video" | "audio", path: string): string {
  const table: Record<string, string> = MIMES[kind];
  return table[getExt(path)] ?? (kind === "video" ? "video/mp4" : "audio/mpeg");
}

const LOADING = (
  <div className="center">
    <ShimmerBlock width={140} height={14} label="Loading file" />
  </div>
);

function ImagePreview({ path, version }: { path: string; version: number }) {
  const src = useWorkspaceImageUrl(path, version);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div className="media-view">
      {failed ? (
        <p className="empty">Failed to load image</p>
      ) : src ? (
        <img src={src} alt={getBasename(path)} draggable={false} onError={() => setFailed(true)} />
      ) : (
        LOADING
      )}
    </div>
  );
}

function PdfPreview({ path }: { path: string }) {
  const [blobSrc, setBlobSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBlobSrc(null);
    setError(null);
    let cancelled = false;
    let url: string | null = null;
    readBinaryFile(path).then(
      (bytes) => {
        if (cancelled) return;
        url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
        setBlobSrc(url);
      },
      (e) => !cancelled && setError(errorMessage(e)),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);

  return (
    <div className="media-view" data-kind="pdf">
      {error ? (
        <p className="empty">{error}</p>
      ) : !blobSrc ? (
        LOADING
      ) : (
        <object
          data={blobSrc}
          type="application/pdf"
          aria-label={getBasename(path)}
          style={{ width: "100%", height: "100%", border: "none" }}
        >
          <p className="empty">PDF preview unavailable in this browser.</p>
        </object>
      )}
    </div>
  );
}

function MediaPreview({ path, kind }: { path: string; kind: "video" | "audio" }) {
  const mime = mimeFor(kind, path);
  const [blobSrc, setBlobSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBlobSrc(null);
    setError(null);
    let cancelled = false;
    let url: string | null = null;
    readBinaryFile(path).then(
      (bytes) => {
        if (cancelled) return;
        url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setBlobSrc(url);
      },
      (e) => !cancelled && setError(errorMessage(e)),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, mime]);

  const src = blobSrc;

  return (
    <div className="media-view" data-kind={kind}>
      {error ? (
        <p className="empty">{error}</p>
      ) : !src ? (
        LOADING
      ) : kind === "video" ? (
        <video key={src} controls>
          <source src={src} type={mime} />
        </video>
      ) : (
        <audio key={src} controls>
          <source src={src} type={mime} />
        </audio>
      )}
    </div>
  );
}

interface LoadedFile {
  path: string;
  kind: FileKind;
  content: string;
  truncated: boolean;
}

async function loadFile(path: string): Promise<LoadedFile> {
  const preKind = classifyViewerKind(path);
  if (preKind !== "text" && preKind !== "markdown") {
    return { path, kind: preKind, content: "", truncated: false };
  }
  const file = await readTextFile(path);
  const kind = file.viewerKind ?? preKind;
  return { path, kind, content: file.content ?? "", truncated: file.truncated };
}

function isWorkspaceRelativePath(path: string): boolean {
  if (!path || path === ".") return false;
  if (path.startsWith("/") || path.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(path)) {
    return false;
  }
  return true;
}

export function FileViewer({
  path,
  inlineContent,
  label,
}: {
  path: string;
  inlineContent?: string;
  label?: string;
}) {
  const version = useArtifactsStore((s) => (path ? s.fileVersions[path] ?? 0 : 0));
  const [mode, setMode] = useState<"preview" | "code">("preview");
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const displayPath = path || label || "Plan.md";
  const canReadFromWorkspace = isWorkspaceRelativePath(path);
  const current =
    inlineContent !== undefined && !canReadFromWorkspace
      ? { path: displayPath, kind: "markdown" as FileKind, content: inlineContent, truncated: false }
      : file?.path === path
        ? file
        : null;
  const content = current?.content ?? "";
  const { copied, copy } = useCopy(content);

  useEffect(() => setMode("preview"), [path, label]);

  useEffect(() => {
    if (!canReadFromWorkspace) {
      setLoading(false);
      setError(inlineContent === undefined ? "File path is outside the active workspace." : null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadFile(path).then(
      (loaded) => {
        if (cancelled) return;
        setFile(loaded);
        setLoading(false);
      },
      (e) => {
        if (cancelled) return;
        if (inlineContent !== undefined) {
          setFile({ path, kind: "markdown", content: inlineContent, truncated: false });
          setError(null);
        } else {
          setFile(null);
          setError(errorMessage(e));
        }
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, version, reload, canReadFromWorkspace, inlineContent]);

  const kind = current?.kind;
  const isMarkdown = kind === "markdown";
  const isText = !kind || kind === "text" || isMarkdown;

  return (
    <>
      <div className="toolbar">
        <Crumbs path={displayPath} />
        {current?.truncated && <span className="toolbar-meta">Truncated</span>}
        {isText && (
          <div className="toolbar-group">
            {isMarkdown && (
              <IconButton
                label={mode === "preview" ? "View source" : "Preview"}
                size="xs"
                onClick={() => setMode((m) => (m === "preview" ? "code" : "preview"))}
              >
                {mode === "preview" ? <Codicon name="code" /> : <Codicon name="eye" />}
              </IconButton>
            )}
            {canReadFromWorkspace && (
              <IconButton label="Reload" size="xs" disabled={loading} onClick={() => setReload((t) => t + 1)}>
                <Codicon name="refresh" />
              </IconButton>
            )}
            <IconButton label={copied ? "Copied" : "Copy contents"} size="xs" disabled={!content} onClick={copy}>
              {copied ? <Codicon name="check" /> : <Codicon name="copy" />}
            </IconButton>
          </div>
        )}
      </div>
      {error ? (
        <p className="empty">{error}</p>
      ) : !current ? (
        LOADING
      ) : kind === "image" ? (
        <ImagePreview path={path} version={version + reload} />
      ) : kind === "pdf" ? (
        <PdfPreview key={`${path}:${version}:${reload}`} path={path} />
      ) : kind === "video" || kind === "audio" ? (
        <MediaPreview key={`${path}:${version}`} path={path} kind={kind} />
      ) : kind === "binary" ? (
        <div className="empty">
          <FileIcon name={getBasename(path)} />
          <span>Binary file (.{getExt(path)}) can't be shown as text</span>
        </div>
      ) : isMarkdown && mode === "preview" ? (
        <div className="doc">
          <Markdown>{content}</Markdown>
        </div>
      ) : (
        <SourceView key={displayPath} path={displayPath} content={content} />
      )}
    </>
  );
}
