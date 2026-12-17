import { useEffect, useState, type ReactNode } from "react";
import { useConnectorsQuery } from "../../lib/connectors";
import { cx } from "../../lib/utils";

function ConnectorImg({
  src,
  fallback,
  className,
}: {
  src: string | null;
  fallback: ReactNode;
  className?: string;
}) {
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
      className={cx("img-icon", className)}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function StoreConnectorIcon({
  id,
  fallback,
  className,
}: {
  id: string;
  fallback: ReactNode;
  className?: string;
}) {
  const { data: connectors = [] } = useConnectorsQuery();
  const src = connectors.find((c) => c.slug === id)?.logo ?? null;
  return <ConnectorImg src={src} fallback={fallback} className={className} />;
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
  if (logo !== undefined) {
    return <ConnectorImg src={logo} fallback={fallback} className={className} />;
  }
  return <StoreConnectorIcon id={id} fallback={fallback} className={className} />;
}
