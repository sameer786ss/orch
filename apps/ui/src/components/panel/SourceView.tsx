import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { basenameOfPath } from "@orch/api-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { highlightSourceTokens, languageForPath, type TokenSpan } from "../../lib/shiki";

const LINE_HEIGHT = 20;
const PAD = 12;

function VirtualSourceLines({
  path,
  plainLines,
  tokenLines,
  scrollRef,
}: {
  path: string;
  plainLines: string[];
  tokenLines: TokenSpan[][] | null;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  "use no memo";
  const count = tokenLines?.length ?? plainLines.length;

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 24,
    paddingStart: PAD,
    paddingEnd: PAD,
    directDomUpdates: true,
  });

  return (
    <pre ref={virtualizer.containerRef} aria-label={`Source of ${basenameOfPath(path)}`}>
      {virtualizer.getVirtualItems().map((row) => {
        const spans = tokenLines?.[row.index];
        return (
          <div
            key={row.key}
            ref={virtualizer.measureElement}
            data-index={row.index}
            className="source-line"
          >
            <span className="source-ln" aria-hidden="true">
              {row.index + 1}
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
                : plainLines[row.index] || "\n"}
            </code>
          </div>
        );
      })}
    </pre>
  );
}

export function SourceView({ path, content }: { path: string; content: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const plainLines = useMemo(() => content.split("\n"), [content]);
  const [tokenLines, setTokenLines] = useState<TokenSpan[][] | null>(null);
  const lang = languageForPath(path);

  useEffect(() => {
    let cancelled = false;
    setTokenLines(null);
    if (!content || plainLines.length > 5000) return;
    void highlightSourceTokens(content, lang)
      .then((lines) => {
        if (!cancelled) setTokenLines(lines);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [content, lang, plainLines.length]);

  const count = tokenLines?.length ?? plainLines.length;

  return (
    <div ref={scrollRef} className="source selectable" style={{ ["--gutter" as string]: String(count).length }}>
      <VirtualSourceLines path={path} plainLines={plainLines} tokenLines={tokenLines} scrollRef={scrollRef} />
    </div>
  );
}
