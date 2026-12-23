import { Fragment } from "react";
import { splitPathParts } from "../../lib/utils";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { FileIcon } from "../common/FileIcon";
import { Icon } from "../ui/Icon";

export function Crumbs({ path }: { path: string }) {
  const { label: project } = useCurrentWorkspace();
  const parts = splitPathParts(path);
  const trail = project ? [project, ...parts] : parts;

  return (
    <div className="crumbs" title={path}>
      {trail.map((part, i) => {
        const last = i === trail.length - 1;
        return (
          <Fragment key={`${part}-${i}`}>
            {i > 0 && <Icon name="chev-r" />}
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
