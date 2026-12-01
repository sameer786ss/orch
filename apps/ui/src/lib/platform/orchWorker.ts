import initWasm, { WasmOrchClient } from "../wasm/orch_client_core";

type RpcReq = {
  id: number;
  method: string;
  args: unknown[];
};

let initPromise: Promise<void> | null = null;
let client: WasmOrchClient | null = null;

async function ensureClient(gatewayBaseUrl?: string): Promise<WasmOrchClient> {
  if (!initPromise) {
    initPromise = initWasm().then(() => undefined);
  }
  await initPromise;
  if (!client) {
    if (!gatewayBaseUrl) throw new Error("Client worker not initialized");
    client = new WasmOrchClient(gatewayBaseUrl);
  }
  return client;
}

const workerScope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

function post(msg: unknown, transfer?: Transferable[]) {
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(msg, transfer);
  } else {
    workerScope.postMessage(msg);
  }
}

self.onmessage = async (event: MessageEvent<RpcReq>) => {
  const { id, method, args } = event.data;
  try {
    if (method === "init") {
      await ensureClient(String(args[0]));
      post({ id, ok: true, result: null });
      return;
    }

    const c = await ensureClient();
    let result: unknown = null;
    let transfer: Transferable[] | undefined;

    switch (method) {
      case "setCloudToken":
        c.setCloudToken(String(args[0]));
        break;
      case "setLocalOrchd":
        c.setLocalOrchd(String(args[0]), String(args[1]));
        break;
      case "clearLocalOrchd":
        c.clearLocalOrchd();
        break;
      case "generatePkce":
        result = c.generatePkce();
        break;
      case "buildSigninUrl":
        result = c.buildSigninUrl(
          String(args[0]),
          String(args[1]),
          String(args[2]),
          String(args[3]),
          String(args[4]),
        );
        break;
      case "exchangeAuthCode":
        result = await c.exchangeAuthCode(String(args[0]), String(args[1]));
        break;
      case "refreshAuthToken":
        result = await c.refreshAuthToken(String(args[0]), String(args[1]));
        break;
      case "jwtExpiry":
        result = c.jwtExpiry(String(args[0])) ?? null;
        break;
      case "bootstrap":
        result = await c.bootstrap();
        break;
      case "budget":
        result = await c.budget();
        break;
      case "connectorsList":
        result = await c.connectorsList();
        break;
      case "connectorConnect":
        result = await c.connectorConnect(String(args[0]), String(args[1]));
        break;
      case "connectorDisconnect":
        await c.connectorDisconnect(String(args[0]));
        break;
      case "projectsList":
        result = await c.projectsList(String(args[0]));
        break;
      case "projectCreate":
        result = await c.projectCreate(
          String(args[0]),
          String(args[1]),
          (args[2] as string | null) ?? undefined,
          (args[3] as string | null) ?? undefined,
        );
        break;
      case "projectDelete":
        await c.projectDelete(String(args[0]), String(args[1]));
        break;
      case "sessionsList":
        result = await c.sessionsList(
          String(args[0]),
          (args[1] as string | null) ?? undefined,
          (args[2] as number | null) ?? undefined,
          (args[3] as string | null) ?? undefined,
        );
        break;
      case "sessionDelete":
        await c.sessionDelete(String(args[0]), String(args[1]));
        break;
      case "sessionReset":
        result = c.sessionReset();
        break;
      case "sessionViewState":
        result = c.sessionViewState();
        break;
      case "sessionLoad":
        result = await c.sessionLoad(String(args[0]), String(args[1]), Number(args[2]));
        break;
      case "sessionLoadEarlier":
        result = await c.sessionLoadEarlier(String(args[0]), String(args[1]), Number(args[2]));
        break;
      case "beginOptimisticTurn":
        result = c.beginOptimisticTurn(String(args[0]), String(args[1]), args[2]);
        break;
      case "abortOptimisticTurn":
        result = c.abortOptimisticTurn();
        break;
      case "setTailError":
        result = c.setTailError(String(args[0]));
        break;
      case "stopSessionStream":
        c.stopSessionStream();
        break;
      case "chatCancel":
        await c.chatCancel(String(args[0]), String(args[1]));
        break;
      case "chatSend": {
        const streamId = Number(args[2]);
        await c.chatSend(
          String(args[0]),
          args[1],
          (patch: unknown) => post({ channel: "stream", streamId, patch }),
          (message: string) => post({ channel: "streamError", streamId, message }),
        );
        break;
      }
      case "chatFollow": {
        const streamId = Number(args[2]);
        await c.chatFollow(
          String(args[0]),
          String(args[1]),
          (patch: unknown) => post({ channel: "stream", streamId, patch }),
          (message: string) => post({ channel: "streamError", streamId, message }),
        );
        break;
      }
      case "userEventsStart": {
        const target = String(args[0]);
        c.userEventsStart(target, (ev: unknown) => post({ channel: "userEvent", target, event: ev }));
        break;
      }
      case "userEventsStop":
        c.userEventsStop(String(args[0]));
        break;
      case "filesList":
        result = await c.filesList(
          String(args[0]),
          String(args[1]),
          String(args[2]),
          Number(args[3]),
        );
        break;
      case "filesTree":
        result = await c.filesTree(String(args[0]), String(args[1]), String(args[2]));
        break;
      case "fileReadText":
        result = await c.fileReadText(String(args[0]), String(args[1]), String(args[2]));
        break;
      case "fileReadBinary": {
        const bytes = await c.fileReadBinary(String(args[0]), String(args[1]), String(args[2]));
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        result = buf;
        transfer = [buf];
        break;
      }
      case "blobUpload": {
        const bytes = new Uint8Array(args[1] as ArrayBuffer);
        result = await c.blobUpload(String(args[0]), bytes, String(args[2]), String(args[3]));
        break;
      }
      case "blobDownload": {
        const bytes = await c.blobDownload(String(args[0]), String(args[1]));
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        result = buf;
        transfer = [buf];
        break;
      }
      case "terminalOpen": {
        const termId = String(args[1]);
        await c.terminalOpen(
          String(args[0]),
          termId,
          String(args[2]),
          Number(args[3]),
          Number(args[4]),
          (kind: string, payload: unknown) => {
            if (kind === "data" && payload instanceof Uint8Array) {
              const buf = payload.buffer.slice(
                payload.byteOffset,
                payload.byteOffset + payload.byteLength,
              );
              post({ channel: "terminal", termId, kind, payload: buf }, [buf]);
            } else {
              post({ channel: "terminal", termId, kind, payload });
            }
          },
        );
        break;
      }
      case "terminalWrite":
        c.terminalWrite(String(args[0]), new Uint8Array(args[1] as ArrayBuffer));
        break;
      case "terminalResize":
        c.terminalResize(String(args[0]), Number(args[1]), Number(args[2]));
        break;
      case "terminalClose":
        c.terminalClose(String(args[0]));
        break;
      case "dictationStart":
        await c.dictationStart(String(args[0]), (ev: unknown) =>
          post({ channel: "dictation", event: ev }),
        );
        break;
      case "dictationPushPcm":
        c.dictationPushPcm(new Uint8Array(args[0] as ArrayBuffer));
        break;
      case "dictationStop":
        c.dictationStop();
        break;
      case "dictationCancel":
        c.dictationCancel();
        break;
      default:
        throw new Error(`Unknown worker method: ${method}`);
    }

    post({ id, ok: true, result }, transfer);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({ id, ok: false, error: message });
  }
};
