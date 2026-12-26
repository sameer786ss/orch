import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';
import { OrchIconButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchLoader, OrchStatusDot } from '../Progress';
import { useTerminalStore } from '../../data/terminalStore';
import { Symbols } from '../../icons/Symbols';
import {
  TerminalBackground,
  TerminalForeground,
} from '../../theme/colors';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

const TERMINAL_HTML_URI = 'file:///android_asset/terminal/index.html';

interface QuickKey {
  label: string;
  seq: string;
}

const QUICK_KEYS: QuickKey[] = [
  { label: 'Esc', seq: '\u001b' },
  { label: 'Tab', seq: '\t' },
  { label: '↑', seq: '\u001b[A' },
  { label: '↓', seq: '\u001b[B' },
  { label: '←', seq: '\u001b[D' },
  { label: '→', seq: '\u001b[C' },
  { label: '^C', seq: '\u0003' },
  { label: '^D', seq: '\u0004' },
  { label: '^Z', seq: '\u001a' },
  { label: '^L', seq: '\u000c' },
  { label: '⏎', seq: '\r' },
];

export function TerminalPanelContent({
  workspaceUri,
}: {
  workspaceUri: string;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const webViewRef = useRef<WebView>(null);
  const readyRef = useRef(false);
  const dimsRef = useRef({ cols: 80, rows: 24 });

  const status = useTerminalStore((s) => s.status);
  const error = useTerminalStore((s) => s.error);
  const connect = useTerminalStore((s) => s.connect);
  const sendInput = useTerminalStore((s) => s.sendInput);
  const resize = useTerminalStore((s) => s.resize);
  const clearBuffer = useTerminalStore((s) => s.clearBuffer);
  const disconnectIfWorkspace = useTerminalStore((s) => s.disconnectIfWorkspace);
  const addListener = useTerminalStore((s) => s.addListener);

  const [ctrlActive, setCtrlActive] = useState(false);
  const [altActive, setAltActive] = useState(false);
  const ctrlRef = useRef(false);
  const altRef = useRef(false);

  const toggleCtrl = useCallback(() => {
    setCtrlActive((prev) => {
      const next = !prev;
      ctrlRef.current = next;
      return next;
    });
  }, []);

  const toggleAlt = useCallback(() => {
    setAltActive((prev) => {
      const next = !prev;
      altRef.current = next;
      return next;
    });
  }, []);

  const writeChunkToWebView = useCallback((chunk: string) => {
    if (!readyRef.current || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.orchTerm && window.orchTerm.write(${JSON.stringify(chunk)}); true;`,
    );
  }, []);

  useEffect(() => {
    const unsub = addListener(writeChunkToWebView);
    return () => {
      unsub();
    };
  }, [addListener, writeChunkToWebView]);

  useEffect(() => {
    return () => {
      disconnectIfWorkspace(workspaceUri);
    };
  }, [disconnectIfWorkspace, workspaceUri]);

  const handleMessage = useCallback(
    (ev: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(ev.nativeEvent.data) as {
          type?: string;
          cols?: number;
          rows?: number;
          data?: string;
        };
        if (msg.type === 'ready') {
          readyRef.current = true;
          const buffered = useTerminalStore.getState().getBufferedOutput();
          if (buffered) {
            writeChunkToWebView(buffered);
          }
          const cols = Math.max(20, msg.cols || 80);
          const rows = Math.max(10, msg.rows || 24);
          dimsRef.current = { cols, rows };
          void connect(workspaceUri, cols, rows);
        } else if (msg.type === 'resize' && msg.cols && msg.rows) {
          dimsRef.current = { cols: msg.cols, rows: msg.rows };
          resize(msg.cols, msg.rows);
        } else if (msg.type === 'input' && msg.data) {
          let out = msg.data;
          if (ctrlRef.current && out.length === 1) {
            const code = out.toUpperCase().charCodeAt(0);
            if (code >= 64 && code <= 95) {
              out = String.fromCharCode(code - 64);
            }
            ctrlRef.current = false;
            setCtrlActive(false);
          } else if (altRef.current) {
            out = `\u001b${out}`;
            altRef.current = false;
            setAltActive(false);
          }
          sendInput(out);
        }
      } catch {
        // Ignore malformed bridge messages
      }
    },
    [connect, resize, sendInput, workspaceUri, writeChunkToWebView],
  );

  const handleReconnect = useCallback(() => {
    const { cols, rows } = dimsRef.current;
    void connect(workspaceUri, cols, rows, true);
  }, [connect, workspaceUri]);

  const statusColor =
    status === 'connected'
      ? '#46D486'
      : status === 'error'
        ? colors.error
        : status === 'exited'
          ? colors.onSurfaceVariant
          : colors.primary;

  const statusLabel =
    status === 'connected'
      ? 'Connected'
      : status === 'connecting'
        ? 'Connecting…'
        : status === 'exited'
          ? 'Session ended'
          : status === 'error'
            ? 'Connection error'
            : 'Idle';

  const NativeWebView = WebView as unknown as React.ComponentType<
    WebViewProps & { ref?: React.Ref<WebView> }
  >;

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.root, { backgroundColor: TerminalBackground }]}
    >
      <View
        style={[
          styles.statusBar,
          { borderBottomColor: 'rgba(255,255,255,0.08)' },
        ]}
      >
        <View style={styles.statusLeft}>
          {status === 'connecting' ? (
            <OrchLoader size={12} color={statusColor} />
          ) : (
            <OrchStatusDot color={statusColor} size={8} />
          )}
          <Text
            style={[OrchTextStyles.labelSmall, { color: TerminalForeground }]}
          >
            {statusLabel}
          </Text>
        </View>
        <View style={styles.statusActions}>
          <OrchIconButton
            glyph={Symbols.Delete}
            size="extra-small"
            color={TerminalForeground}
            accessibilityLabel="Clear terminal"
            onPress={() => {
              clearBuffer();
              webViewRef.current?.injectJavaScript(
                'window.orchTerm && window.orchTerm.clear(); true;',
              );
            }}
          />
          <OrchIconButton
            glyph={Symbols.Refresh}
            size="extra-small"
            color={TerminalForeground}
            accessibilityLabel="Reconnect terminal"
            onPress={handleReconnect}
          />
        </View>
      </View>

      {error ? (
        <View style={styles.errBox}>
          <OrchNotice
            message={error}
            tone="error"
            actionLabel="Retry"
            onAction={handleReconnect}
          />
        </View>
      ) : null}

      <NativeWebView
        ref={webViewRef}
        source={{ uri: TERMINAL_HTML_URI }}
        originWhitelist={['file://*', 'about:blank']}
        allowFileAccess
        allowFileAccessFromFileURLs
        javaScriptEnabled
        domStorageEnabled
        keyboardDisplayRequiresUserAction={false}
        onMessage={handleMessage}
        style={[styles.webview, { backgroundColor: TerminalBackground }]}
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        style={[
          styles.quickBar,
          { borderTopColor: 'rgba(255,255,255,0.08)' },
        ]}
        contentContainerStyle={[
          styles.quickBarContent,
          { paddingBottom: Math.max(8, insets.bottom) },
        ]}
      >
        <Pressable
          onPress={toggleCtrl}
          style={[
            styles.keyChip,
            {
              backgroundColor: ctrlActive ? colors.primary : '#1F1C1A',
            },
          ]}
        >
          <Text
            style={[
              OrchTextStyles.labelSmall,
              {
                color: ctrlActive ? colors.onPrimary : TerminalForeground,
              },
            ]}
          >
            Ctrl
          </Text>
        </Pressable>

        <Pressable
          onPress={toggleAlt}
          style={[
            styles.keyChip,
            {
              backgroundColor: altActive ? colors.primary : '#1F1C1A',
            },
          ]}
        >
          <Text
            style={[
              OrchTextStyles.labelSmall,
              {
                color: altActive ? colors.onPrimary : TerminalForeground,
              },
            ]}
          >
            Alt
          </Text>
        </Pressable>

        {QUICK_KEYS.map((k) => (
          <Pressable
            key={k.label}
            onPress={() => sendInput(k.seq)}
            style={({ pressed }) => [
              styles.keyChip,
              { backgroundColor: pressed ? '#35312E' : '#1F1C1A' },
            ]}
          >
            <Text style={[OrchTextStyles.labelSmall, { color: TerminalForeground }]}>
              {k.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  statusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  statusLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  errBox: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 8,
  },
  webview: {
    flex: 1,
  },
  quickBar: {
    flexGrow: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  quickBarContent: {
    paddingHorizontal: 10,
    paddingTop: 8,
    gap: 6,
    alignItems: 'center',
  },
  keyChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: OrchShapes.small,
  },
});
