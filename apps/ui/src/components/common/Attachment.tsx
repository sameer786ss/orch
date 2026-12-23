import { useWorkspaceImageUrl } from "../../lib/images";
import { Icon } from "../ui/Icon";
import { FileIcon } from "./FileIcon";

interface AttachmentProps {
  name: string;
  isImage: boolean;
  path?: string;
  previewUrl?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}

export function Attachment({
  name,
  isImage,
  path,
  previewUrl,
  onOpen,
  onRemove,
}: AttachmentProps) {
  const workspaceSrc = useWorkspaceImageUrl(
    isImage && !previewUrl && path && !path.startsWith("web:") ? path : null,
  );
  const src = previewUrl ?? workspaceSrc;
  const title = path && !path.startsWith("web:") ? path : name;

  const content = (
    <>
      <span className="attach-thumb">
        {isImage && src ? <img src={src} alt={name} /> : <FileIcon name={name} />}
      </span>
      <span className="truncate">{name}</span>
    </>
  );

  return (
    <div className="attach" title={title}>
      {onOpen ? (
        <button type="button" className="attach-main" onClick={onOpen}>
          {content}
        </button>
      ) : (
        <span className="attach-main">{content}</span>
      )}
      {onRemove && (
        <button
          type="button"
          className="attach-remove"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  );
}
