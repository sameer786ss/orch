import type { UserEventDto } from "@orch/protocol";

const MAX_BUFFER_PER_USER = 1000;

export type UserEventPayload =
  | Omit<Extract<UserEventDto, { type: "thread_created" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "thread_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "thread_deleted" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "run_started" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "run_finished" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "block_started" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "block_delta" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "block_finished" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "worked_item_started" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "worked_item_delta" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "worked_item_finished" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "interaction_required" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "interaction_resolved" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "usage_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "compaction_started" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "compaction_finished" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "budget_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "workspace_files_changed" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "resync_required" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "heartbeat" }>, "seq">;

/**
 * Per-user monotonic event bus with in-memory ring buffer for fast micro-reconnect replay.
 */
export class UserEventHub {
  private readonly userSeq = new Map<string, number>();
  private readonly userListeners = new Map<string, Set<(ev: UserEventDto) => void>>();
  private readonly userHistory = new Map<string, UserEventDto[]>();

  nextSeq(userId: string): number {
    const next = (this.userSeq.get(userId) ?? 0) + 1;
    this.userSeq.set(userId, next);
    return next;
  }

  currentSeq(userId: string): number {
    return this.userSeq.get(userId) ?? 0;
  }

  subscribeUser(userId: string, listener: (ev: UserEventDto) => void): () => void {
    let set = this.userListeners.get(userId);
    if (!set) {
      set = new Set();
      this.userListeners.set(userId, set);
    }
    set.add(listener);
    return () => {
      const current = this.userListeners.get(userId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.userListeners.delete(userId);
      }
    };
  }

  publishUser(userId: string, event: UserEventPayload): UserEventDto {
    const seq = this.nextSeq(userId);
    const full = { ...event, seq } as UserEventDto;

    if (full.type !== "heartbeat" && full.type !== "resync_required") {
      let buf = this.userHistory.get(userId);
      if (!buf) {
        buf = [];
        this.userHistory.set(userId, buf);
      }
      buf.push(full);
      if (buf.length > MAX_BUFFER_PER_USER) {
        buf.splice(0, buf.length - MAX_BUFFER_PER_USER);
      }
    }

    const set = this.userListeners.get(userId);
    if (set) {
      for (const listener of set) {
        try {
          listener(full);
        } catch {
        }
      }
    }
    return full;
  }

  replaySince(
    userId: string,
    lastSeq: number,
  ): { events: UserEventDto[]; resyncRequired: boolean } {
    if (!Number.isFinite(lastSeq) || lastSeq <= 0) {
      return { events: [], resyncRequired: false };
    }
    const latest = this.currentSeq(userId);
    if (lastSeq > latest) {
      return { events: [], resyncRequired: true };
    }
    if (lastSeq === latest) {
      return { events: [], resyncRequired: false };
    }
    const buf = this.userHistory.get(userId);
    if (!buf || buf.length === 0) {
      return { events: [], resyncRequired: true };
    }
    const oldest = buf[0]!;
    if (lastSeq < oldest.seq - 1) {
      return { events: [], resyncRequired: true };
    }
    return {
      events: buf.filter((ev) => ev.seq > lastSeq),
      resyncRequired: false,
    };
  }
}
