import { memo, useEffect, useMemo, useRef, useState } from "react";
import { basenameOfPath } from "@orch/protocol";
import { useVirtualizer } from "@tanstack/react-virtual";
import { highlightSourceTokens, languageForPath, type TokenSpan } from "../../lib/shiki";

const LINE_HEIGHT = 20;
const PAD = 12;

export const SourceView = memo(function SourceView({ path, content }: { path: string; content: string }) {
  "use no memo";
  const scrollRef = useRef<HTMLDivElement>(null);
  const plainLines = useMemo(() => content.split("\n"), [content]);
  const [tokenLines, setTokenLines] = useState<TokenSpan[][] | null>(null);
  const lang = useMemo(() => languageForPath(path), [path]);

  useEffect(() => {
    let cancelled = false;
    setTokenLines(null);
    if (!content || plainLines.length > 5000) return;
    void highlightSourceTokens(content, lang)
      .then((lines) => {
        if (!cancelled) setTokenLines(lines);
      })
      .catch(() => {
      });
    return () => {
      cancelled = true;
    };
  }, [content, lang, plainLines.length]);

  const count = tokenLines?.length ?? plainLines.length;

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 24,
    paddingStart: PAD,
    paddingEnd: PAD,
  });

  return (
    <div ref={scrollRef} className="source selectable" style={{ ["--gutter" as string]: String(count).length }}>
      <pre aria-label={`Source of ${basenameOfPath(path)}`} style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const spans = tokenLines?.[row.index];
          return (
            <div
              key={row.key}
              ref={virtualizer.measureElement}
              data-index={row.index}
              className="source-line"
              style={{ transform: `translate3d(0, ${row.start}px, 0)` }}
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
    </div>
  );
});
