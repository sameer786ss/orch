import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { native } from "../../lib/native";
import { errorMessage, newId } from "../../lib/transport";
import { useWorkspaceStore, workspaceMode } from "../../lib/workspaces";

const THEME = {
  background: "#0a0909",
  foreground: "#d6d3d1",
  cursor: "#fd4518",
  cursorAccent: "#0a0909",
  selectionBackground: "rgba(253, 69, 24, 0.28)",
  black: "#171616",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#f5b942",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#38bdf8",
  white: "#d6d3d1",
  brightBlack: "#706b68",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fcd34d",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#7dd3fc",
  brightWhite: "#f6f4f3",
};

export function TerminalView({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const currentProject = useWorkspaceStore((s) => s.current);
  const scratchPath = useWorkspaceStore((s) => s.scratchPath);
  const target = workspaceMode(currentProject);
  const workspace = currentProject?.path ?? scratchPath;

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const sessionId = `${id}:${newId()}`;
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
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      webgl.dispose();
    });
    term.loadAddon(webgl);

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
    let ptyResizeTimer: number | undefined;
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
        window.clearTimeout(ptyResizeTimer);
        ptyResizeTimer = window.setTimeout(() => {
          if (disposed) return;
          void native.terminalResize(sessionId, cols, rows).catch(() => undefined);
        }, 80);
      });
    });
    observer.observe(container);

    return () => {
      disposed = true;
      pendingInput.length = 0;
      pendingResize = null;
      cancelAnimationFrame(raf);
      window.clearTimeout(ptyResizeTimer);
      input.dispose();
      observer.disconnect();
      webgl.dispose();
      if (opened) void native.terminalClose(sessionId).catch(() => undefined);
      term.dispose();
    };
  }, [id, workspace, target]);

  return <div className="term" ref={ref} />;
}
