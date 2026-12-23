import type { ThreadSummaryDto } from "@orch/api-client";
import { useAuthStore } from "../../lib/auth";
import { threadTone, useChatStore } from "../../lib/store";
import { formatRelativeTime } from "../../lib/utils";
import { useThreadsQuery } from "../../lib/workspaces";
import { Icon } from "../ui/Icon";
import { Orbit, ShimmerText } from "../ui/Shimmer";
import { showChat } from "../shell/shellStore";

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Up late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function open(id: string) {
  void useChatStore.getState().selectThread(id);
  showChat();
}

export function Hero() {
  const name = useAuthStore((s) => s.user?.displayName.split(" ")[0]);
  return (
    <div className="hero">
      <h1>
        {greeting()}
        {name ? `, ${name}` : ""}. What are we <em>shipping</em>?
      </h1>
      <p>Orch plans, edits, runs and checks its work. You approve what matters.</p>
    </div>
  );
}

function Card({ thread }: { thread: ThreadSummaryDto }) {
  const tone = threadTone(thread);
  return (
    <button type="button" className="acard" data-tone={tone ?? undefined} onClick={() => open(thread.id)}>
      <span className="acard-top">
        <span className="glyph" data-tone={tone ?? undefined}>{tone === "run" && <Orbit />}</span>
        <span className="truncate">{thread.workspaceLabel}</span>
        <span className="acard-time">{formatRelativeTime(thread.updatedAt)}</span>
      </span>
      <span className="acard-title truncate">{thread.title || "New conversation"}</span>
      <span className="acard-sub">{tone === "run" ? <ShimmerText>Running</ShimmerText> : "Waiting for your input"}</span>
    </button>
  );
}

export function Mission() {
  const { data: threads = [] } = useThreadsQuery();
  const needs = threads.filter((t) => threadTone(t) === "needs");
  const running = threads.filter((t) => threadTone(t) === "run");
  const recent = threads.filter((t) => !threadTone(t)).slice(0, 4);
  if (threads.length === 0) return null;
  return (
    <div className="mission">
      {needs.length > 0 && (
        <section className="mission-sec">
          <h2>Needs you <span>{needs.length}</span></h2>
          <div className="mission-cards">{needs.map((t) => <Card key={t.id} thread={t} />)}</div>
        </section>
      )}
      {running.length > 0 && (
        <section className="mission-sec">
          <h2>Running <span>{running.length}</span></h2>
          <div className="mission-cards">{running.map((t) => <Card key={t.id} thread={t} />)}</div>
        </section>
      )}
      {recent.length > 0 && (
        <section className="mission-sec">
          <h2>Recent</h2>
          <div className="recent">
            {recent.map((t) => (
              <button key={t.id} type="button" className="recent-row" onClick={() => open(t.id)}>
                <span className="truncate">{t.title || "New conversation"}</span>
                <span className="recent-meta">{t.workspaceLabel} · {formatRelativeTime(t.updatedAt)}</span>
                <Icon name="arrow-r" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
