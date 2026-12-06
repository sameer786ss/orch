import { memo } from "react";
import { Avatar as AvatarPrimitive } from "radix-ui";

export const Avatar = memo(function Avatar({ src, fallback }: { src?: string | null; fallback: string }) {
  return (
    <AvatarPrimitive.Root className="avatar">
      {src ? <AvatarPrimitive.Image src={src} alt="" referrerPolicy="no-referrer" /> : null}
      <AvatarPrimitive.Fallback delayMs={0}>{fallback}</AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
});
