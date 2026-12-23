import { useState } from "react";

function AvatarImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export function Avatar({ src, fallback }: { src?: string | null; fallback: string }) {
  return (
    <span className="avatar">
      {src ? <AvatarImage key={src} src={src} /> : null}
      <span aria-hidden="true">{fallback}</span>
    </span>
  );
}
