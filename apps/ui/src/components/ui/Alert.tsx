import { IconButton } from "./Button";
import { Icon } from "./Icon";

export function Alert({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss?: () => void;
}) {
  return (
    <div className="alert" role="alert">
      <span>{message}</span>
      {onDismiss && (
        <IconButton label="Dismiss" size="xs" onClick={onDismiss}>
          <Icon name="x" />
        </IconButton>
      )}
    </div>
  );
}
