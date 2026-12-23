import { useChatStore } from "../../lib/store";
import { EmberField } from "../common/Backdrops";
import { Composer } from "../composer/Composer";
import { Alert } from "../ui/Alert";
import { Hero, Mission } from "./Home";
import { MessageList } from "./MessageList";

export function ChatView({ visible = true }: { visible?: boolean }) {
  const home = useChatStore(
    (s) => s.blocks.length === 0 && s.pendingInteractions.length === 0 && !s.loadingThread && s.currentThreadId === null,
  );
  const threadId = useChatStore((s) => s.currentThreadId);
  const error = useChatStore((s) => s.error);
  const clearError = useChatStore((s) => s.clearError);

  return (
    <div className="chat" data-home={home || undefined}>
      {home && <EmberField className="home-field" strength={0.55} active={visible} />}
      {home ? <Hero /> : <MessageList key={threadId ?? "new"} />}
      <div className="dock">
        {error && <Alert message={error} onDismiss={clearError} />}
        <Composer home={home} />
      </div>
      {home && <Mission />}
    </div>
  );
}
