import type {
  AttachmentView,
  AuthExchangeResponse,
  BlobRef,
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudFileListResponse,
  CloudProjectDto,
  ConnectorDto,
  DictationEvent,
  SessionPageResponse,
  SessionPatch,
  UserEvent,
} from "../generated";
import type { OrchClient, OrchTarget, TerminalEvent } from "./types";

export type { OrchClient, OrchTarget };

export interface PkceChallenge {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}

export interface FirebaseRefreshResponse {
  idToken: string;
  refreshToken: string;
}

interface RpcResp {
  id?: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
  channel?: "stream" | "streamError" | "userEvent" | "terminal" | "dictation";
  streamId?: number;
  patch?: SessionPatch;
  message?: string;
  event?: unknown;
  termId?: string;
  kind?: string;
  payload?: unknown;
}

export class OrchWorkerClient implements OrchClient {
  private worker: Worker;
  private ready: Promise<void>;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private streamHandlers = new Map<
    number,
    { onPatch: (patch: SessionPatch) => void; onError?: (msg: string) => void }
  >();
  private userEventHandler: ((ev: UserEvent) => void) | null = null;
  private terminalHandlers = new Map<
    string,
    { onEvent: (evt: TerminalEvent) => void; decoder: TextDecoder }
  >();
  private dictationHandler: ((evt: DictationEvent) => void) | null = null;

