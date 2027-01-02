import { useState } from "react";
import type { ViewerKind } from "@orch/api-client";
import { basenameOfPath, classifyViewerKind, fileExt, resolveFileMime } from "@orch/api-client/core";
import { useArtifactsStore } from "../../lib/artifacts";
import { useFileContentQuery, useFileDiffQuery } from "../../lib/files";
import { useWorkspaceImageUrl, useWorkspaceMediaUrl } from "../../lib/images";
import { queryClient, queryKeys } from "../../lib/queryClient";
import { useChatStore } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { useCopy } from "../../lib/utils";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { Markdown } from "../chat/Markdown";
import { FileIcon } from "../common/FileIcon";
import { Icon } from "../ui/Icon";
import { CenterSpinner } from "../ui/Shimmer";
import { InlineDiffView } from "./InlineDiffView";
import { SourceView } from "./SourceView";
import { ToolbarAction, ViewerToolbar } from "./viewers/ViewerToolbar";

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
  const mime = resolveFileMime(path);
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

type FileViewMode = "diff" | "preview" | "code";

export function FileViewer({ path }: { path: string }) {
  const { workspacePath } = useCurrentWorkspace();
  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const version = useArtifactsStore((s) => (path ? s.fileVersions[path] ?? 0 : 0));
  const preferredDiff = useArtifactsStore((s) => (path ? s.preferredDiff[path] : undefined));
  const [modeState, setModeState] = useState<{ key: string; mode: FileViewMode } | null>(null);
  const [mediaReload, setMediaReload] = useState(0);

  const canReadFromWorkspace = isWorkspaceRelativePath(path);
  const preKind = classifyViewerKind(path);
  const isTextPreKind = preKind === "text" || preKind === "markdown";
  const contentQuery = useFileContentQuery(path, canReadFromWorkspace && isTextPreKind);
  const diffQuery = useFileDiffQuery(
    currentThreadId,
    path,
    canReadFromWorkspace && isTextPreKind && Boolean(currentThreadId),
  );

  const kind: ViewerKind | undefined = !canReadFromWorkspace
    ? undefined
    : isTextPreKind
      ? contentQuery.data
        ? (contentQuery.data.viewerKind ?? preKind)
        : undefined
      : preKind;

  const content = isTextPreKind ? (contentQuery.data?.content ?? "") : "";
  const truncated = Boolean(contentQuery.data?.truncated);
  const loading = canReadFromWorkspace && isTextPreKind && (contentQuery.isFetching || diffQuery.isFetching);
  const error = !canReadFromWorkspace
    ? "File path is outside the active workspace."
    : isTextPreKind && contentQuery.error
      ? errorMessage(contentQuery.error)
      : null;

  const diff = diffQuery.data ?? null;
  const hasDiff = Boolean(diff && diff.lines.length > 0);
  const { copied, copy } = useCopy(content);
  const isMarkdown = kind === "markdown";
  const isText = isTextPreKind && (!kind || kind === "text" || isMarkdown);
  const ready = isTextPreKind ? Boolean(contentQuery.data) || hasDiff : canReadFromWorkspace;

  const modeKey = `${currentThreadId ?? ""}:${path}`;
  const defaultMode: FileViewMode =
    hasDiff && preferredDiff !== false ? "diff" : isMarkdown ? "preview" : "code";
  const rawMode = modeState?.key === modeKey ? modeState.mode : defaultMode;
  const mode: FileViewMode = rawMode === "diff" && !hasDiff ? (isMarkdown ? "preview" : "code") : rawMode;
  const setMode = (next: FileViewMode) => setModeState({ key: modeKey, mode: next });

  const handleReload = () => {
    if (isTextPreKind) {
      void contentQuery.refetch();
      if (currentThreadId) void diffQuery.refetch();
      return;
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.fileBinary(workspacePath, path) });
    setMediaReload((n) => n + 1);
  };

  const diffMeta =
    hasDiff && diff ? (
      <span className="diff-stats">
        {diff.linesAdded > 0 && <span className="chip-add">+{diff.linesAdded}</span>}
        {diff.linesRemoved > 0 && <span className="chip-del">-{diff.linesRemoved}</span>}
      </span>
    ) : null;

  return (
    <>
      <ViewerToolbar
        path={path}
        meta={
          diffMeta || truncated ? (
            <>
              {diffMeta}
              {truncated && <span>{diffMeta ? " · Truncated" : "Truncated"}</span>}
            </>
          ) : undefined
        }
        actions={
          (isText || canReadFromWorkspace) && (
            <>
              {isText && hasDiff && (
                <div className="toolbar-seg" role="group" aria-label="View mode">
                  <button
                    type="button"
                    className="toolbar-seg-btn"
                    data-active={mode === "diff" || undefined}
                    onClick={() => setMode("diff")}
                  >
                    Diff
                  </button>
                  {isMarkdown && (
                    <button
                      type="button"
                      className="toolbar-seg-btn"
                      data-active={mode === "preview" || undefined}
                      onClick={() => setMode("preview")}
                    >
                      Preview
                    </button>
                  )}
                  <button
                    type="button"
                    className="toolbar-seg-btn"
                    data-active={mode === "code" || undefined}
                    onClick={() => setMode("code")}
                  >
                    Source
                  </button>
                </div>
              )}
              <div className="toolbar-group">
                {isText && isMarkdown && !hasDiff && (
                  <ToolbarAction
                    label={mode === "preview" ? "View source" : "Preview"}
                    onClick={() => setMode(mode === "preview" ? "code" : "preview")}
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
            </>
          )
        }
      />
      {error && !hasDiff ? (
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
      ) : mode === "diff" && hasDiff && diff ? (
        <InlineDiffView key={`${path}:${currentThreadId ?? ""}`} path={path} lines={diff.lines} />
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
