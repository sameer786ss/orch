import { memo, useEffect, useMemo, useState } from "react";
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

const MAX_INLINE_LINES = 120;

type PreviewRow =
  | { kind: "hunk"; key: string; header: string }
  | { kind: "line"; key: string; line: DiffLine; tokenIndex: number };

function buildInlinePreview(doc: FileDiffDocument): {
  rows: PreviewRow[];
  codeLines: string[];
  totalLines: number;
  clipped: boolean;
} {
  const rows: PreviewRow[] = [];
  const codeLines: string[] = [];
  let totalLines = 0;
  let shownLines = 0;
  let clipped = false;

  for (let h = 0; h < doc.hunks.length; h++) {
    const hunk = doc.hunks[h];
    totalLines += hunk.lines.length;
    if (clipped) continue;
    rows.push({ kind: "hunk", key: `h-${h}`, header: hunk.header });
    for (let l = 0; l < hunk.lines.length; l++) {
      if (shownLines >= MAX_INLINE_LINES) {
        clipped = true;
        break;
      }
      const line = hunk.lines[l];
      const tokenIndex = codeLines.length;
      codeLines.push(line.text);
      rows.push({ kind: "line", key: `l-${h}-${l}`, line, tokenIndex });
      shownLines += 1;
    }
  }

  return { rows, codeLines, totalLines, clipped };
}

export const InlineDiffCard = memo(function InlineDiffCard({ summary }: { summary: ToolDiffSummary }) {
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

  const preview = useMemo(() => (doc ? buildInlinePreview(doc) : null), [doc]);
  const lang = useMemo(() => languageForPath(summary.path), [summary.path]);

  useEffect(() => {
    let cancelled = false;
    setTokens(null);
    if (!preview || preview.codeLines.length === 0) return;
    void highlightSourceTokens(preview.codeLines.join("\n"), lang)
      .then((lines) => {
        if (!cancelled) setTokens(lines);
      })
      .catch(() => {
      });
    return () => {
      cancelled = true;
    };
  }, [preview, lang]);

  const patchText = useMemo(() => (doc ? formatUnifiedPatch(doc) : ""), [doc]);
  const { copied, copy } = useCopy(patchText, 1500);
  const gutterChars = useMemo(() => {
    if (!doc) return 2;
    let maxLine = 1;
    for (const hunk of doc.hunks) {
      maxLine = Math.max(maxLine, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines);
    }
    return Math.max(2, String(maxLine).length);
  }, [doc]);

  return (
    <div className="inline-diff" data-change={summary.changeKind}>
      <div className="inline-diff-head">
        <span className="diff-badge" data-change={summary.changeKind}>
          {diffChangeLabel(summary.changeKind)}
        </span>
        <span className="inline-diff-path" title={summary.path}>
          {summary.path}
        </span>
        <span className="inline-diff-stats">
          {summary.addedLines > 0 && <span className="chip-add">+{summary.addedLines}</span>}
          {summary.removedLines > 0 && <span className="chip-del">-{summary.removedLines}</span>}
        </span>
        <span className="inline-diff-spacer" />
        <div className="toolbar-group">
          <IconButton
            label={copied ? "Copied patch" : "Copy patch"}
            size="xs"
            disabled={!patchText}
            onClick={copy}
          >
            {copied ? <Codicon name="check" /> : <Codicon name="copy" />}
          </IconButton>
          <IconButton
            label="Open full diff"
            size="xs"
            onClick={() => useArtifactsStore.getState().openDiff(summary)}
          >
            <Codicon name="screen-full" />
          </IconButton>
        </div>
      </div>

      {error ? (
        <div className="inline-diff-state">
          <span>{error}</span>
          <Button variant="subtle" size="xs" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      ) : !doc || !preview ? (
        <div className="inline-diff-state">
          <span className="spinner" />
          <span>Loading diff…</span>
        </div>
      ) : (
        <>
          {doc.truncated && (
            <div className="diff-banner">
              Diff payload truncated for size; line totals reflect the full edit.
            </div>
          )}
          <div
            className="inline-diff-body selectable"
            style={{ ["--diff-gutter" as string]: gutterChars }}
          >
            {preview.rows.map((row) => {
              if (row.kind === "hunk") {
                return (
                  <div key={row.key} className="diff-hunk">
                    {row.header}
                  </div>
                );
              }
              const spans = tokens?.[row.tokenIndex];
              const sign = row.line.kind === "add" ? "+" : row.line.kind === "remove" ? "-" : " ";
              return (
                <div key={row.key} className="diff-row" data-kind={row.line.kind}>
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
                    {spans
                      ? spans.length
                        ? spans.map((s, idx) => (
                            <span key={idx} style={s.color ? { color: s.color } : undefined}>
                              {s.content}
                            </span>
                          ))
                        : "\n"
                      : row.line.text || "\n"}
                  </code>
                </div>
              );
            })}
          </div>
          {(preview.clipped || doc.truncated) && (
            <button
              type="button"
              className="inline-diff-more"
              onClick={() => useArtifactsStore.getState().openDiff(summary)}
            >
              <Codicon name="diff" />
              <span>
                {preview.clipped
                  ? `Open full diff (${preview.totalLines} lines)`
                  : "Open full diff in panel"}
              </span>
            </button>
          )}
        </>
      )}
    </div>
  );
});
