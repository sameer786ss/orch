import { IconButton } from "./Button";
import { Icon } from "./Icon";

export function Alert({
  message,
  tone,
  onDismiss,
}: {
  message: string;
  tone?: "warn";
  onDismiss?: () => void;
}) {
  return (
    <div className="alert" role="alert" data-tone={tone}>
      <span>{message}</span>
      {onDismiss && (
        <IconButton label="Dismiss" size="xs" onClick={onDismiss}>
          <Icon name="x" />
        </IconButton>
      )}
    </div>
  );
}
