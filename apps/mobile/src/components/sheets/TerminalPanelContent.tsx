import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { OrchIconButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchStatusDot } from '../Progress';
import { useAppStore } from '../../data/appStore';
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
  const webViewRef = useRef<WebView>(null);
  const {
    terminalStatus,
    terminalError,
    terminalBuffer,
    connectTerminal,
    sendTerminalInput,
    resizeTerminal,
    addTerminalListener,
  } = useAppStore();

  const [ctrlActive, setCtrlActive] = useState(false);
  const [altActive, setAltActive] = useState(false);
  const readyRef = useRef(false);

  const writeChunkToWebView = useCallback((chunk: string) => {
    if (!readyRef.current || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.orchTerm && window.orchTerm.write(${JSON.stringify(chunk)}); true;`,
    );
  }, []);

  useEffect(() => {
    const unsub = addTerminalListener(writeChunkToWebView);
    return () => {
      unsub();
    };
  }, [addTerminalListener, writeChunkToWebView]);

  const handleMessage = (ev: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(ev.nativeEvent.data) as {
        type?: string;
        cols?: number;
        rows?: number;
        data?: string;
      };
      if (msg.type === 'ready') {
        readyRef.current = true;
        if (terminalBuffer) {
          writeChunkToWebView(terminalBuffer);
        }
        const cols = Math.max(20, msg.cols || 80);
        const rows = Math.max(10, msg.rows || 24);
        void connectTerminal(workspaceUri, cols, rows);
      } else if (msg.type === 'resize' && msg.cols && msg.rows) {
        resizeTerminal(msg.cols, msg.rows);
      } else if (msg.type === 'input' && msg.data) {
        let out = msg.data;
        if (ctrlActive && out.length === 1) {
          const code = out.toUpperCase().charCodeAt(0);
          if (code >= 64 && code <= 95) {
            out = String.fromCharCode(code - 64);
          }
          setCtrlActive(false);
        } else if (altActive) {
          out = `\u001b${out}`;
          setAltActive(false);
        }
        sendTerminalInput(out);
      }
    } catch {
      // Ignore malformed bridge messages
    }
  };

  const statusColor =
    terminalStatus === 'connected'
      ? '#46D486'
      : terminalStatus === 'error'
        ? colors.error
        : terminalStatus === 'exited'
          ? colors.onSurfaceVariant
          : colors.primary;

  const statusLabel =
    terminalStatus === 'connected'
      ? 'Connected'
      : terminalStatus === 'connecting'
        ? 'Connecting…'
        : terminalStatus === 'exited'
          ? 'Session ended'
          : terminalStatus === 'error'
            ? 'Connection error'
            : 'Idle';

  const WebViewComponent = WebView as unknown as React.ComponentType<any>;

  return (
    <View style={[styles.root, { backgroundColor: TerminalBackground }]}>
      <View
        style={[
          styles.statusBar,
          { borderBottomColor: 'rgba(255,255,255,0.08)' },
        ]}
      >
        <View style={styles.statusLeft}>
          <OrchStatusDot
            color={statusColor}
            pulse={terminalStatus === 'connecting'}
            size={8}
          />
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
            onPress={() => void connectTerminal(workspaceUri, 80, 24)}
          />
        </View>
      </View>

      {terminalError ? (
        <View style={styles.errBox}>
          <OrchNotice
            message={terminalError}
            tone="error"
            actionLabel="Retry"
            onAction={() => void connectTerminal(workspaceUri, 80, 24)}
          />
        </View>
      ) : null}

      <WebViewComponent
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
        contentContainerStyle={styles.quickBarContent}
      >
        <Pressable
          onPress={() => setCtrlActive((c) => !c)}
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
          onPress={() => setAltActive((a) => !a)}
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
            onPress={() => sendTerminalInput(k.seq)}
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
    </View>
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
    paddingVertical: 8,
    gap: 6,
    alignItems: 'center',
  },
  keyChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: OrchShapes.small,
  },
});
