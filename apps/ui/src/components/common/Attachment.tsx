import { memo } from "react";
import { useUploadImageUrl, useWorkspaceImageUrl } from "../../lib/images";
import { Codicon } from "../ui/Codicon";
import { FileIcon } from "./FileIcon";

interface AttachmentProps {
  name: string;
  isImage: boolean;
  path?: string;
  uploadKey?: string;
  previewUrl?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}

export const Attachment = memo(function Attachment({
  name,
  isImage,
  path,
  uploadKey,
  previewUrl,
  onOpen,
  onRemove,
}: AttachmentProps) {
  const uploadSrc = useUploadImageUrl(isImage && uploadKey ? uploadKey : null);
  const workspaceSrc = useWorkspaceImageUrl(
    isImage && !uploadSrc && !previewUrl && path && !path.startsWith("web:") ? path : null,
  );
  const src = previewUrl ?? uploadSrc ?? workspaceSrc;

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
      <span className="attach-thumb">
        {isImage && src ? <img src={src} alt={name} /> : <FileIcon name={name} />}
      </span>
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
