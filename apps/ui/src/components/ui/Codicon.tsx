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
  | "close"
  | "code"
  | "comment"
  | "copy"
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
  | "layout-sidebar-left"
  | "layout-sidebar-left-off"
  | "layout-sidebar-right"
  | "layout-sidebar-right-off"
  | "link-external"
  | "list-tree"
  | "mic"
  | "primitive-square"
  | "refresh"
  | "remove"
  | "screen-full"
  | "screen-normal"
  | "search"
  | "sign-out"
  | "terminal"
  | "trash"
  | "warning";

export interface CodiconProps extends HTMLAttributes<HTMLElement> {
  name: CodiconName;
}

export function Codicon({ name, className, role, "aria-label": ariaLabel, ...rest }: CodiconProps) {
  return (
    <i
      {...rest}
      className={cx("codicon", `codicon-${name}`, className)}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      role={role ?? (ariaLabel ? "img" : undefined)}
    />
  );
}
