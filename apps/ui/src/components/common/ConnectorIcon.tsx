import type { ReactNode } from "react";
import { useConnectorsStore } from "../../lib/connectors";
import { BrandConnectorLogo, hasOfficialBrandLogo } from "./BrandIcons";

export function ConnectorIcon({
  id,
  iconUrl,
  fallback = null,
  className,
}: {
  id: string;
  iconUrl?: string | null;
  fallback?: ReactNode;
  className?: string;
}) {
  const storeIconUrl = useConnectorsStore((s) => s.connectors.find((c) => c.id === id)?.iconUrl);
  const src = iconUrl ?? storeIconUrl ?? null;

  if (hasOfficialBrandLogo(id)) {
    return <BrandConnectorLogo id={id} className={className} />;
  }

  if (!src) return <>{fallback}</>;

  return (
    <img
      src={src}
      alt=""
      className={className ? `img-icon ${className}` : "img-icon"}
      referrerPolicy="no-referrer"
    />
  );
}
