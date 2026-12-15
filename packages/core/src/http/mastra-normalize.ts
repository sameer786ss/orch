import {
  normalizeControllerEvent,
  normalizeMastraMessages,
  normalizeSessionState,
  type MastraLikeMessage,
} from "@orch/protocol";
import type { Context } from "hono";

function processSseFrame(frame: string): string | null {
  if (!frame.trim()) return null;

  const lines = frame.split(/\r?\n/);
  const metaLines: string[] = [];
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("data:")) {
      const val = line.slice(5);
      dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
    } else if (line.length > 0) {
      metaLines.push(line);
    }
  }

  if (dataLines.length === 0) {
    return `${frame}\n\n`;
  }

  const rawData = dataLines.join("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return `${frame}\n\n`;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return `${frame}\n\n`;
  }

  const normalized = normalizeControllerEvent(parsed as Record<string, unknown>);
  if (!normalized) {
    return null;
  }

  const outLines = [...metaLines, `data: ${JSON.stringify(normalized)}`];
  return `${outLines.join("\n")}\n\n`;
}

export function createNormalizedMastraSseStream(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();
  let buffer = "";

  const emitCompleteFrames = (
    controller: TransformStreamDefaultController<Uint8Array>,
  ) => {
    const boundary = /\r?\n\r?\n/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = boundary.exec(buffer)) !== null) {
      const frame = buffer.slice(lastIndex, match.index);
      lastIndex = match.index + match[0].length;
      const out = processSseFrame(frame);
      if (out !== null) {
        controller.enqueue(encoder.encode(out));
      }
    }
    if (lastIndex > 0) {
      buffer = buffer.slice(lastIndex);
    }
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      emitCompleteFrames(controller);
    },
    flush(controller) {
      buffer += decoder.decode();
      emitCompleteFrames(controller);
      if (buffer.trim()) {
        const out = processSseFrame(buffer);
        if (out !== null) {
          controller.enqueue(encoder.encode(out));
        }
      }
      buffer = "";
    },
  });
}

function replaceJsonResponse(res: Response, body: unknown): Response {
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export async function normalizeMastraMessagesResponse(c: Context): Promise<void> {
  if (c.req.method !== "GET" || !c.res || !c.res.ok) return;
  const contentType = c.res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return;

  let body: unknown;
  try {
    body = await c.res.clone().json();
  } catch {
    return;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.messages)) return;

  const normalized = normalizeMastraMessages(record.messages as MastraLikeMessage[]);
  c.res = replaceJsonResponse(c.res, {
    ...record,
    messages: normalized,
  });
}

export async function normalizeMastraSessionStateResponse(
  c: Context,
  getContextUsage?: (threadId: string) => Promise<unknown>,
): Promise<void> {
  if (c.req.method !== "GET" || !c.res || !c.res.ok) return;
  const contentType = c.res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return;

  let body: unknown;
  try {
    body = await c.res.clone().json();
  } catch {
    return;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  let normalized = normalizeSessionState(record);
  if (getContextUsage && typeof record.threadId === "string" && record.threadId) {
    const contextUsage = await getContextUsage(record.threadId).catch(() => undefined);
    if (contextUsage && typeof contextUsage === "object") {
      normalized = { ...normalized, contextUsage };
    }
  }
  if (normalized === record) return;
  c.res = replaceJsonResponse(c.res, normalized);
}

export function normalizeMastraEventsResponse(c: Context): void {
  if (c.req.method !== "GET" || !c.res || !c.res.ok || !c.res.body) return;
  const contentType = c.res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) return;

  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  headers.set("x-accel-buffering", "no");

  c.res = new Response(c.res.body.pipeThrough(createNormalizedMastraSseStream()), {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
  });
}
