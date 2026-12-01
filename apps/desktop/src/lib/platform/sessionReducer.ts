import type {
  ActiveTurnSnapshot,
  ActiveTurnView,
  AttachmentView,
  ChatEvent,
  ChatMessageView,
  LiveTurnItem,
  MessageItemView,
  SessionPatch,
  SessionRecord,
  SessionStreamEvent,
  ToolStatus,
  TurnUsage,
} from "../generated";

export function finalizeSnapshotItems(items: LiveTurnItem[], interrupted: boolean): void {
  for (const item of items) {
    if (item.type === "work" && item.active) {
      item.active = false;
      if (interrupted) item.stopped = true;
    } else if (item.type === "reasoning" && item.active) {
      item.active = false;
    } else if (item.type === "text" && item.active) {
      item.active = false;
    } else if (item.type === "toolCall" && item.status === "running") {
      item.status = interrupted ? "error" : "done";
    }
  }
}

export function applyEventToSnapshot(snapshot: ActiveTurnSnapshot, event: ChatEvent): void {
  switch (event.type) {
    case "workStart": {
      const last = snapshot.items[snapshot.items.length - 1];
      if (!(last && last.type === "work" && last.active)) {
        snapshot.items.push({
          type: "work",
          active: true,
          durationSeconds: null,
          stopped: false,
        });
      }
      break;
    }
    case "workStop": {
      for (let i = snapshot.items.length - 1; i >= 0; i -= 1) {
        const item = snapshot.items[i];
        if (item.type === "work" && item.active) {
          item.active = false;
          item.durationSeconds = event.durationSeconds;
          item.stopped = event.stopped;
          break;
        }
      }
      break;
    }
    case "reasoningStart": {
      const last = snapshot.items[snapshot.items.length - 1];
      if (!(last && last.type === "reasoning" && last.active)) {
        snapshot.items.push({
          type: "reasoning",
          text: "",
          active: true,
          durationSeconds: null,
        });
      }
      break;
    }
    case "reasoningDelta": {
      const last = snapshot.items[snapshot.items.length - 1];
      if (last && last.type === "reasoning" && last.active) {
        last.text += event.text;
      } else {
        snapshot.items.push({
          type: "reasoning",
          text: event.text,
          active: true,
          durationSeconds: null,
        });
      }
      break;
    }
    case "reasoningStop": {
      let updated = false;
      for (let i = snapshot.items.length - 1; i >= 0; i -= 1) {
        const item = snapshot.items[i];
        if (item.type === "reasoning" && item.active) {
          if (event.text && event.text.length > 0) item.text = event.text;
          item.active = false;
          item.durationSeconds = event.durationSeconds;
          updated = true;
          break;
        }
      }
      if (!updated && event.text && event.text.length > 0) {
        snapshot.items.push({
          type: "reasoning",
          text: event.text,
          active: false,
          durationSeconds: event.durationSeconds,
        });
      }
      break;
    }
    case "textDelta": {
      const last = snapshot.items[snapshot.items.length - 1];
      if (last && last.type === "text" && last.active) {
        last.text += event.text;
      } else {
        snapshot.items.push({
          type: "text",
          text: event.text,
          active: true,
        });
      }
      break;
    }
    case "textStop": {
      let updated = false;
      for (let i = snapshot.items.length - 1; i >= 0; i -= 1) {
        const item = snapshot.items[i];
        if (item.type === "text" && item.active) {
          if (event.text && event.text.length > 0) item.text = event.text;
          item.active = false;
          updated = true;
          break;
        }
      }
      if (!updated && event.text && event.text.length > 0) {
        snapshot.items.push({
          type: "text",
          text: event.text,
          active: false,
        });
      }
      break;
    }
    case "toolStart": {
      snapshot.items.push({
        type: "toolCall",
        id: event.id,
        name: event.name,
        arguments: event.arguments,
        display: event.display,
        output: null,
        status: "running",
      });
      break;
    }
    case "toolResult": {
      for (let i = snapshot.items.length - 1; i >= 0; i -= 1) {
        const item = snapshot.items[i];
        if (item.type === "toolCall" && item.id === event.callId) {
          item.output = event.output;
          item.status = event.isError ? "error" : "done";
          break;
        }
      }
      break;
    }
    case "toolCall": {
      snapshot.items.push({
        type: "toolCall",
        id: event.id,
        name: event.name,
        arguments: event.arguments,
        display: event.display,
        output: event.output ?? null,
        status: event.isError ? "error" : "done",
      });
      break;
    }
    case "compacted": {
      snapshot.items.push({
        type: "compacted",
        id: event.id,
        originalMessageCount: event.originalMessageCount,
        ts: event.ts,
      });
      break;
    }
    case "usage": {
      snapshot.usage = {
        contextTokens: event.contextTokens,
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cachedTokens: event.cachedTokens,
        reasoningTokens: event.reasoningTokens,
      };
      break;
    }
    case "notice": {
      snapshot.notice = event.message ? event.message : null;
      break;
    }
    case "error": {
      snapshot.error = event.message;
      finalizeSnapshotItems(snapshot.items, true);
      break;
    }
    case "cancelled": {
      finalizeSnapshotItems(snapshot.items, true);
      break;
    }
    case "done": {
      finalizeSnapshotItems(snapshot.items, false);
      break;
    }
    case "user":
    case "fileWritten":
      break;
  }
}

