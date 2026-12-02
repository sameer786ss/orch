import type {
  ActiveTurnSnapshot,
  ActiveTurnView,
  AttachmentView,
  ChatEvent,
  ChatMessageView,
  LiveTurnItem,
  MessageItemView,
  SessionRecord,
  SessionStreamEvent,
  TurnUsage,
} from "@orch/api-client";

export type SessionPatch =
  | {
      type: "sessionReset";
      sessionId: string;
      messages: ChatMessageView[];
      hasMore: boolean;
      earliestSeq: number | null;
      lastSeq: number;
      activeTurn: ActiveTurnView | null;
      usage: TurnUsage | null;
    }
  | {
      type: "historyPrepended";
      messages: ChatMessageView[];
      hasMore: boolean;
      earliestSeq: number | null;
    }
  | { type: "optimisticUserSet"; message: ChatMessageView | null }
  | { type: "activeTurnUpdated"; turn: ActiveTurnView }
  | {
      type: "activeTextAppended";
      runId: string;
      rev: number;
      itemId: string;
      isReasoning: boolean;
      delta: string;
    }
  | {
      type: "turnCommitted";
      runId: string | null;
      messages: ChatMessageView[];
      lastSeq: number;
      usage: TurnUsage | null;
      stillStreaming: boolean;
    }
  | { type: "fileInvalidated"; path: string }
  | { type: "sessionError"; message: string };

export interface ApplyOutcome {
  patches: SessionPatch[];
  needsResync: boolean;
}

function emptyAssistant(id: string): ChatMessageView {
  return {
    id,
    role: "assistant",
    text: null,
    items: [],
    attachments: [],
    streaming: false,
    error: null,
    notice: null,
  };
}

function nextItemId(msg: ChatMessageView): string {
  return `${msg.id}-${msg.items.length}`;
}

function finishActiveItems(items: MessageItemView[]): void {
  for (const item of items) {
    if (item.type === "text" || item.type === "reasoning" || item.type === "work") {
      item.active = false;
    } else if (item.type === "toolCall" && item.status === "running") {
      item.status = "done";
    }
  }
}

