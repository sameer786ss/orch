import { useState } from "react";
import { modelLogoUrl } from "@orch/api-client/core";
import { cx } from "../../lib/utils";

function ModelLogoImg({ src, className }: { src: string; className?: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) return null;

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      className={cx("img-icon model-logo", className)}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function ModelLogo({
  modelId,
  provider,
  className,
}: {
  modelId?: string | null;
  provider?: string | null;
  className?: string;
}) {
  const src = modelLogoUrl(modelId, provider);
  if (!src) return null;
  return <ModelLogoImg key={src} src={src} className={className} />;
}
