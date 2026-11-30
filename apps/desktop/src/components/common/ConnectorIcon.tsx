import type { ReactNode } from "react";
import { useConnectorsStore } from "../../lib/connectors";

export function ConnectorIcon({
  id,
  iconUrl,
  fallback = null,
}: {
  id: string;
  iconUrl?: string | null;
  fallback?: ReactNode;
}) {
  const storeIconUrl = useConnectorsStore((s) => s.connectors.find((c) => c.id === id)?.iconUrl);
  const src = iconUrl ?? storeIconUrl ?? null;

  if (!src) return <>{fallback}</>;

  return <img src={src} alt="" className="file-icon" referrerPolicy="no-referrer" />;
}
