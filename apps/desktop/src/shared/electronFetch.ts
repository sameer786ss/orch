import type { net } from "electron";

type NetFetch = typeof net.fetch;
type NetFetchInit = Parameters<NetFetch>[1];

const RETRY_DELAY_MS = 400;

function causeDetail(err: unknown): string {
  const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (typeof cause === "object" && cause !== null && "code" in cause) {
    return String((cause as { code: unknown }).code);
  }
  return "";
}

/**
 * Electron's `net.fetch` rejects with a bare `TypeError: Failed to fetch` and keeps the
 * real reason (net::ERR_*, TLS, DNS) in `cause`. Surface it so callers can report it.
 */
function withNetworkDetail(err: unknown, url: string): unknown {
  if (!(err instanceof Error) || err.name === "AbortError") return err;
  const detail = causeDetail(err);
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
  }
  const message = `${err.message} [${host}]${detail ? ` (${detail})` : ""}`;
  const wrapped = new Error(message, { cause: err });
  wrapped.name = err.name;
  return wrapped;
}

function isTransientNetworkError(err: unknown): boolean {
  return err instanceof TypeError && err.name !== "AbortError";
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function run(
  netFetch: NetFetch,
  url: string,
  init: NetFetchInit,
  method: string,
): Promise<Response> {
  const signal = (init as { signal?: AbortSignal | null } | undefined)?.signal;
  const idempotent = method === "GET" || method === "HEAD";
  try {
    return (await netFetch(url, init)) as unknown as Response;
  } catch (err) {
    if (idempotent && isTransientNetworkError(err) && !signal?.aborted) {
      await sleep(RETRY_DELAY_MS, signal);
      if (!signal?.aborted) {
        try {
          return (await netFetch(url, init)) as unknown as Response;
        } catch (retryErr) {
          throw withNetworkDetail(retryErr, url);
        }
      }
    }
    throw withNetworkDetail(err, url);
  }
}

/**
 * Adapts Electron's `net.fetch` to `globalThis.fetch`, unwrapping Node `Request`
 * instances into plain `(url, init)` so Undici stream bodies are buffered cleanly.
 * Network failures keep their underlying reason, and idempotent requests retry once.
 */
export function createElectronFetch(netFetch: NetFetch): typeof globalThis.fetch {
  return async (input, init) => {
    if (input instanceof Request) {
      const headers = new Headers(input.headers);
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      }
      const method = init?.method ?? input.method;
      const hasBody =
        init?.body !== undefined ||
        (input.body !== null && method !== "GET" && method !== "HEAD");
      const body =
        init?.body !== undefined
          ? init.body
          : hasBody
            ? new Uint8Array(await input.arrayBuffer())
            : undefined;

      const reqInit = {
        method,
        headers: Array.from(headers.entries()),
        ...(body !== undefined ? { body } : {}),
        redirect: init?.redirect ?? input.redirect,
        signal: init?.signal ?? input.signal,
      };
      return run(netFetch, input.url, reqInit as unknown as NetFetchInit, method);
    }

    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    return run(netFetch, url, init as NetFetchInit, method);
  };
}
