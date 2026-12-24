import { useState } from "react";
import { basenameOfPath, classifyViewerKind, fileExt, type ViewerKind } from "@orch/api-client";
import { useArtifactsStore } from "../../lib/artifacts";
import { useFileContentQuery } from "../../lib/files";
import { useWorkspaceImageUrl, useWorkspaceMediaUrl } from "../../lib/images";
import { queryClient, queryKeys } from "../../lib/queryClient";
import { errorMessage } from "../../lib/transport";
import { useCopy } from "../../lib/utils";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { Markdown } from "../chat/Markdown";
import { FileIcon } from "../common/FileIcon";
import { Icon } from "../ui/Icon";
import { CenterSpinner } from "../ui/Shimmer";
import { SourceView } from "./SourceView";
import { ToolbarAction, ViewerToolbar } from "./viewers/ViewerToolbar";

const MIMES = {
  video: { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", avi: "video/x-msvideo", mkv: "video/x-matroska", m4v: "video/mp4" },
  audio: { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", aac: "audio/aac", m4a: "audio/mp4", opus: "audio/opus" },
} as const;

function mimeFor(kind: "video" | "audio", path: string): string {
  const table: Record<string, string> = MIMES[kind];
  return table[fileExt(path)] ?? (kind === "video" ? "video/mp4" : "audio/mpeg");
}

function ImageContent({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="empty">Failed to load image</p>;
  return <img src={src} alt={alt} draggable={false} onError={() => setFailed(true)} />;
}

function ImagePreview({ path, version }: { path: string; version: number }) {
  const src = useWorkspaceImageUrl(path, version);
  return (
    <div className="media-view">
      {src ? <ImageContent key={src} src={src} alt={basenameOfPath(path)} /> : <CenterSpinner label="Loading image" />}
    </div>
  );
}

function MediaPreview({ path, kind, version }: { path: string; kind: "video" | "audio"; version: number }) {
  const mime = mimeFor(kind, path);
  const blobSrc = useWorkspaceMediaUrl(path, version, mime);

  return (
    <div className="media-view" data-kind={kind}>
      {!blobSrc ? (
        <CenterSpinner label={`Loading ${kind}`} />
      ) : kind === "video" ? (
        <video src={blobSrc} controls />
      ) : (
        <audio src={blobSrc} controls />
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
                <ToolbarAction
                  label={mode === "preview" ? "View source" : "Preview"}
                  onClick={() => setMode((m) => (m === "preview" ? "code" : "preview"))}
                >
                  {mode === "preview" ? <Icon name="code" /> : <Icon name="eye" />}
                </ToolbarAction>
              )}
              {canReadFromWorkspace && (
                <ToolbarAction label="Reload" disabled={loading} onClick={handleReload}>
                  <Icon name="refresh" />
                </ToolbarAction>
              )}
              {isText && (
                <ToolbarAction label={copied ? "Copied" : "Copy contents"} disabled={!content} onClick={copy}>
                  {copied ? <Icon name="check" /> : <Icon name="copy" />}
                </ToolbarAction>
              )}
            </div>
          )
        }
      />
      {error ? (
        <p className="empty">{error}</p>
      ) : !ready ? (
        <CenterSpinner label="Loading file" />
      ) : kind === "image" ? (
        <ImagePreview path={path} version={version + mediaReload} />
      ) : kind === "video" || kind === "audio" ? (
        <MediaPreview path={path} kind={kind} version={version + mediaReload} />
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
