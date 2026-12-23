import type { UserEventDto } from "@orch/protocol";

const MAX_BUFFER_PER_USER = 1000;
const MAX_TRACKED_USERS = 10_000;
const IDLE_USER_TTL_MS = 60 * 60_000;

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
  | Omit<Extract<UserEventDto, { type: "status_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "budget_updated" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "workspace_files_changed" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "workspace_deleted" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "resync_required" }>, "seq">
  | Omit<Extract<UserEventDto, { type: "heartbeat" }>, "seq">;

interface UserBufferState {
  seq: number;
  lastActiveAt: number;
  history: UserEventDto[];
}

/**
 * Per-user monotonic event bus with bounded in-memory ring buffer and atomic subscribe+replay.
 */
export class UserEventHub {
  // Startup monotonic offset guarantees post-restart seq values never collide with pre-restart client Last-Event-IDs.
  private readonly initialSeqBase = Math.max(1, (Date.now() - 1_700_000_000_000) * 100);
  private readonly users = new Map<string, UserBufferState>();
  private readonly userListeners = new Map<string, Set<(ev: UserEventDto) => void>>();

  private getOrCreateState(userId: string): UserBufferState {
    let state = this.users.get(userId);
    if (state) {
      state.lastActiveAt = Date.now();
      return state;
    }
    this.pruneIdleUsers();
    state = { seq: this.initialSeqBase, lastActiveAt: Date.now(), history: [] };
    this.users.set(userId, state);
    return state;
  }

  private pruneIdleUsers(): void {
    if (this.users.size < MAX_TRACKED_USERS) return;
    const cutoff = Date.now() - IDLE_USER_TTL_MS;
    for (const [uid, st] of this.users) {
      if (this.userListeners.has(uid)) continue;
      if (st.lastActiveAt < cutoff) {
        this.users.delete(uid);
      }
    }
    if (this.users.size >= MAX_TRACKED_USERS) {
      for (const [uid] of this.users) {
        if (this.users.size < MAX_TRACKED_USERS) break;
        if (!this.userListeners.has(uid)) {
          this.users.delete(uid);
        }
      }
    }
  }

  currentSeq(userId: string): number {
    return this.users.get(userId)?.seq ?? 0;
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

  /** Atomically computes missed events since `lastSeq` and subscribes `listener` in the same turn. */
  subscribeWithReplay(
    userId: string,
    lastSeq: number,
    listener: (ev: UserEventDto) => void,
  ): {
    replay: { events: UserEventDto[]; resyncRequired: boolean; currentSeq: number };
    unsubscribe: () => void;
  } {
    const replay = this.replaySince(userId, lastSeq);
    const unsubscribe = this.subscribeUser(userId, listener);
    return {
      replay: { ...replay, currentSeq: this.currentSeq(userId) },
      unsubscribe,
    };
  }

  publishUser(userId: string, event: UserEventPayload): UserEventDto {
    const state = this.getOrCreateState(userId);
    const isEphemeral = event.type === "heartbeat" || event.type === "resync_required";
    const seq = isEphemeral ? state.seq : ++state.seq;
    const full = { ...event, seq } as UserEventDto;

    if (!isEphemeral) {
      state.history.push(full);
      if (state.history.length > MAX_BUFFER_PER_USER) {
        state.history.splice(0, state.history.length - MAX_BUFFER_PER_USER);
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
    const state = this.users.get(userId);
    const latest = state?.seq ?? 0;
    if (lastSeq > latest) {
      return { events: [], resyncRequired: true };
    }
    if (lastSeq === latest) {
      return { events: [], resyncRequired: false };
    }
    if (!state || state.history.length === 0) {
      return { events: [], resyncRequired: true };
    }
    const oldest = state.history[0]!;
    if (lastSeq < oldest.seq - 1) {
      return { events: [], resyncRequired: true };
    }
    return {
      events: state.history.filter((ev) => ev.seq > lastSeq),
      resyncRequired: false,
    };
  }
}
