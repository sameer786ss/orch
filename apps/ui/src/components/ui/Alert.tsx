import { IconButton } from "./Button";
import { Codicon } from "./Codicon";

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
          <Codicon name="close" />
        </IconButton>
      )}
    </div>
  );
}
