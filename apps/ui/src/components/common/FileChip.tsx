import type { SyntheticEvent } from "react";
import { basenameOfPath } from "@orch/api-client/core";
import { useArtifactsStore } from "../../lib/artifacts";
import { FileIcon } from "./FileIcon";

interface FileChipProps {
  path: string;
  name?: string;
  lineRange?: string;
  added?: number;
  removed?: number;
  interactive?: boolean;
}

function formatLineRange(raw?: string): string | null {
  const clean = raw?.trim();
  if (!clean) return null;
  if (clean.startsWith("#")) return clean;
  if (/^l\d/i.test(clean)) return `#L${clean.slice(1)}`;
  return `#L${clean}`;
}

export function FileChip({
  path,
  name,
  lineRange,
  added,
  removed,
  interactive = true,
}: FileChipProps) {
  const filename = name || basenameOfPath(path) || path;
  const formattedRange = formatLineRange(lineRange);
  const clickable = interactive && Boolean(path);

  const hasDiffStats = Boolean(added) || Boolean(removed);

  const activate = (event: SyntheticEvent) => {
    event.stopPropagation();
    useArtifactsStore.getState().openFile(path, hasDiffStats ? { preferDiff: true } : undefined);
  };

  const inner = (
    <>
      <FileIcon name={filename} />
      <span className="chip-name">{filename}</span>
      {formattedRange && <span className="chip-meta">{formattedRange}</span>}
      {Boolean(added) && <span className="chip-add">+{added}</span>}
      {Boolean(removed) && <span className="chip-del">-{removed}</span>}
    </>
  );

  if (!clickable) {
    return (
      <span className="chip" title={path || filename}>
        {inner}
      </span>
    );
  }

  return (
    <button type="button" className="chip" title={path} onClick={activate}>
      {inner}
    </button>
  );
}
