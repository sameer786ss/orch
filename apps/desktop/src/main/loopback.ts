import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const LOOPBACK_TIMEOUT_MS = 10 * 60 * 1000;

function renderLoopbackHtml(message: string): string {
  return (
    "<!doctype html><html><head><meta charset='utf-8'><title>Orch</title></head>" +
    "<body style='background:#0a0909;color:#e7e5e4;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'>" +
    `<p>${message}</p></body></html>`
  );
}

export interface LoopbackListener {
  url: string;
  close: () => void;
}

export async function startOneShotLoopback(opts: {
  path: string;
  htmlMessage: string;
  onCallback: (searchParams: URLSearchParams) => void;
}): Promise<LoopbackListener> {
  let server: Server | null = null;
  let timer: NodeJS.Timeout | null = null;

  const close = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (server) {
      const target = server;
      server = null;
      try {
        target.closeAllConnections?.();
        target.close();
      } catch {
      }
    }
  };

  const srv = createServer((req, res) => {
    if (req.method !== "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    if (reqUrl.pathname !== opts.path) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(renderLoopbackHtml(opts.htmlMessage));
    close();
    opts.onCallback(reqUrl.searchParams);
  });

  srv.on("error", () => {
    close();
  });

  server = srv;

  const port = await new Promise<number>((resolve, reject) => {
    const onStartupError = (err: Error) => {
      close();
      reject(err);
    };
    srv.once("error", onStartupError);
    srv.listen(0, "127.0.0.1", () => {
      srv.off("error", onStartupError);
      const addr = srv.address() as AddressInfo | null;
      if (!addr) {
        close();
        reject(new Error("Loopback server failed to bind"));
        return;
      }
      resolve(addr.port);
    });
  });

  timer = setTimeout(close, LOOPBACK_TIMEOUT_MS);
  timer.unref();

  return {
    url: `http://127.0.0.1:${port}${opts.path}`,
    close,
  };
}
