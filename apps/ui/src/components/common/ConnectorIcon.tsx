import { useState, type ReactNode } from "react";
import { useConnectorsQuery } from "../../lib/connectors";
import { cx } from "../../lib/utils";

function ConnectorImg({
  src,
  fallback,
  className,
}: {
  src: string;
  fallback: ReactNode;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) return <>{fallback}</>;

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      className={cx("img-icon", className)}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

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
  const { data: connectors = [] } = useConnectorsQuery({ enabled: logo === undefined });
  const src = logo !== undefined ? logo : (connectors.find((c) => c.slug === id)?.logo ?? null);
  if (!src) return <>{fallback}</>;
  return <ConnectorImg key={src} src={src} fallback={fallback} className={className} />;
}
