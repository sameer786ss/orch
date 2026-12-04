import type { ComponentProps, ReactNode } from "react";
import * as Primitive from "@radix-ui/react-dropdown-menu";
import { OverlayPresence } from "./overlay";

export function Menu(props: ComponentProps<typeof Primitive.Root>) {
  return <Primitive.Root modal={false} {...props} />;
}
export const MenuTrigger = Primitive.Trigger;

const cls = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base);

export function MenuContent({
  className,
  children,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        className={cls("menu", className)}
        sideOffset={sideOffset}
        collisionPadding={8}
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
    <Primitive.Item className={cls("row", className)} data-selected={selected || undefined} {...props}>
      {children}
    </Primitive.Item>
  );
}

export function MenuControl({ className, children, ...props }: ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item className={cls("menu-control", className)} onSelect={(e) => e.preventDefault()} {...props}>
      {children}
    </Primitive.Item>
  );
}

export function MenuSeparator() {
  return <Primitive.Separator className="menu-sep" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <Primitive.Label className="menu-label">{children}</Primitive.Label>;
}