export function reduceRecords(records: SessionRecord[]): ChatMessageView[] {
  const messages: ChatMessageView[] = [];
  let current: ChatMessageView | null = null;

  const flush = () => {
    if (!current) return;
    finishActiveItems(current.items);
    if (current.items.length > 0 || current.error || current.notice) {
      messages.push(current);
    }
    current = null;
  };

  const ensureAssistant = (seq: number): ChatMessageView => {
    if (!current) current = emptyAssistant(`seq-${seq}`);
    return current;
  };

  for (const rec of records) {
    const ev = rec.event;
    switch (ev.type) {
      case "user": {
        flush();
        const textParts: string[] = [];
        const attachments: AttachmentView[] = [];
        for (const part of ev.content) {
          if (part.type === "text" || part.type === "note") {
            if (part.text) textParts.push(part.text);
          } else if (part.type === "image") {
            attachments.push({
              name: part.name,
              path: null,
              blobId: part.blobId,
              mimeType: part.mimeType,
              sizeBytes: part.sizeBytes,
              width: part.width ?? null,
              height: part.height ?? null,
              lineRange: null,
              isImage: true,
            });
          } else if (part.type === "document") {
            attachments.push({
              name: part.name,
              path: part.path ?? null,
              blobId: part.blobId,
              mimeType: part.mimeType,
              sizeBytes: part.sizeBytes,
              width: null,
              height: null,
              lineRange: null,
              isImage: false,
            });
          } else if (part.type === "workspaceFile" && !part.isMention) {
            attachments.push({
              name: part.name,
              path: part.path,
              blobId: null,
              mimeType: null,
              sizeBytes: null,
              width: null,
              height: null,
              lineRange: part.lineRange ?? null,
              isImage: false,
            });
          }
        }
        messages.push({
          id: `seq-${rec.seq}`,
          role: "user",
          text: textParts.join("\n"),
          items: [],
          attachments,
          streaming: false,
          error: null,
          notice: null,
        });
        break;
      }
      case "workStart": {
        const msg = ensureAssistant(rec.seq);
        const last = msg.items.at(-1);
        if (last?.type !== "work" || !last.active) {
          msg.items.push({ type: "work", id: nextItemId(msg), active: true, durationSeconds: null, stopped: false });
        }
        break;
      }
      case "workStop": {
        const msg = ensureAssistant(rec.seq);
        for (let i = msg.items.length - 1; i >= 0; i--) {
          const item = msg.items[i];
          if (item.type === "work") {
            item.active = false;
            item.durationSeconds = ev.durationSeconds;
            item.stopped = ev.stopped;
            break;
          }
        }
        break;
      }
      case "reasoningStart": {
        const msg = ensureAssistant(rec.seq);
        const last = msg.items.at(-1);
        if (last?.type !== "reasoning" || !last.active) {
          msg.items.push({ type: "reasoning", id: nextItemId(msg), text: "", active: true, durationSeconds: null });
        }
        break;
      }
      case "reasoningDelta": {
        if (!ev.text) break;
        const msg = ensureAssistant(rec.seq);
        const last = msg.items.at(-1);
        if (last?.type === "reasoning" && last.active) {
          last.text += ev.text;
        } else {
          msg.items.push({ type: "reasoning", id: nextItemId(msg), text: ev.text, active: true, durationSeconds: null });
        }
        break;
      }
      case "reasoningStop": {
        const msg = ensureAssistant(rec.seq);
        let closed = false;
        for (let i = msg.items.length - 1; i >= 0; i--) {
          const item = msg.items[i];
          if (item.type === "reasoning") {
            item.active = false;
            item.durationSeconds = ev.durationSeconds;
            if (ev.text && !item.text) item.text = ev.text;
            closed = true;
            break;
          }
        }
        if (!closed && ev.text) {
          msg.items.push({
            type: "reasoning",
            id: nextItemId(msg),
            text: ev.text,
            active: false,
            durationSeconds: ev.durationSeconds,
          });
        }
        break;
      }
      case "textDelta": {
        if (!ev.text) break;
        const msg = ensureAssistant(rec.seq);
        const last = msg.items.at(-1);
        if (last?.type === "text" && last.active) {
          last.text += ev.text;
        } else {
          msg.items.push({ type: "text", id: nextItemId(msg), text: ev.text, active: true });
        }
        break;
      }
      case "textStop": {
        const msg = ensureAssistant(rec.seq);
        let closed = false;
        for (let i = msg.items.length - 1; i >= 0; i--) {
          const item = msg.items[i];
          if (item.type === "text") {
            item.active = false;
            if (ev.text && !item.text) item.text = ev.text;
            closed = true;
            break;
          }
        }
        if (!closed && ev.text) {
          msg.items.push({ type: "text", id: nextItemId(msg), text: ev.text, active: false });
        }
        break;
      }
      case "toolStart": {
        const msg = ensureAssistant(rec.seq);
        msg.items.push({
          type: "toolCall",
          id: ev.id,
          name: ev.name,
          argumentsJson: JSON.stringify(ev.arguments ?? {}),
          display: ev.display,
          output: null,
          status: "running",
        });
        break;
      }
      case "toolResult": {
        const msg = ensureAssistant(rec.seq);
        const target = msg.items.find((it) => it.type === "toolCall" && it.id === ev.callId);
        if (target && target.type === "toolCall") {
          target.output = ev.output;
          target.status = ev.isError ? "error" : "done";
        }
        break;
      }
      case "toolCall": {
        const msg = ensureAssistant(rec.seq);
        msg.items.push({
          type: "toolCall",
          id: ev.id,
          name: ev.name,
          argumentsJson: JSON.stringify(ev.arguments ?? {}),
          display: ev.display,
          output: ev.output ?? null,
          status: ev.isError ? "error" : "done",
        });
        break;
      }
      case "compacted": {
        const msg = ensureAssistant(rec.seq);
        msg.items.push({
          type: "compacted",
          id: ev.id,
          originalMessageCount: ev.originalMessageCount,
          ts: ev.ts,
        });
        break;
      }
      case "notice": {
        const msg = ensureAssistant(rec.seq);
        msg.notice = msg.notice ? `${msg.notice}\n${ev.message}` : ev.message;
        break;
      }
      case "error": {
        const msg = ensureAssistant(rec.seq);
        msg.error = ev.message;
        break;
      }
      case "cancelled":
      case "done": {
        flush();
        break;
      }
      case "fileWritten":
      case "usage":
        break;
    }
  }

  flush();
  return messages;
}

