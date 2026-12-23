import { useEffect, useState } from "react";
import { basenameOfPath, classifyViewerKind, fileExt, type ViewerKind } from "@orch/protocol";
import { Toolbar as ToolbarPrimitive } from "radix-ui";
import { useArtifactsStore } from "../../lib/artifacts";
import { readBinaryFile, useFileContentQuery } from "../../lib/files";
import { useWorkspaceImageUrl } from "../../lib/images";
import { queryClient, queryKeys } from "../../lib/queryClient";
import { errorMessage } from "../../lib/transport";
import { useCopy } from "../../lib/utils";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { FileIcon } from "../common/FileIcon";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { LoadingSpinner } from "../ui/Shimmer";
import { Markdown } from "../chat/Markdown";
import { SourceView } from "./SourceView";
import { ViewerToolbar } from "./viewers/ViewerToolbar";

const MIMES = {
  video: { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", avi: "video/x-msvideo", mkv: "video/x-matroska", m4v: "video/mp4" },
  audio: { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", aac: "audio/aac", m4a: "audio/mp4", opus: "audio/opus" },
} as const;

function mimeFor(kind: "video" | "audio", path: string): string {
  const table: Record<string, string> = MIMES[kind];
  return table[fileExt(path)] ?? (kind === "video" ? "video/mp4" : "audio/mpeg");
}

const LOADING = (
  <div className="center">
    <LoadingSpinner size={24} label="Loading file" />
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
        <img src={src} alt={basenameOfPath(path)} draggable={false} onError={() => setFailed(true)} />
      ) : (
        LOADING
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

  return (
    <div className="media-view" data-kind={kind}>
      {error ? (
        <p className="empty">{error}</p>
      ) : !blobSrc ? (
        LOADING
      ) : kind === "video" ? (
        <video key={blobSrc} controls>
          <source src={blobSrc} type={mime} />
        </video>
      ) : (
        <audio key={blobSrc} controls>
          <source src={blobSrc} type={mime} />
        </audio>
      )}
    </div>
  );
}

function isWorkspaceRelativePath(path: string): boolean {
  if (!path || path === ".") return false;
  if (path.startsWith("/") || path.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(path)) {
    return false;
  }
  return true;
}

export function FileViewer({ path }: { path: string }) {
  const { workspacePath } = useCurrentWorkspace();
  const version = useArtifactsStore((s) => (path ? s.fileVersions[path] ?? 0 : 0));
  const [mode, setMode] = useState<"preview" | "code">("preview");
  const [mediaReload, setMediaReload] = useState(0);

  const canReadFromWorkspace = isWorkspaceRelativePath(path);
  const preKind = classifyViewerKind(path);
  const isTextPreKind = preKind === "text" || preKind === "markdown";
  const contentQuery = useFileContentQuery(path, canReadFromWorkspace && isTextPreKind);

  useEffect(() => {
    setMode("preview");
    setMediaReload(0);
  }, [path]);

  const kind: ViewerKind | undefined = !canReadFromWorkspace
    ? undefined
    : isTextPreKind
      ? contentQuery.data
        ? (contentQuery.data.viewerKind ?? preKind)
        : undefined
      : preKind;

  const content = isTextPreKind ? (contentQuery.data?.content ?? "") : "";
  const truncated = Boolean(contentQuery.data?.truncated);
  const loading = canReadFromWorkspace && isTextPreKind && contentQuery.isFetching;
  const error = !canReadFromWorkspace
    ? "File path is outside the active workspace."
    : isTextPreKind && contentQuery.error
      ? errorMessage(contentQuery.error)
      : null;

  const { copied, copy } = useCopy(content);
  const isMarkdown = kind === "markdown";
  const isText = isTextPreKind && (!kind || kind === "text" || isMarkdown);
  const ready = isTextPreKind ? Boolean(contentQuery.data) : canReadFromWorkspace;

  const handleReload = () => {
    if (isTextPreKind) {
      void contentQuery.refetch();
      return;
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.fileBinary(workspacePath, path) });
    setMediaReload((n) => n + 1);
  };

  return (
    <>
      <ViewerToolbar
        path={path}
        meta={truncated ? "Truncated" : undefined}
        actions={
          (isText || canReadFromWorkspace) && (
            <div className="toolbar-group">
              {isText && isMarkdown && (
                <ToolbarPrimitive.Button asChild>
                  <IconButton
                    label={mode === "preview" ? "View source" : "Preview"}
                    size="xs"
                    onClick={() => setMode((m) => (m === "preview" ? "code" : "preview"))}
                  >
                    {mode === "preview" ? <Codicon name="code" /> : <Codicon name="eye" />}
                  </IconButton>
                </ToolbarPrimitive.Button>
              )}
              {canReadFromWorkspace && (
                <ToolbarPrimitive.Button asChild>
                  <IconButton label="Reload" size="xs" disabled={loading} onClick={handleReload}>
                    <Codicon name="refresh" />
                  </IconButton>
                </ToolbarPrimitive.Button>
              )}
              {isText && (
                <ToolbarPrimitive.Button asChild>
                  <IconButton label={copied ? "Copied" : "Copy contents"} size="xs" disabled={!content} onClick={copy}>
                    {copied ? <Codicon name="check" /> : <Codicon name="copy" />}
                  </IconButton>
                </ToolbarPrimitive.Button>
              )}
            </div>
          )
        }
      />
      {error ? (
        <p className="empty">{error}</p>
      ) : !ready ? (
        LOADING
      ) : kind === "image" ? (
        <ImagePreview path={path} version={version + mediaReload} />
      ) : kind === "video" || kind === "audio" ? (
        <MediaPreview key={`${path}:${version}:${mediaReload}`} path={path} kind={kind} />
      ) : kind === "binary" ? (
        <div className="empty">
          <FileIcon name={basenameOfPath(path)} />
          <span>Binary file (.{fileExt(path)}) can't be shown as text</span>
        </div>
      ) : isMarkdown && mode === "preview" ? (
        <div className="doc">
          <Markdown>{content}</Markdown>
        </div>
      ) : (
        <SourceView key={path} path={path} content={content} />
      )}
    </>
  );
}
