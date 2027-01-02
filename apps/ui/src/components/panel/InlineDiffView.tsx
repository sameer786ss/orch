import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { FileDiffLineDto } from "@orch/api-client";
import { basenameOfPath } from "@orch/api-client/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { highlightSourceTokens, languageForPath, type TokenSpan } from "../../lib/shiki";

const LINE_HEIGHT = 20;
const PAD = 12;

function VirtualDiffLines({
  path,
  lines,
  oldTokens,
  newTokens,
  scrollRef,
}: {
  path: string;
  lines: FileDiffLineDto[];
  oldTokens: TokenSpan[][] | null;
  newTokens: TokenSpan[][] | null;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  "use no memo";

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 24,
    paddingStart: PAD,
    paddingEnd: PAD,
    directDomUpdates: true,
  });

  return (
    <pre ref={virtualizer.containerRef} aria-label={`Inline diff of ${basenameOfPath(path)}`}>
      {virtualizer.getVirtualItems().map((row) => {
        const line = lines[row.index];
        if (!line) return null;
        const spans =
          line.kind === "removed"
            ? (line.oldLine != null ? oldTokens?.[line.oldLine - 1] : undefined)
            : (line.newLine != null ? newTokens?.[line.newLine - 1] : undefined);
        const lineNum = line.kind === "removed" ? line.oldLine : (line.newLine ?? line.oldLine);
        const sigil = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";

        return (
          <div
            key={row.key}
            ref={virtualizer.measureElement}
            data-index={row.index}
            className="source-line diff-line"
            data-kind={line.kind}
          >
            <span className="diff-gutter" aria-hidden="true">
              <span className="diff-ln">{lineNum ?? ""}</span>
              <span className="diff-sigil">{sigil}</span>
            </span>
            <code className="source-code">
              {spans
                ? spans.length
                  ? spans.map((s, idx) => (
                      <span key={idx} style={s.color ? { color: s.color } : undefined}>
                        {s.content}
                      </span>
                    ))
                  : "\n"
                : line.content || "\n"}
            </code>
          </div>
        );
      })}
    </pre>
  );
}

export function InlineDiffView({
  path,
  lines,
}: {
  path: string;
  lines: FileDiffLineDto[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [oldTokens, setOldTokens] = useState<TokenSpan[][] | null>(null);
  const [newTokens, setNewTokens] = useState<TokenSpan[][] | null>(null);
  const lang = languageForPath(path);

  const { oldSource, newSource, maxLineDigits } = useMemo(() => {
    const oldArr: string[] = [];
    const newArr: string[] = [];
    let maxLine = 1;
    for (const line of lines) {
      if (line.oldLine != null) {
        oldArr[line.oldLine - 1] = line.content;
        if (line.oldLine > maxLine) maxLine = line.oldLine;
      }
      if (line.newLine != null) {
        newArr[line.newLine - 1] = line.content;
        if (line.newLine > maxLine) maxLine = line.newLine;
      }
    }
    return {
      oldSource: oldArr.join("\n"),
      newSource: newArr.join("\n"),
      maxLineDigits: String(maxLine).length,
    };
  }, [lines]);

  useEffect(() => {
    let cancelled = false;
    setOldTokens(null);
    setNewTokens(null);
    if (lines.length === 0 || lines.length > 6000) return;
    void Promise.all([
      oldSource ? highlightSourceTokens(oldSource, lang) : Promise.resolve(null),
      newSource ? highlightSourceTokens(newSource, lang) : Promise.resolve(null),
    ])
      .then(([oldRes, newRes]) => {
        if (cancelled) return;
        setOldTokens(oldRes);
        setNewTokens(newRes);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lines.length, oldSource, newSource, lang]);

  return (
    <div
      ref={scrollRef}
      className="source diff-view selectable"
      style={{ ["--gutter" as string]: String(maxLineDigits) }}
    >
      <VirtualDiffLines
        path={path}
        lines={lines}
        oldTokens={oldTokens}
        newTokens={newTokens}
        scrollRef={scrollRef}
      />
    </div>
  );
}