function liveItemToView(runId: string, idx: number, item: LiveTurnItem): MessageItemView {
  const id = `${runId}-${idx}`;
  switch (item.type) {
    case "work":
      return {
        type: "work",
        id,
        active: item.active,
        durationSeconds: item.durationSeconds ?? null,
        stopped: Boolean(item.stopped),
      };
    case "reasoning":
      return {
        type: "reasoning",
        id,
        text: item.text,
        active: item.active,
        durationSeconds: item.durationSeconds ?? null,
      };
    case "toolCall":
      return {
        type: "toolCall",
        id: item.id,
        name: item.name,
        argumentsJson: JSON.stringify(item.arguments ?? {}),
        display: item.display,
        output: item.output ?? null,
        status: item.status,
      };
    case "text":
      return { type: "text", id, text: item.text, active: item.active };
    case "compacted":
      return {
        type: "compacted",
        id: item.id,
        originalMessageCount: item.originalMessageCount,
        ts: item.ts,
      };
  }
}

function snapshotToActiveTurn(snap: ActiveTurnSnapshot): ActiveTurnView {
  return {
    runId: snap.runId,
    rev: snap.rev,
    baseSeq: snap.baseSeq,
    usage: snap.usage ?? null,
    message: {
      id: snap.runId,
      role: "assistant",
      text: null,
      items: snap.items.map((it, idx) => liveItemToView(snap.runId, idx, it)),
      attachments: [],
      streaming: true,
      error: snap.error ?? null,
      notice: snap.notice ?? null,
    },
  };
}

function applyChatEventToSnapshot(snap: ActiveTurnSnapshot, ev: ChatEvent): void {
  switch (ev.type) {
    case "workStart": {
      const last = snap.items.at(-1);
      if (last?.type !== "work" || !last.active) {
        snap.items.push({ type: "work", active: true, durationSeconds: null, stopped: false });
      }
      break;
    }
    case "workStop": {
      for (let i = snap.items.length - 1; i >= 0; i--) {
        const item = snap.items[i];
        if (item.type === "work") {
          item.active = false;
          item.durationSeconds = ev.durationSeconds;
          item.stopped = ev.stopped;
          break;
        }
      }
      break;
    }
    case "reasoningStart": {
      const last = snap.items.at(-1);
      if (last?.type !== "reasoning" || !last.active) {
        snap.items.push({ type: "reasoning", text: "", active: true, durationSeconds: null });
      }
      break;
    }
    case "reasoningDelta": {
      if (!ev.text) break;
      const last = snap.items.at(-1);
      if (last?.type === "reasoning" && last.active) {
        last.text += ev.text;
      } else {
        snap.items.push({ type: "reasoning", text: ev.text, active: true, durationSeconds: null });
      }
      break;
    }
    case "reasoningStop": {
      let closed = false;
      for (let i = snap.items.length - 1; i >= 0; i--) {
        const item = snap.items[i];
        if (item.type === "reasoning") {
          item.active = false;
          item.durationSeconds = ev.durationSeconds;
          if (ev.text && !item.text) item.text = ev.text;
          closed = true;
          break;
        }
      }
      if (!closed && ev.text) {
        snap.items.push({ type: "reasoning", text: ev.text, active: false, durationSeconds: ev.durationSeconds });
      }
      break;
    }
    case "textDelta": {
      if (!ev.text) break;
      const last = snap.items.at(-1);
      if (last?.type === "text" && last.active) {
        last.text += ev.text;
      } else {
        snap.items.push({ type: "text", text: ev.text, active: true });
      }
      break;
    }
    case "textStop": {
      let closed = false;
      for (let i = snap.items.length - 1; i >= 0; i--) {
        const item = snap.items[i];
        if (item.type === "text") {
          item.active = false;
          if (ev.text && !item.text) item.text = ev.text;
          closed = true;
          break;
        }
      }
      if (!closed && ev.text) {
        snap.items.push({ type: "text", text: ev.text, active: false });
      }
      break;
    }
    case "toolStart": {
      snap.items.push({
        type: "toolCall",
        id: ev.id,
        name: ev.name,
        arguments: ev.arguments ?? {},
        display: ev.display,
        output: null,
        status: "running",
      });
      break;
    }
    case "toolResult": {
      const target = snap.items.find((it) => it.type === "toolCall" && it.id === ev.callId);
      if (target && target.type === "toolCall") {
        target.output = ev.output;
        target.status = ev.isError ? "error" : "done";
      }
      break;
    }
    case "toolCall": {
      snap.items.push({
        type: "toolCall",
        id: ev.id,
        name: ev.name,
        arguments: ev.arguments ?? {},
        display: ev.display,
        output: ev.output ?? null,
        status: ev.isError ? "error" : "done",
      });
      break;
    }
    case "compacted": {
      snap.items.push({
        type: "compacted",
        id: ev.id,
        originalMessageCount: ev.originalMessageCount,
        ts: ev.ts,
      });
      break;
    }
    case "usage": {
      snap.usage = ev;
      break;
    }
    case "notice": {
      snap.notice = snap.notice ? `${snap.notice}\n${ev.message}` : ev.message;
      break;
    }
    case "error": {
      snap.error = ev.message;
      break;
    }
    default:
      break;
  }
}

