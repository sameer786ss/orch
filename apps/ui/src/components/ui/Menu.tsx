import type { ComponentProps, ReactNode } from "react";
import { DropdownMenu as Primitive } from "radix-ui";
import { cx } from "../../lib/utils";
import { Codicon } from "./Codicon";
import { OverlayPresence } from "./overlay";

export function Menu(props: ComponentProps<typeof Primitive.Root>) {
  return <Primitive.Root modal={false} {...props} />;
}
export const MenuTrigger = Primitive.Trigger;

export function MenuContent({
  className,
  children,
  sideOffset = 8,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        className={cx("menu", className)}
        sideOffset={sideOffset}
        collisionPadding={10}
        onCloseAutoFocus={(e) => e.preventDefault()}
        {...props}
      >
        <OverlayPresence />
        {children}
      </Primitive.Content>
    </Primitive.Portal>
  );
}

export function MenuItem({
  className,
  selected,
  children,
  ...props
}: ComponentProps<typeof Primitive.Item> & { selected?: boolean }) {
  return (
    <Primitive.Item className={cx("row", className)} data-selected={selected || undefined} {...props}>
      {children}
      {selected && (
        <span className="row-end" aria-hidden="true">
          <Codicon name="check" />
        </span>
      )}
    </Primitive.Item>
  );
}

export function MenuSeparator() {
  return <Primitive.Separator className="menu-sep" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <Primitive.Label className="menu-label">{children}</Primitive.Label>;
}
