import { Fragment } from "react";
import { splitPathParts } from "../../lib/utils";
import { useCurrentWorkspace } from "../../lib/projects";
import { FileIcon } from "../common/FileIcon";
import { Codicon } from "../ui/Codicon";

export function Crumbs({ path }: { path: string }) {
  const { current } = useCurrentWorkspace();
  const project = current?.name;
  const parts = splitPathParts(path);
  const trail = project ? [project, ...parts] : parts;

  return (
    <div className="crumbs" title={path}>
      {trail.map((part, i) => {
        const last = i === trail.length - 1;
        return (
          <Fragment key={`${part}-${i}`}>
            {i > 0 && <Codicon name="chevron-right" />}
            <span>
              {last && <FileIcon name={part} />}
              {part}
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}
