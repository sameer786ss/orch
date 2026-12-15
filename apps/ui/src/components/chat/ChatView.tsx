import { useChatStore } from "../../lib/store";
import { AuroraBackdrop } from "../common/Backdrops";
import { Composer } from "../composer/Composer";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { MessageList } from "./MessageList";

export function ChatView({ visible = true }: { visible?: boolean }) {
  const hasThreadContent = useChatStore(
    (s) =>
      s.blocks.length > 0 ||
      s.pendingInteractions.length > 0 ||
      s.loadingThread ||
      s.currentThreadId !== null,
  );
  const threadId = useChatStore((s) => s.currentThreadId);
  const error = useChatStore((s) => s.error);
  const clearError = useChatStore((s) => s.clearError);

  return (
    <div className="chat" data-home={!hasThreadContent || undefined}>
      {!hasThreadContent && <AuroraBackdrop active={visible} />}
      {hasThreadContent ? <MessageList key={threadId ?? "new"} /> : null}
      <div className="dock">
        {error && (
          <div className="alert" role="alert">
            <span>{error}</span>
            <IconButton label="Dismiss" size="xs" onClick={clearError}>
              <Codicon name="close" />
            </IconButton>
          </div>
        )}
        <Composer home={!hasThreadContent} />
      </div>
    </div>
  );
}