export class SessionStreamReducer {
  sessionId = "";
  committedMessages: ChatMessageView[] = [];
  pendingAssistantRecords: SessionRecord[] = [];
  optimisticUser: ChatMessageView | null = null;
  live: ActiveTurnSnapshot | null = null;
  lastSeq = 0;
  earliestSeq: number | null = null;
  hasMore = false;
  usage: TurnUsage | null = null;

  reset(): SessionPatch {
    this.sessionId = "";
    this.committedMessages = [];
    this.pendingAssistantRecords = [];
    this.optimisticUser = null;
    this.live = null;
    this.lastSeq = 0;
    this.earliestSeq = null;
    this.hasMore = false;
    this.usage = null;
    return this.resetPatch();
  }

  resetPatch(): SessionPatch {
    return {
      type: "sessionReset",
      sessionId: this.sessionId,
      messages: [...this.committedMessages],
      hasMore: this.hasMore,
      earliestSeq: this.earliestSeq,
      lastSeq: this.lastSeq,
      activeTurn: this.live ? snapshotToActiveTurn(this.live) : null,
      usage: this.usage,
    };
  }

  loadPage(
    sessionId: string,
    records: SessionRecord[],
    hasMore: boolean,
    earliestSeq: number | null,
  ): SessionPatch {
    this.sessionId = sessionId;
    this.committedMessages = reduceRecords(records);
    this.pendingAssistantRecords = [];
    this.optimisticUser = null;
    this.live = null;
    this.lastSeq = records.at(-1)?.seq ?? 0;
    this.earliestSeq = earliestSeq ?? records[0]?.seq ?? null;
    this.hasMore = hasMore;
    this.usage = null;
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].event.type === "usage") {
        this.usage = records[i].event as Extract<ChatEvent, { type: "usage" }>;
        break;
      }
    }
    return this.resetPatch();
  }

  prependPage(
    records: SessionRecord[],
    hasMore: boolean,
    earliestSeq: number | null,
  ): SessionPatch {
    const older = reduceRecords(records);
    this.committedMessages = [...older, ...this.committedMessages];
    this.hasMore = hasMore;
    if (earliestSeq != null) this.earliestSeq = earliestSeq;
    else if (records[0]) this.earliestSeq = records[0].seq;
    return {
      type: "historyPrepended",
      messages: older,
      hasMore: this.hasMore,
      earliestSeq: this.earliestSeq,
    };
  }

  beginOptimisticTurn(runId: string, text: string, attachments: AttachmentView[]): SessionPatch[] {
    const opt: ChatMessageView = {
      id: `opt-${runId}`,
      role: "user",
      text,
      items: [],
      attachments,
      streaming: false,
      error: null,
      notice: null,
    };
    this.optimisticUser = opt;
    const snap: ActiveTurnSnapshot = {
      runId,
      rev: 0,
      baseSeq: this.lastSeq,
      items: [],
      notice: null,
      error: null,
      usage: null,
    };
    this.live = snap;
    return [
      { type: "optimisticUserSet", message: opt },
      { type: "activeTurnUpdated", turn: snapshotToActiveTurn(snap) },
    ];
  }

  abortOptimisticTurn(): SessionPatch[] {
    this.optimisticUser = null;
    this.live = null;
    return [
      { type: "optimisticUserSet", message: null },
      {
        type: "turnCommitted",
        runId: null,
        messages: [],
        lastSeq: this.lastSeq,
        usage: this.usage,
        stillStreaming: false,
      },
    ];
  }

  private flushPendingAssistant(): ChatMessageView[] {
    if (this.pendingAssistantRecords.length === 0) return [];
    const batch = this.pendingAssistantRecords.splice(0);
    const views = reduceRecords(batch);
    this.committedMessages.push(...views);
    return views;
  }

  applyStreamEvent(event: SessionStreamEvent): ApplyOutcome {
    const outcome: ApplyOutcome = { patches: [], needsResync: false };
    switch (event.type) {
      case "heartbeat":
        break;
      case "entry": {
        const rec = event.record;
        if (rec.seq <= this.lastSeq) return outcome;
        this.lastSeq = rec.seq;
        if (this.earliestSeq == null) this.earliestSeq = rec.seq;
        if (rec.event.type === "user") {
          const committed = this.flushPendingAssistant();
          const userViews = reduceRecords([rec]);
          this.committedMessages.push(...userViews);
          committed.push(...userViews);
          if (this.optimisticUser) {
            this.optimisticUser = null;
            outcome.patches.push({ type: "optimisticUserSet", message: null });
          }
          outcome.patches.push({
            type: "turnCommitted",
            runId: null,
            messages: committed,
            lastSeq: this.lastSeq,
            usage: this.usage,
            stillStreaming: this.live !== null,
          });
        } else {
          this.pendingAssistantRecords.push(rec);
        }
        break;
      }
      case "liveSnapshot": {
        const flushed = this.flushPendingAssistant();
        if (flushed.length > 0) {
          outcome.patches.push({
            type: "turnCommitted",
            runId: null,
            messages: flushed,
            lastSeq: this.lastSeq,
            usage: this.usage,
            stillStreaming: true,
          });
        }
        this.lastSeq = Math.max(this.lastSeq, event.snapshot.baseSeq);
        if (event.snapshot.usage) this.usage = event.snapshot.usage;
        this.live = structuredClone(event.snapshot);
        outcome.patches.push({
          type: "activeTurnUpdated",
          turn: snapshotToActiveTurn(this.live),
        });
        break;
      }
      case "delta": {
        const ev = event.event;
        if (ev.type === "fileWritten") {
          outcome.patches.push({ type: "fileInvalidated", path: ev.path });
        }
        if (ev.type === "usage") {
          this.usage = ev;
        }
        this.lastSeq = Math.max(this.lastSeq, event.baseSeq);

        if (this.live && this.live.runId === event.runId) {
          if (event.rev > 0 && event.rev <= this.live.rev) return outcome;
          if (this.live.rev > 0 && event.rev > this.live.rev + 1) {
            outcome.needsResync = true;
          }
        }

        if (!this.live || this.live.runId !== event.runId) {
          this.live = {
            runId: event.runId,
            rev: 0,
            baseSeq: event.baseSeq,
            items: [],
            notice: null,
            error: null,
            usage: this.usage,
          };
        }

        const snap = this.live;
        const lastItem = snap.items.at(-1);
        let fastAppend: { isReasoning: boolean; idx: number; delta: string } | null = null;
        if (ev.type === "textDelta" && ev.text && lastItem?.type === "text" && lastItem.active) {
          fastAppend = { isReasoning: false, idx: snap.items.length - 1, delta: ev.text };
        } else if (ev.type === "reasoningDelta" && ev.text && lastItem?.type === "reasoning" && lastItem.active) {
          fastAppend = { isReasoning: true, idx: snap.items.length - 1, delta: ev.text };
        }

        applyChatEventToSnapshot(snap, ev);
        snap.rev = Math.max(snap.rev, event.rev);
        snap.baseSeq = Math.max(snap.baseSeq, event.baseSeq);

        if (fastAppend) {
          outcome.patches.push({
            type: "activeTextAppended",
            runId: snap.runId,
            rev: snap.rev,
            itemId: `${snap.runId}-${fastAppend.idx}`,
            isReasoning: fastAppend.isReasoning,
            delta: fastAppend.delta,
          });
        } else {
          outcome.patches.push({
            type: "activeTurnUpdated",
            turn: snapshotToActiveTurn(snap),
          });
        }
        break;
      }
      case "turnCommitted": {
        this.lastSeq = Math.max(this.lastSeq, event.lastSeq);
        const committed = this.flushPendingAssistant();
        if (this.optimisticUser) {
          this.optimisticUser = null;
          outcome.patches.push({ type: "optimisticUserSet", message: null });
        }
        if (this.live?.runId === event.runId) {
          this.live = null;
        }
        outcome.patches.push({
          type: "turnCommitted",
          runId: event.runId,
          messages: committed,
          lastSeq: this.lastSeq,
          usage: this.usage,
          stillStreaming: this.live !== null,
        });
        break;
      }
      case "done": {
        this.lastSeq = Math.max(this.lastSeq, event.lastSeq);
        const committed = this.flushPendingAssistant();
        if (!event.running) this.live = null;
        if (committed.length > 0 || !event.running) {
          outcome.patches.push({
            type: "turnCommitted",
            runId: null,
            messages: committed,
            lastSeq: this.lastSeq,
            usage: this.usage,
            stillStreaming: event.running,
          });
        }
        break;
      }
    }
    return outcome;
  }
}
