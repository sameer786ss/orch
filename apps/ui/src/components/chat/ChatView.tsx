import { useChatStore } from "../../lib/store";
import { AuroraBackdrop } from "../common/Backdrops";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Composer } from "../composer/Composer";
import { MessageList } from "./MessageList";

export function ChatView({ visible = true }: { visible?: boolean }) {
  const hasMessages = useChatStore(
    (s) =>
      s.messages.length > 0 ||
      s.activeMessage !== null ||
      s.queuedMessages.length > 0 ||
      s.pendingApprovals.length > 0 ||
      s.pendingSuspensions.length > 0 ||
      s.tasks.length > 0,
  );
  const sessionId = useChatStore((s) => s.currentSessionId);
  const error = useChatStore((s) => s.error);
  const dismissError = useChatStore((s) => s.dismissError);

  return (
    <div className="chat" data-home={!hasMessages || undefined}>
      {!hasMessages && <AuroraBackdrop active={visible} />}
      {hasMessages ? <MessageList key={sessionId} /> : null}
      <div className="dock">
        {error && (
          <div className="alert" role="alert">
            <span>{error}</span>
            <IconButton label="Dismiss" size="xs" onClick={dismissError}>
              <Codicon name="close" />
            </IconButton>
          </div>
        )}
        <Composer home={!hasMessages} />
      </div>
    </div>
  );
}
