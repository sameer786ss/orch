import type { ReactNode } from "react";
import { useConnectorsStore } from "../../lib/connectors";
import { BrandConnectorLogo, hasOfficialBrandLogo } from "./BrandIcons";

export function ConnectorIcon({
  id,
  logo,
  fallback = null,
  className,
}: {
  id: string;
  logo?: string | null;
  fallback?: ReactNode;
  className?: string;
}) {
  const storeLogo = useConnectorsStore((s) => s.connectors.find((c) => c.slug === id)?.logo);
  const src = logo ?? storeLogo ?? null;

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
