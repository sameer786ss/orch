import { memo } from "react";
import { useBlobImageUrl, useWorkspaceImageUrl } from "../../lib/images";
import { native } from "../../lib/native";
import { Codicon } from "../ui/Codicon";
import { FileIcon } from "./FileIcon";

interface AttachmentProps {
  name: string;
  isImage: boolean;
  path?: string;
  blobId?: string;
  previewUrl?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}

function isLocalAbsolutePath(path?: string): path is string {
  return Boolean(path && !path.startsWith("cloud://") && !path.startsWith("web:") && /^([a-zA-Z]:[\\/]|\/)/.test(path));
}

export const Attachment = memo(function Attachment({
  name,
  isImage,
  path,
  blobId,
  previewUrl,
  onOpen,
  onRemove,
}: AttachmentProps) {
  const blobSrc = useBlobImageUrl(isImage && blobId ? blobId : null);
  const localAssetSrc =
    isImage && !blobSrc && !previewUrl && isLocalAbsolutePath(path) ? native.localFileUrl(path) : null;
  const workspaceSrc = useWorkspaceImageUrl(
    isImage && !blobSrc && !previewUrl && !localAssetSrc && path && !path.startsWith("web:") ? path : null
  );
  const src = previewUrl ?? blobSrc ?? localAssetSrc ?? workspaceSrc;

  return (
    <div
      className="attach"
      title={path && !path.startsWith("web:") ? path : name}
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (!onOpen || event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <span className="attach-thumb">{isImage && src ? <img src={src} alt={name} /> : <FileIcon name={name} />}</span>
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          type="button"
          className="attach-remove"
          aria-label={`Remove ${name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <Codicon name="close" />
        </button>
      )}
    </div>
  );
});
