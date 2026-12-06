import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { native } from "../../lib/native";
import { errorMessage, newId } from "../../lib/transport";
import { useWorkspaceStore, workspaceMode } from "../../lib/workspaces";

const THEME = {
  background: "#0a0a0a",
  foreground: "#d4d4d8",
  cursor: "#d4d4d8",
  cursorAccent: "#0a0a0a",
  selectionBackground: "rgba(74, 158, 255, 0.3)",
  black: "#181818",
  red: "#f2736b",
  green: "#6fc48e",
  yellow: "#e6b45c",
  blue: "#4a9eff",
  magenta: "#c08adf",
  cyan: "#5ec8d8",
  white: "#d4d4d8",
  brightBlack: "#71717a",
  brightRed: "#ff8f86",
  brightGreen: "#8bd7a6",
  brightYellow: "#f0c878",
  brightBlue: "#79b8ff",
  brightMagenta: "#d2a8ff",
  brightCyan: "#8adbe6",
  brightWhite: "#f4f4f5",
};

export function TerminalView({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const sessionId = `${id}:${newId()}`;
    const ws = useWorkspaceStore.getState();
    const target = workspaceMode(ws.current);
    const workspace = ws.activePath();
    let disposed = false;
    let opened = false;
    const pendingInput: string[] = [];
    let pendingResize: { cols: number; rows: number } | null = null;

    const term = new Terminal({
      fontSize: 13,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono").trim(),
      lineHeight: 1.38,
      cursorBlink: false,
      scrollback: 5000,
      theme: THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);

    const safeFit = () => {
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return false;
      fit.fit();
      return true;
    };
    safeFit();

    native
      .openTerminal(target, sessionId, workspace, term.cols, term.rows, (event) => {
        if (disposed) return;
        if (event.type === "data") term.write(event.data);
        else if (event.type === "error") term.write(`\r\n\x1b[31m${event.message}\x1b[0m\r\n`);
        else term.write("\r\n\x1b[90m[process exited]\x1b[0m\r\n");
      })
      .then(async () => {
        opened = true;
        if (disposed) {
          void native.terminalClose(sessionId).catch(() => undefined);
          return;
        }
        if (pendingResize) {
          const { cols: c, rows: r } = pendingResize;
          pendingResize = null;
          await native.terminalResize(sessionId, c, r).catch(() => undefined);
        }
        while (!disposed && pendingInput.length > 0) {
          const chunk = pendingInput.shift()!;
          await native.terminalWrite(sessionId, chunk).catch(() => undefined);
        }
      })
      .catch((e) => !disposed && term.write(`\r\n\x1b[31m${errorMessage(e)}\x1b[0m\r\n`));

    const input = term.onData((data) => {
      if (disposed) return;
      if (!opened) {
        pendingInput.push(data);
        return;
      }
      void native.terminalWrite(sessionId, data).catch(() => undefined);
    });

    let cols = term.cols;
    let rows = term.rows;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      if (disposed) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (disposed || !safeFit()) return;
        if (term.cols === cols && term.rows === rows) return;
        cols = term.cols;
        rows = term.rows;
        if (!opened) {
          pendingResize = { cols, rows };
          return;
        }
        void native.terminalResize(sessionId, cols, rows).catch(() => undefined);
      });
    });
    observer.observe(container);

    return () => {
      disposed = true;
      pendingInput.length = 0;
      pendingResize = null;
      cancelAnimationFrame(raf);
      input.dispose();
      observer.disconnect();
      if (opened) void native.terminalClose(sessionId).catch(() => undefined);
      term.dispose();
    };
  }, [id]);

  return <div className="term" ref={ref} />;
}
