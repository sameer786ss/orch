import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DiffLine, FileDiffDocument, ToolDiffSummary } from "@orch/api-client";
import { useArtifactsStore } from "../../lib/artifacts";
import {
  diffChangeLabel,
  fetchDiffDocument,
  formatUnifiedPatch,
  peekDiffDocument,
} from "../../lib/diffs";
import { highlightSourceTokens, languageForPath, type TokenSpan } from "../../lib/shiki";
import { errorMessage } from "../../lib/transport";
import { useCopy } from "../../lib/utils";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Crumbs } from "./Crumbs";

type UnifiedRow =
  | { kind: "hunk"; key: string; header: string }
  | { kind: "line"; key: string; line: DiffLine; tokenIndex: number };

interface IndexedDiff {
  rows: UnifiedRow[];
  codeLines: string[];
  gutterChars: number;
}

function buildIndexedDiff(doc: FileDiffDocument): IndexedDiff {
  const rows: UnifiedRow[] = [];
  const codeLines: string[] = [];
  let maxLine = 1;

  for (let h = 0; h < doc.hunks.length; h++) {
    const hunk = doc.hunks[h];
    maxLine = Math.max(maxLine, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines);
    rows.push({ kind: "hunk", key: `uh-${h}`, header: hunk.header });

    for (let l = 0; l < hunk.lines.length; l++) {
      const line = hunk.lines[l];
      const tokenIndex = codeLines.length;
      codeLines.push(line.text);
      rows.push({ kind: "line", key: `ul-${h}-${l}`, line, tokenIndex });
    }
  }

  return {
    rows,
    codeLines,
    gutterChars: Math.max(2, String(maxLine).length),
  };
}

function renderCode(spans: TokenSpan[] | undefined, fallback: string) {
  if (!spans) return fallback || "\n";
  if (spans.length === 0) return "\n";
  return spans.map((s, idx) => (
    <span key={idx} style={s.color ? { color: s.color } : undefined}>
      {s.content}
    </span>
  ));
}

const LINE_HEIGHT = 20;
const PAD = 8;

export const DiffView = memo(function DiffView({ summary }: { summary: ToolDiffSummary }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<FileDiffDocument | null>(() => peekDiffDocument(summary.blobId));
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tokens, setTokens] = useState<TokenSpan[][] | null>(null);

  useEffect(() => {
    const cached = peekDiffDocument(summary.blobId);
    if (cached) {
      setDoc(cached);
      setError(null);
      return;
    }
    let cancelled = false;
    setDoc(null);
    setError(null);
    void fetchDiffDocument(summary.blobId).then(
      (loaded) => {
        if (!cancelled) setDoc(loaded);
      },
      (err) => {
        if (!cancelled) setError(errorMessage(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [summary.blobId, attempt]);

  const indexed = useMemo(() => (doc ? buildIndexedDiff(doc) : null), [doc]);
  const lang = useMemo(() => languageForPath(summary.path), [summary.path]);

  useEffect(() => {
    let cancelled = false;
    setTokens(null);
    if (!indexed || indexed.codeLines.length === 0 || indexed.codeLines.length > 5000) return;
    void highlightSourceTokens(indexed.codeLines.join("\n"), lang)
      .then((lines) => {
        if (!cancelled) setTokens(lines);
      })
      .catch(() => {
      });
    return () => {
      cancelled = true;
    };
  }, [indexed, lang]);

  const patchText = useMemo(() => (doc ? formatUnifiedPatch(doc) : ""), [doc]);
  const { copied, copy } = useCopy(patchText, 1500);

  const virtualizer = useVirtualizer({
    count: indexed?.rows.length ?? 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 24,
    paddingStart: PAD,
    paddingEnd: PAD,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [doc, virtualizer]);

  return (
    <>
      <div className="toolbar">
        <Crumbs path={summary.path} />
        <span className="diff-badge" data-change={summary.changeKind}>
          {diffChangeLabel(summary.changeKind)}
        </span>
        <span className="toolbar-meta">
          {summary.addedLines > 0 && <span className="chip-add">+{summary.addedLines}</span>}
          {summary.addedLines > 0 && summary.removedLines > 0 && " "}
          {summary.removedLines > 0 && <span className="chip-del">-{summary.removedLines}</span>}
        </span>
        {doc?.truncated && <span className="badge">Truncated</span>}
        <div className="toolbar-group">
          <IconButton
            label={copied ? "Copied patch" : "Copy patch"}
            size="xs"
            disabled={!patchText}
            onClick={copy}
          >
            {copied ? <Codicon name="check" /> : <Codicon name="copy" />}
          </IconButton>
          {summary.changeKind !== "deleted" && (
            <IconButton
              label="Open file"
              size="xs"
              onClick={() => useArtifactsStore.getState().openFile(summary.path)}
            >
              <Codicon name="go-to-file" />
            </IconButton>
          )}
        </div>
      </div>

      {error ? (
        <div className="center">
          <div className="fatal" role="alert">
            <p>{error}</p>
            <Button variant="subtle" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </Button>
          </div>
        </div>
      ) : !doc || !indexed ? (
        <div className="center">
          <span className="spinner" />
        </div>
      ) : (
        <>
          {doc.truncated && (
            <div className="diff-banner">
              Diff payload truncated for size; line totals reflect the full edit.
            </div>
          )}
          <div
            ref={scrollRef}
            className="diff-view selectable"
            style={{ ["--diff-gutter" as string]: indexed.gutterChars }}
          >
            <div className="diff-canvas" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((vrow) => {
                const row = indexed.rows[vrow.index];
                if (row.kind === "hunk") {
                  return (
                    <div
                      key={vrow.key}
                      ref={virtualizer.measureElement}
                      data-index={vrow.index}
                      className="diff-hunk diff-vrow"
                      style={{ transform: `translate3d(0, ${vrow.start}px, 0)` }}
                    >
                      {row.header}
                    </div>
                  );
                }
                const sign = row.line.kind === "add" ? "+" : row.line.kind === "remove" ? "-" : " ";
                return (
                  <div
                    key={vrow.key}
                    ref={virtualizer.measureElement}
                    data-index={vrow.index}
                    className="diff-row diff-vrow"
                    data-kind={row.line.kind}
                    style={{ transform: `translate3d(0, ${vrow.start}px, 0)` }}
                  >
                    <span className="diff-ln" aria-hidden="true">
                      {row.line.oldLine ?? ""}
                    </span>
                    <span className="diff-ln" aria-hidden="true">
                      {row.line.newLine ?? ""}
                    </span>
                    <span className="diff-sign" aria-hidden="true">
                      {sign}
                    </span>
                    <code className="diff-code">
                      {renderCode(tokens?.[row.tokenIndex], row.line.text)}
                    </code>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </>
  );
});
