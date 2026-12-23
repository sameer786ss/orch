import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { runtime } from "../../lib/runtime";
import { errorMessage, newId } from "../../lib/transport";
import { useCurrentWorkspace } from "../../lib/workspaces";

function readTerminalTheme() {
  const styles = getComputedStyle(document.documentElement);
  const bg = styles.getPropertyValue("--code-bg").trim() || "#151413";
  const fg = styles.getPropertyValue("--code-fg").trim() || "#d6d3d1";
  const mono = styles.getPropertyValue("--mono").trim();
  return {
    fontFamily:
      mono || 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, "Cascadia Mono", Consolas, monospace',
    theme: {
      background: bg,
      foreground: fg,
      cursor: "#e7e5e4",
      cursorAccent: bg,
      selectionBackground: "rgba(255, 255, 255, 0.16)",
      black: "#171616",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#f5b942",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#38bdf8",
      white: fg,
      brightBlack: "#706b68",
      brightRed: "#fca5a5",
      brightGreen: "#86efac",
      brightYellow: "#fcd34d",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#7dd3fc",
      brightWhite: "#f6f4f3",
    },
  };
}

export function TerminalView({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { workspacePath } = useCurrentWorkspace();
  const initialWorkspaceRef = useRef(workspacePath);

  useEffect(() => {
    const workspace = initialWorkspaceRef.current;
    const container = ref.current;
    if (!container) return;
    const sessionId = `${id}:${newId()}`;
    const { fontFamily, theme } = readTerminalTheme();
    let disposed = false;
    let opened = false;
    const pendingInput: string[] = [];
    let pendingResize: { cols: number; rows: number } | null = null;

    const term = new Terminal({
      fontSize: 13,
      fontFamily,
      lineHeight: 1.2,
      cursorStyle: "bar",
      cursorWidth: 2,
      cursorInactiveStyle: "outline",
      cursorBlink: true,
      scrollback: 5000,
      theme,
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

    runtime
      .openTerminal(sessionId, workspace, term.cols, term.rows, (event) => {
        if (disposed) return;
        if (event.type === "data") term.write(event.data);
        else if (event.type === "error") term.write(`\r\n\x1b[31m${event.message}\x1b[0m\r\n`);
        else term.write("\r\n\x1b[90m[process exited]\x1b[0m\r\n");
      })
      .then(async () => {
        opened = true;
        if (disposed) {
          void runtime.terminalClose(sessionId).catch(() => undefined);
          return;
        }
        if (pendingResize) {
          const { cols: c, rows: r } = pendingResize;
          pendingResize = null;
          await runtime.terminalResize(sessionId, c, r).catch(() => undefined);
        }
        while (!disposed && pendingInput.length > 0) {
          const chunk = pendingInput.shift()!;
          await runtime.terminalWrite(sessionId, chunk).catch(() => undefined);
        }
      })
      .catch((e) => !disposed && term.write(`\r\n\x1b[31m${errorMessage(e)}\x1b[0m\r\n`));

    const input = term.onData((data) => {
      if (disposed) return;
      if (!opened) {
        pendingInput.push(data);
        return;
      }
      void runtime.terminalWrite(sessionId, data).catch(() => undefined);
    });

    let cols = term.cols;
    let rows = term.rows;
    let resizeTimer: number | undefined;
    const observer = new ResizeObserver(() => {
      if (disposed) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (disposed || !safeFit()) return;
        if (term.cols === cols && term.rows === rows) return;
        cols = term.cols;
        rows = term.rows;
        if (!opened) {
          pendingResize = { cols, rows };
          return;
        }
        void runtime.terminalResize(sessionId, cols, rows).catch(() => undefined);
      }, 60);
    });
    observer.observe(container);

    return () => {
      disposed = true;
      pendingInput.length = 0;
      pendingResize = null;
      window.clearTimeout(resizeTimer);
      input.dispose();
      observer.disconnect();
      if (opened) void runtime.terminalClose(sessionId).catch(() => undefined);
      term.dispose();
    };
  }, [id]);

  return <div className="term" ref={ref} />;
}
