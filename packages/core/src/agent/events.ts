import type { AgentSessionEvent, UserEventDto } from "@orch/protocol";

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
  private readonly sessionListeners = new Map<string, Set<(ev: AgentSessionEvent) => void>>();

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

  subscribeSession(
    sessionId: string,
    listener: (ev: AgentSessionEvent) => void,
  ): () => void {
    let set = this.sessionListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.sessionListeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.sessionListeners.delete(sessionId);
      }
    };
  }

  publishSession(sessionId: string, event: AgentSessionEvent): void {
    const set = this.sessionListeners.get(sessionId);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber errors
      }
    }
  }
}
