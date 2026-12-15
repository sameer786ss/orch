import { useEffect, useState, type ReactNode } from "react";
import { useConnectorsQuery } from "../../lib/connectors";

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
  const { data: connectors = [] } = useConnectorsQuery({ enabled: !logo });
  const storeLogo = connectors.find((c) => c.slug === id)?.logo;
  const src = logo ?? storeLogo ?? null;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) return <>{fallback}</>;

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      className={className ? `img-icon ${className}` : "img-icon"}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
