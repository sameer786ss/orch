import type { net } from "electron";

type NetFetch = typeof net.fetch;
type NetFetchInit = Parameters<NetFetch>[1];

/**
 * Adapts Electron's `net.fetch` to `globalThis.fetch`, unwrapping Node `Request`
 * instances into plain `(url, init)` so Undici stream bodies are buffered cleanly.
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
      return netFetch(input.url, reqInit as unknown as NetFetchInit) as unknown as Promise<Response>;
    }

    return netFetch(
      typeof input === "string" ? input : input.toString(),
      init as NetFetchInit,
    ) as unknown as Promise<Response>;
  };
}
