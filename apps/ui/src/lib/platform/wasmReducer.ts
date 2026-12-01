import initWasm, { WasmSessionState } from "../wasm/orch_client_core";
import type {
  AttachmentView,
  SessionPatch,
  SessionRecord,
  SessionStreamEvent,
} from "../generated";

export interface ApplyOutcome {
  patches: SessionPatch[];
  needsResync: boolean;
}

let wasmReady: Promise<void> | null = null;

export function ensureWasmReady(): Promise<void> {
  if (!wasmReady) {
    wasmReady = initWasm().then(() => undefined);
  }
  return wasmReady;
}

export class SessionEpoch {
  private value = 0;

  current(): number {
    return this.value;
  }

  next(): number {
    this.value += 1;
    return this.value;
  }

  isCurrent(expected: number): boolean {
    return this.value === expected;
  }
}

export class WasmReducer {
  private state: WasmSessionState | null = null;

  private async ensureState(): Promise<WasmSessionState> {
    await ensureWasmReady();
    if (!this.state) {
      this.state = new WasmSessionState();
    }
    return this.state;
  }

  get lastSeq(): number {
    return this.state ? this.state.lastSeq() : 0;
  }

  get earliestSeq(): number | null {
    const val = this.state ? this.state.earliestSeq() : undefined;
    return val === undefined ? null : val;
  }

  get hasMore(): boolean {
    return this.state ? this.state.hasMore() : false;
  }

  async reset(): Promise<SessionPatch> {
    return (await this.ensureState()).reset() as SessionPatch;
  }

  async resetPatch(): Promise<SessionPatch> {
    return (await this.ensureState()).resetPatch() as SessionPatch;
  }

  async loadPage(
    sessionId: string,
    records: SessionRecord[],
    hasMore: boolean,
    earliestSeq: number | null
  ): Promise<SessionPatch> {
    return (await this.ensureState()).loadPage(
      sessionId,
      records,
      hasMore,
      earliestSeq ?? undefined
    ) as SessionPatch;
  }

  async prependPage(
    older: SessionRecord[],
    hasMore: boolean,
    earliestSeq: number | null
  ): Promise<SessionPatch> {
    return (await this.ensureState()).prependPage(
      older,
      hasMore,
      earliestSeq ?? undefined
    ) as SessionPatch;
  }

  async beginOptimisticTurn(
    runId: string,
    text: string,
    attachments: AttachmentView[]
  ): Promise<SessionPatch[]> {
    return (await this.ensureState()).beginOptimisticTurn(
      runId,
      text,
      attachments
    ) as SessionPatch[];
  }

  async setTailError(message: string): Promise<SessionPatch> {
    return (await this.ensureState()).setTailError(message) as SessionPatch;
  }

  applyStreamEventJsonSync(rawJson: string): ApplyOutcome {
    if (!this.state) return { patches: [], needsResync: true };
    return this.state.applyStreamEventJson(rawJson) as ApplyOutcome;
  }

  async applyStreamEvent(event: SessionStreamEvent): Promise<ApplyOutcome> {
    return (await this.ensureState()).applyStreamEvent(event) as ApplyOutcome;
  }
}