export function liveItemToView(idPrefix: string, idx: number, item: LiveTurnItem): MessageItemView {
  const id = `${idPrefix}-${idx}`;
  switch (item.type) {
    case "work":
      return {
        type: "work",
        id,
        active: item.active,
        durationSeconds: item.durationSeconds ?? null,
        stopped: item.stopped,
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
      return {
        type: "text",
        id,
        text: item.text,
        active: item.active,
      };
    case "compacted":
      return {
        type: "compacted",
        id: item.id,
        originalMessageCount: item.originalMessageCount,
        ts: item.ts,
      };
  }
}

export function snapshotToActiveTurn(snap: ActiveTurnSnapshot): ActiveTurnView {
  return {
    runId: snap.runId,
    rev: snap.rev,
    baseSeq: snap.baseSeq,
    message: {
      id: `live-${snap.runId}`,
      role: "assistant",
      text: null,
      items: snap.items.map((item, idx) => liveItemToView(snap.runId, idx, item)),
      attachments: [],
      streaming: true,
      error: snap.error ?? null,
      notice: snap.notice ?? null,
    },
    usage: snap.usage ?? null,
  };
}

export function reduceRecords(records: SessionRecord[]): ChatMessageView[] {
  const messages: ChatMessageView[] = [];
  let currentAssistant: ChatMessageView | null = null;

  const flush = () => {
    if (currentAssistant) {
      if (
        currentAssistant.items.length > 0 ||
        currentAssistant.error !== null ||
        currentAssistant.notice !== null
      ) {
        messages.push(currentAssistant);
      }
      currentAssistant = null;
    }
  };

  for (const rec of records) {
    const ev = rec.event;
    if (ev.type === "user") {
      flush();
      const textParts: string[] = [];
      const attachments: AttachmentView[] = [];
      for (const part of ev.content) {
        switch (part.type) {
          case "text":
          case "note":
            if (part.text) textParts.push(part.text);
            break;
          case "image":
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
            break;
          case "document":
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
            break;
          case "workspaceFile":
            if (!part.isMention) {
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
            break;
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
    } else {
      if (!currentAssistant) {
        currentAssistant = {
          id: `seq-${rec.seq}`,
          role: "assistant",
          text: null,
          items: [],
          attachments: [],
          streaming: false,
          error: null,
          notice: null,
        };
      }
      switch (ev.type) {
        case "workStart":
          currentAssistant.items.push({
            type: "work",
            id: `seq-${rec.seq}-work`,
            active: true,
            durationSeconds: null,
            stopped: false,
          });
          break;
        case "workStop": {
          let matched = false;
          for (let i = currentAssistant.items.length - 1; i >= 0; i -= 1) {
            const item = currentAssistant.items[i];
            if (item.type === "work" && item.active) {
              item.active = false;
              item.durationSeconds = ev.durationSeconds;
              item.stopped = ev.stopped;
              matched = true;
              break;
            }
          }
          if (!matched) {
            currentAssistant.items.push({
              type: "work",
              id: `seq-${rec.seq}-work`,
              active: false,
              durationSeconds: ev.durationSeconds,
              stopped: ev.stopped,
            });
          }
          break;
        }
        case "reasoningStop":
          if (ev.text && ev.text.trim().length > 0) {
            currentAssistant.items.push({
              type: "reasoning",
              id: `seq-${rec.seq}-reason`,
              text: ev.text,
              active: false,
              durationSeconds: ev.durationSeconds,
            });
          }
          break;
        case "textStop":
          if (ev.text && ev.text.length > 0) {
            currentAssistant.items.push({
              type: "text",
              id: `seq-${rec.seq}-text`,
              text: ev.text,
              active: false,
            });
          }
          break;
        case "toolCall": {
          const status: ToolStatus = ev.isError ? "error" : "done";
          currentAssistant.items.push({
            type: "toolCall",
            id: ev.id,
            name: ev.name,
            argumentsJson: JSON.stringify(ev.arguments ?? {}),
            display: ev.display,
            output: ev.output ?? null,
            status,
          });
          break;
        }
        case "compacted":
          currentAssistant.items.push({
            type: "compacted",
            id: ev.id,
            originalMessageCount: ev.originalMessageCount,
            ts: ev.ts,
          });
          break;
        case "notice":
          currentAssistant.notice = ev.message ? ev.message : null;
          break;
        case "error":
          currentAssistant.error = ev.message;
          break;
        default:
          break;
      }
    }
  }
  flush();

  for (const msg of messages) {
    for (const item of msg.items) {
      if (item.type === "work") {
        item.active = false;
      }
    }
  }
  return messages;
}

export class SessionEpoch {
  private counter = 0;

  next(): number {
    this.counter += 1;
    return this.counter;
  }

  current(): number {
    return this.counter;
  }

  isCurrent(token: number): boolean {
    return this.counter === token;
  }
}

export interface ApplyOutcome {
  patches: SessionPatch[];
  needsResync: boolean;
}

function sortAndDedupRecords(records: SessionRecord[]): SessionRecord[] {
  const sorted = [...records].sort((a, b) => a.seq - b.seq);
  const out: SessionRecord[] = [];
  let lastSeq: number | null = null;
  for (const rec of sorted) {
    if (rec.seq !== lastSeq) {
      out.push(rec);
      lastSeq = rec.seq;
    }
  }
  return out;
}

export class SessionLogState {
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
      messages: this.committedMessages,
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
    earliestSeq: number | null
  ): SessionPatch {
    const clean = sortAndDedupRecords(records);
    this.sessionId = sessionId;
    this.lastSeq = clean.length > 0 ? clean[clean.length - 1].seq : 0;
    this.earliestSeq = earliestSeq ?? (clean.length > 0 ? clean[0].seq : null);
    this.hasMore = hasMore;
    this.committedMessages = reduceRecords(clean);
    this.pendingAssistantRecords = [];
    this.optimisticUser = null;
    this.live = null;
    return this.resetPatch();
  }

  prependPage(
    olderRaw: SessionRecord[],
    hasMore: boolean,
    earliestSeq: number | null
  ): SessionPatch {
    let older = sortAndDedupRecords(olderRaw);
    if (this.earliestSeq !== null) {
      const bound = this.earliestSeq;
      older = older.filter((r) => r.seq < bound);
    }
    const prepended = reduceRecords(older);
    if (prepended.length > 0) {
      this.committedMessages = [...prepended, ...this.committedMessages];
    }
    this.earliestSeq =
      earliestSeq ?? (older.length > 0 ? older[0].seq : null) ?? this.earliestSeq;
    this.hasMore = hasMore;
    return {
      type: "historyPrepended",
      messages: prepended,
      hasMore: this.hasMore,
      earliestSeq: this.earliestSeq,
    };
  }

  beginOptimisticTurn(
    runId: string,
    text: string,
    attachments: AttachmentView[]
  ): SessionPatch[] {
    const trimmed = text.trim();
    const opt: ChatMessageView | null =
      trimmed.length > 0 || attachments.length > 0
        ? {
            id: `opt-${runId}`,
            role: "user",
            text: trimmed,
            items: [],
            attachments,
            streaming: false,
            error: null,
            notice: null,
          }
        : null;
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
    const activeView = snapshotToActiveTurn(snap);
    this.live = snap;
    return [
      { type: "optimisticUserSet", message: opt },
      { type: "activeTurnUpdated", turn: activeView },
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

  setTailError(message: string): SessionPatch {
    if (this.live) {
      this.live.error = message;
    }
    return { type: "sessionError", message };
  }

  private flushPendingAssistant(): ChatMessageView[] {
    if (this.pendingAssistantRecords.length === 0) return [];
    const batch = this.pendingAssistantRecords;
    this.pendingAssistantRecords = [];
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
        const { record } = event;
        if (record.seq <= this.lastSeq) return outcome;
        this.lastSeq = record.seq;
        if (this.earliestSeq === null) {
          this.earliestSeq = record.seq;
        }
        if (record.event.type === "user") {
          const committed = this.flushPendingAssistant();
          const userViews = reduceRecords([record]);
          this.committedMessages.push(...userViews);
          committed.push(...userViews);
          const clearedOpt = this.optimisticUser !== null;
          this.optimisticUser = null;
          if (clearedOpt) {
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
          this.pendingAssistantRecords.push(record);
        }
        break;
      }
      case "liveSnapshot": {
        const { snapshot } = event;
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
        this.lastSeq = Math.max(this.lastSeq, snapshot.baseSeq);
        if (snapshot.usage) {
          this.usage = snapshot.usage;
        }
        this.live = structuredClone(snapshot);
        outcome.patches.push({
          type: "activeTurnUpdated",
          turn: snapshotToActiveTurn(this.live),
        });
        break;
      }
      case "delta": {
        const { runId, rev, baseSeq, event: chatEvent } = event;
        if (chatEvent.type === "fileWritten") {
          outcome.patches.push({ type: "fileInvalidated", path: chatEvent.path });
        }
        if (chatEvent.type === "usage") {
          this.usage = {
            contextTokens: chatEvent.contextTokens,
            inputTokens: chatEvent.inputTokens,
            outputTokens: chatEvent.outputTokens,
            cachedTokens: chatEvent.cachedTokens,
            reasoningTokens: chatEvent.reasoningTokens,
          };
        }
        this.lastSeq = Math.max(this.lastSeq, baseSeq);

        if (this.live && this.live.runId === runId) {
          if (rev > 0 && rev <= this.live.rev) return outcome;
          if (this.live.rev > 0 && rev > this.live.rev + 1) {
            outcome.needsResync = true;
          }
        }

        if (!this.live || this.live.runId !== runId) {
          this.live = {
            runId,
            rev: 0,
            baseSeq,
            items: [],
            notice: null,
            error: null,
            usage: this.usage,
          };
        }

        const snap = this.live;
        let fastAppend: { isReasoning: boolean; idx: number; delta: string } | null = null;
        if (chatEvent.type === "textDelta" && chatEvent.text.length > 0) {
          const last = snap.items[snap.items.length - 1];
          if (last && last.type === "text" && last.active) {
            fastAppend = { isReasoning: false, idx: snap.items.length - 1, delta: chatEvent.text };
          }
        } else if (chatEvent.type === "reasoningDelta" && chatEvent.text.length > 0) {
          const last = snap.items[snap.items.length - 1];
          if (last && last.type === "reasoning" && last.active) {
            fastAppend = { isReasoning: true, idx: snap.items.length - 1, delta: chatEvent.text };
          }
        }

        applyEventToSnapshot(snap, chatEvent);
        snap.rev = Math.max(snap.rev, rev);
        snap.baseSeq = Math.max(snap.baseSeq, baseSeq);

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
        const clearedOpt = this.optimisticUser !== null;
        this.optimisticUser = null;
        this.live = null;
        if (clearedOpt) {
          outcome.patches.push({ type: "optimisticUserSet", message: null });
        }
        outcome.patches.push({
          type: "turnCommitted",
          runId: event.runId,
          messages: committed,
          lastSeq: this.lastSeq,
          usage: this.usage,
          stillStreaming: false,
        });
        break;
      }
      case "done": {
        this.lastSeq = Math.max(this.lastSeq, event.lastSeq);
        const committed = this.flushPendingAssistant();
        let err: string | null = null;
        if (!event.running) {
          err = this.live?.error ?? null;
          this.live = null;
        }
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
        if (err) {
          outcome.patches.push({ type: "sessionError", message: err });
        }
        break;
      }
    }
    return outcome;
  }
}
