import type { HTMLAttributes } from "react";
import { cx } from "../../lib/utils";

export type CodiconName =
  | "add"
  | "arrow-down"
  | "arrow-up"
  | "book"
  | "check"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "chip"
  | "chrome-close"
  | "chrome-maximize"
  | "chrome-minimize"
  | "chrome-restore"
  | "close"
  | "cloud"
  | "code"
  | "comment"
  | "copy"
  | "diff"
  | "download"
  | "ellipsis"
  | "extensions"
  | "eye"
  | "file-media"
  | "file-text"
  | "flame"
  | "folder"
  | "folder-opened"
  | "globe"
  | "go-to-file"
  | "graph"
  | "layout-sidebar-left"
  | "layout-sidebar-left-off"
  | "layout-sidebar-right"
  | "layout-sidebar-right-off"
  | "link-external"
  | "list-tree"
  | "loading"
  | "mic"
  | "new-folder"
  | "primitive-square"
  | "refresh"
  | "remove"
  | "screen-full"
  | "screen-normal"
  | "search"
  | "sign-out"
  | "table"
  | "terminal"
  | "trash"
  | "warning";

export interface CodiconProps extends HTMLAttributes<HTMLElement> {
  name: CodiconName;
  spin?: boolean;
}

export function Codicon({ name, spin, className, role, "aria-label": ariaLabel, ...rest }: CodiconProps) {
  return (
    <i
      {...rest}
      className={cx("codicon", `codicon-${name}`, spin && "codicon-modifier-spin", className)}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      role={role ?? (ariaLabel ? "img" : undefined)}
    />
  );
}
