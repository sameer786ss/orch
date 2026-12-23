import type { ComponentProps } from "react";
import { DropdownMenu as Primitive } from "radix-ui";
import { cx } from "../../lib/utils";

export function Menu(props: ComponentProps<typeof Primitive.Root>) {
  return <Primitive.Root modal={false} {...props} />;
}

export const MenuTrigger = Primitive.Trigger;
export const MenuRadioGroup = Primitive.RadioGroup;

export function MenuContent({
  className,
  children,
  sideOffset = 6,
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
    </Primitive.Item>
  );
}

export function MenuRadioItem({
  className,
  selected,
  children,
  ...props
}: ComponentProps<typeof Primitive.RadioItem> & { selected?: boolean }) {
  return (
    <Primitive.RadioItem className={cx("row", className)} data-selected={selected || undefined} {...props}>
      {children}
    </Primitive.RadioItem>
  );
}

export function MenuSeparator() {
  return <Primitive.Separator className="menu-sep" />;
}
