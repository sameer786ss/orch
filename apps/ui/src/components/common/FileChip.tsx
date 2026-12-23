import { memo, type SyntheticEvent } from "react";
import { basenameOfPath } from "@orch/protocol";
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

export const FileChip = memo(function FileChip({
  path,
  name,
  lineRange,
  added,
  removed,
  interactive = true,
}: FileChipProps) {
  const filename = name || basenameOfPath(path) || path;
  const clickable = interactive && Boolean(path);

  const activate = (event: SyntheticEvent) => {
    event.stopPropagation();
    useArtifactsStore.getState().openFile(path);
  };

  const inner = (
    <>
      <FileIcon name={filename} />
      <span className="chip-name">{filename}</span>
      {lineRange && <span className="chip-meta">{lineRange}</span>}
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
});