  constructor(gatewayBaseUrl: string) {
    this.worker = new Worker(new URL("./orchWorker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent<RpcResp>) => this.handleMessage(ev.data);
    this.ready = this.rawCall("init", [gatewayBaseUrl]).then(() => undefined);
  }

  private handleMessage(msg: RpcResp) {
    if (msg.channel === "stream" && msg.streamId !== undefined && msg.patch) {
      this.streamHandlers.get(msg.streamId)?.onPatch(msg.patch);
      return;
    }
    if (msg.channel === "streamError" && msg.streamId !== undefined && msg.message) {
      this.streamHandlers.get(msg.streamId)?.onError?.(msg.message);
      return;
    }
    if (msg.channel === "userEvent" && msg.event) {
      this.userEventHandler?.(msg.event as UserEvent);
      return;
    }
    if (msg.channel === "terminal" && msg.termId) {
      const entry = this.terminalHandlers.get(msg.termId);
      if (!entry) return;
      if (msg.kind === "data" && msg.payload instanceof ArrayBuffer) {
        const text = entry.decoder.decode(msg.payload, { stream: true });
        if (text) entry.onEvent({ type: "data", data: text });
      } else if (msg.kind === "text" && typeof msg.payload === "string") {
        try {
          const parsed = JSON.parse(msg.payload) as { type?: string; message?: string };
          if (parsed.type === "exit") entry.onEvent({ type: "exit" });
          else if (parsed.type === "error" && parsed.message) {
            entry.onEvent({ type: "error", message: parsed.message });
          }
        } catch {
        }
      } else if (msg.kind === "error" && typeof msg.payload === "string") {
        entry.onEvent({ type: "error", message: msg.payload });
      } else if (msg.kind === "exit") {
        const tail = entry.decoder.decode();
        if (tail) entry.onEvent({ type: "data", data: tail });
        entry.onEvent({ type: "exit" });
        this.terminalHandlers.delete(msg.termId);
      }
      return;
    }
    if (msg.channel === "dictation") {
      const ev = msg.event as DictationEvent | null | undefined;
      if (!ev) return;
      const handler = this.dictationHandler;
      if (ev.type === "stopped" || ev.type === "error") {
        this.dictationHandler = null;
      }
      handler?.(ev);
      return;
    }
    if (msg.id !== undefined) {
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.ok) waiter.resolve(msg.result);
      else waiter.reject(new Error(msg.error || "Worker error"));
    }
  }

  private rawCall<T>(method: string, args: unknown[], transfer?: Transferable[]): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      if (transfer && transfer.length > 0) {
        this.worker.postMessage({ id, method, args }, transfer);
      } else {
        this.worker.postMessage({ id, method, args });
      }
    });
  }

  private async call<T>(method: string, args: unknown[] = [], transfer?: Transferable[]): Promise<T> {
    await this.ready;
    return this.rawCall<T>(method, args, transfer);
  }

  setCloudToken = (token: string) => this.call<void>("setCloudToken", [token]);

  generatePkce = () => this.call<PkceChallenge>("generatePkce");
  buildSigninUrl = (
    webBase: string,
    platform: string,
    redirectUri: string,
    codeChallenge: string,
    state: string,
  ) =>
    this.call<string>("buildSigninUrl", [webBase, platform, redirectUri, codeChallenge, state]);
  exchangeAuthCode = (code: string, codeVerifier: string) =>
    this.call<AuthExchangeResponse>("exchangeAuthCode", [code, codeVerifier]);
  refreshAuthToken = (firebaseApiKey: string, refreshToken: string) =>
    this.call<FirebaseRefreshResponse>("refreshAuthToken", [firebaseApiKey, refreshToken]);
  jwtExpiry = (token: string) => this.call<number | null>("jwtExpiry", [token]);

  bootstrap = () => this.call<BootstrapResponse>("bootstrap");
  budget = () => this.call<BudgetDto>("budget");
  connectorsList = () => this.call<ConnectorDto[]>("connectorsList");
  connectorConnect = (toolkit: string, platform: string) =>
    this.call<string>("connectorConnect", [toolkit, platform]);
  connectorDisconnect = (toolkit: string) => this.call<void>("connectorDisconnect", [toolkit]);

  projectsList = (_target: OrchTarget) => this.call<CloudProjectDto[]>("projectsList");
  projectCreate = (
    _target: OrchTarget,
    name: string,
    path: string | null,
    repoUrl: string | null,
  ) => this.call<CloudProjectDto>("projectCreate", [name, path, repoUrl]);
  projectDelete = (_target: OrchTarget, projectId: string) =>
    this.call<void>("projectDelete", [projectId]);

  sessionsList = (
    _target: OrchTarget,
    workspace: string | null,
    limit: number | null,
    cursor: string | null,
  ) => this.call<SessionPageResponse>("sessionsList", [workspace, limit, cursor]);
  sessionDelete = (_target: OrchTarget, sessionId: string) =>
    this.call<void>("sessionDelete", [sessionId]);
  sessionReset = () => this.call<SessionPatch>("sessionReset");
  sessionLoad = (_target: OrchTarget, sessionId: string, limit: number) =>
    this.call<SessionPatch>("sessionLoad", [sessionId, limit]);
  sessionLoadEarlier = (_target: OrchTarget, sessionId: string, limit: number) =>
    this.call<SessionPatch>("sessionLoadEarlier", [sessionId, limit]);
  beginOptimisticTurn = (runId: string, text: string, attachments: AttachmentView[]) =>
    this.call<SessionPatch[]>("beginOptimisticTurn", [runId, text, attachments]);
  setTailError = (message: string) => this.call<SessionPatch>("setTailError", [message]);
  stopSessionStream = () => this.call<void>("stopSessionStream");
  chatCancel = (_target: OrchTarget, sessionId: string) =>
    this.call<void>("chatCancel", [sessionId]);

  async chatSend(
    _target: OrchTarget,
    request: unknown,
    onPatch: (patch: SessionPatch) => void,
    onError?: (msg: string) => void,
  ): Promise<void> {
    const streamId = this.nextId++;
    this.streamHandlers.set(streamId, { onPatch, onError });
    try {
      await this.call<void>("chatSend", [request, streamId]);
    } finally {
      this.streamHandlers.delete(streamId);
    }
  }

  async chatFollow(
    _target: OrchTarget,
    sessionId: string,
    onPatch: (patch: SessionPatch) => void,
    onError?: (msg: string) => void,
  ): Promise<void> {
    const streamId = this.nextId++;
    this.streamHandlers.set(streamId, { onPatch, onError });
    try {
      await this.call<void>("chatFollow", [sessionId, streamId]);
    } finally {
      this.streamHandlers.delete(streamId);
    }
  }

  userEventsStart(_target: OrchTarget, onEvent: (ev: UserEvent) => void): Promise<void> {
    this.userEventHandler = onEvent;
    return this.call<void>("userEventsStart");
  }

  userEventsStop(_target: OrchTarget): Promise<void> {
    this.userEventHandler = null;
    return this.call<void>("userEventsStop");
  }

  filesList = (_target: OrchTarget, workspace: string, query: string, limit: number) =>
    this.call<CloudFileListResponse>("filesList", [workspace, query, limit]);
  filesTree = (_target: OrchTarget, workspace: string, path: string) =>
    this.call<CloudDirListing>("filesTree", [workspace, path]);
  fileReadText = (_target: OrchTarget, workspace: string, path: string) =>
    this.call<CloudFileContent>("fileReadText", [workspace, path]);
  fileReadBinary = (_target: OrchTarget, workspace: string, path: string) =>
    this.call<ArrayBuffer>("fileReadBinary", [workspace, path]);

  blobUpload = (_target: OrchTarget, bytes: ArrayBuffer, mimeType: string, name: string) =>
    this.call<BlobRef>("blobUpload", [bytes, mimeType, name], [bytes]);
  blobDownload = (_target: OrchTarget, blobId: string) =>
    this.call<ArrayBuffer>("blobDownload", [blobId]);

  async terminalOpen(
    _target: OrchTarget,
    id: string,
    workspace: string,
    cols: number,
    rows: number,
    onEvent: (evt: TerminalEvent) => void,
  ): Promise<void> {
    this.terminalHandlers.set(id, { onEvent, decoder: new TextDecoder() });
    try {
      await this.call<void>("terminalOpen", [id, workspace, cols, rows]);
    } catch (err) {
      this.terminalHandlers.delete(id);
      throw err;
    }
  }

  terminalWrite(id: string, data: string): Promise<void> {
    const buf = new TextEncoder().encode(data).buffer;
    return this.call<void>("terminalWrite", [id, buf], [buf]);
  }

  terminalResize = (id: string, cols: number, rows: number) =>
    this.call<void>("terminalResize", [id, cols, rows]);

  terminalClose(id: string): Promise<void> {
    this.terminalHandlers.delete(id);
    return this.call<void>("terminalClose", [id]);
  }

  async dictationStart(
    lang: string,
    onEvent: (evt: DictationEvent) => void,
  ): Promise<void> {
    this.dictationHandler = onEvent;
    try {
      await this.call<void>("dictationStart", [lang]);
    } catch (err) {
      this.dictationHandler = null;
      throw err;
    }
  }

  dictationPushPcm(pcm16: ArrayBuffer): void {
    void this.call<void>("dictationPushPcm", [pcm16], [pcm16]).catch(() => {});
  }

  dictationStop(): void {
    void this.call<void>("dictationStop").catch(() => {});
  }

  dictationCancel(): void {
    this.dictationHandler = null;
    void this.call<void>("dictationCancel").catch(() => {});
  }
}

let sharedWorker: OrchWorkerClient | null = null;
let sharedBaseUrl: string | null = null;

export function getOrchWorker(gatewayBaseUrl: string): OrchWorkerClient {
  const normalized = gatewayBaseUrl.replace(/\/+$/, "");
  if (!sharedWorker || sharedBaseUrl !== normalized) {
    sharedWorker = new OrchWorkerClient(normalized);
    sharedBaseUrl = normalized;
  }
  return sharedWorker;
}
