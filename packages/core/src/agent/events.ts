import type { UserEventDto } from "@orch/protocol";

const MAX_BUFFER_PER_USER = 256;

export type UserEventPayload =
  | Omit<Extract<UserEventDto, { type: "session_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "session_deleted" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "budget_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "workspace_files_changed" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "resync_required" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "heartbeat" }>, "seq">;

export class UserEventHub {
  private seqCounter = 0;
  private readonly userListeners = new Map<string, Set<(ev: UserEventDto) => void>>();
  private readonly userHistory = new Map<string, UserEventDto[]>();

  nextSeq(): number {
    this.seqCounter += 1;
    return this.seqCounter;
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
    const full = { ...event, seq: this.nextSeq() } as UserEventDto;
    if (full.type !== "heartbeat") {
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
          // Ignore subscriber errors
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
    if (lastSeq > this.seqCounter) {
      // Server restarted since the client's Last-Event-ID was issued
      return { events: [], resyncRequired: true };
    }
    const buf = this.userHistory.get(userId);
    if (!buf || buf.length === 0) {
      return { events: [], resyncRequired: lastSeq < this.seqCounter };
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
