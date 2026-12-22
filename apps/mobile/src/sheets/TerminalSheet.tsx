import { useEffect, useRef, type ForwardRefExoticComponent, type RefAttributes } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { WebView, type WebViewMessageEvent, type WebViewProps } from "react-native-webview";

type TerminalWebViewHandle = {
  injectJavaScript: (script: string) => void;
};

const TerminalWebView = WebView as unknown as ForwardRefExoticComponent<
  WebViewProps & RefAttributes<TerminalWebViewHandle>
>;
import { Codicons } from "../components/Codicon";
import {
  OrchActionChip,
  OrchBanner,
  OrchBottomSheetModal,
  OrchHeaderIconButton,
  OrchSheetHeader,
} from "../components/OrchPrimitives";
import { subscribeTerminalOutput, useTerminalStore } from "../state/terminalStore";
import { OrchColors, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

const QUICK_KEYS = [
  { label: "Ctrl+C", seq: "\u0003" },
  { label: "Ctrl+D", seq: "\u0004" },
  { label: "Ctrl+Z", seq: "\u001A" },
  { label: "Ctrl+L", seq: "\u000C" },
  { label: "Tab", seq: "\t" },
  { label: "Esc", seq: "\u001B" },
  { label: "↑", seq: "\u001B[A" },
  { label: "↓", seq: "\u001B[B" },
  { label: "←", seq: "\u001B[D" },
  { label: "→", seq: "\u001B[C" },
  { label: "Enter", seq: "\r" },
] as const;

export function TerminalPanelContent({
  repoName,
  workspaceUri,
  onDismiss,
}: {
  repoName: string;
  workspaceUri: string;
  onDismiss: () => void;
}) {
  const webViewRef = useRef<TerminalWebViewHandle>(null);
  const readySizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const status = useTerminalStore((s) => s.status);
  const error = useTerminalStore((s) => s.error);
  const ctrlActive = useTerminalStore((s) => s.ctrlActive);
  const altActive = useTerminalStore((s) => s.altActive);
  const connect = useTerminalStore((s) => s.connect);
  const sendInput = useTerminalStore((s) => s.sendInput);
  const resize = useTerminalStore((s) => s.resize);
  const toggleCtrl = useTerminalStore((s) => s.toggleCtrl);
  const toggleAlt = useTerminalStore((s) => s.toggleAlt);
  const disconnect = useTerminalStore((s) => s.disconnect);

  useEffect(() => {
    const unsubscribe = subscribeTerminalOutput((b64) => {
      webViewRef.current?.injectJavaScript(
        `window.__orchTerm && window.__orchTerm.writeBase64(${JSON.stringify(b64)}); true;`,
      );
    });
    return () => {
      unsubscribe();
      disconnect();
    };
  }, [disconnect]);

  useEffect(() => {
    if (!readySizeRef.current) return;
    webViewRef.current?.injectJavaScript(
      `window.__orchTerm && window.__orchTerm.clear(); true;`,
    );
    void connect(workspaceUri, readySizeRef.current.cols, readySizeRef.current.rows);
  }, [connect, workspaceUri]);

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data) as {
        type: string;
        data?: string;
        cols?: number;
        rows?: number;
      };
      if (msg.type === "ready" && msg.cols && msg.rows) {
        readySizeRef.current = { cols: msg.cols, rows: msg.rows };
        void connect(workspaceUri, msg.cols, msg.rows);
      } else if (msg.type === "input" && msg.data !== undefined) {
        sendInput(msg.data);
      } else if (msg.type === "resize" && msg.cols && msg.rows) {
        readySizeRef.current = { cols: msg.cols, rows: msg.rows };
        resize(msg.cols, msg.rows);
      }
    } catch {
      // Ignore invalid WebView message
    }
  };

  const subtitle =
    status === "connected"
      ? "Connected"
      : status === "connecting"
        ? "Connecting..."
        : status === "exited"
          ? "Session ended"
          : "Disconnected";

  return (
    <View style={styles.panel}>
      <OrchSheetHeader
        title={`Terminal · ${repoName}`}
        subtitle={subtitle}
        onClose={onDismiss}
        trailing={
          <OrchHeaderIconButton
            glyph={Codicons.Refresh}
            onPress={() => {
              webViewRef.current?.injectJavaScript(
                `window.__orchTerm && window.__orchTerm.clear(); true;`,
              );
              void connect(workspaceUri, 80, 24);
            }}
            size={18}
          />
        }
      />

      {error ? (
        <View style={styles.bannerWrap}>
          <OrchBanner text={error} isError />
        </View>
      ) : null}

      <Pressable
        style={styles.webWrap}
        onPress={() =>
          webViewRef.current?.injectJavaScript(
            `window.__orchTerm && window.__orchTerm.focus(); true;`,
          )
        }
      >
        <TerminalWebView
          ref={webViewRef}
          source={{ uri: "file:///android_asset/xterm/terminal.html" }}
          originWhitelist={["*"]}
          allowFileAccess
          allowFileAccessFromFileURLs
          allowUniversalAccessFromFileURLs
          javaScriptEnabled
          onMessage={handleMessage}
          style={styles.webview}
        />
      </Pressable>

      <View style={styles.toolbar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.keysRow}
        >
          <OrchActionChip label="Ctrl" selected={ctrlActive} onPress={toggleCtrl} />
          <OrchActionChip label="Alt" selected={altActive} onPress={toggleAlt} />
          {QUICK_KEYS.map((key) => (
            <Pressable
              key={key.label}
              onPress={() => sendInput(key.seq)}
              style={({ pressed }) => [styles.keyBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.keyLabel}>{key.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
    </View>
  );
}

export function TerminalSheet({
  visible,
  repoName,
  workspaceUri,
  onDismiss,
}: {
  visible: boolean;
  repoName: string;
  workspaceUri: string;
  onDismiss: () => void;
}) {
  return (
    <OrchBottomSheetModal visible={visible} onDismiss={onDismiss} snapPoints={["82%", "95%"]}>
      <TerminalPanelContent
        repoName={repoName}
        workspaceUri={workspaceUri}
        onDismiss={onDismiss}
      />
    </OrchBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    backgroundColor: OrchColors.obsidianDeep,
  },
  bannerWrap: {
    padding: 12,
  },
  webWrap: {
    flex: 1,
    backgroundColor: OrchColors.obsidianDeep,
  },
  webview: {
    flex: 1,
    backgroundColor: OrchColors.obsidianDeep,
  },
  toolbar: {
    borderTopWidth: 1,
    borderTopColor: OrchGlass.divider,
    backgroundColor: OrchColors.surface,
    paddingVertical: 8,
  },
  keysRow: {
    paddingHorizontal: 12,
    gap: 8,
    alignItems: "center",
  },
  keyBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: OrchRadii.full,
    backgroundColor: OrchColors.surfaceRaised,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
  },
  keyLabel: {
    fontFamily: OrchFonts.mono,
    fontSize: 12,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
});
