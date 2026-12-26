import { RefreshCw, Trash2 } from 'lucide-react-native';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useTerminalStore } from '@/data/terminalStore';
import { useAppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { NoticeBanner } from '../NoticeBanner';
import { StatusDot } from '../StatusIndicators';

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
  const { colors } = useAppTheme();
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

  const statusColorClass =
    status === 'connected'
      ? 'text-success'
      : status === 'error'
        ? 'text-destructive'
        : status === 'exited'
          ? 'text-muted-foreground'
          : 'text-primary';

  const statusDotClass = statusColorClass.replace(/^text-/, 'bg-');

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
      automaticOffset
      className="bg-terminal flex-1"
    >
      <View className="border-terminal-divider flex-row items-center justify-between border-b px-3.5 py-1.5">
        <View className="flex-row items-center gap-2">
          {status === 'connecting' ? (
            <ActivityIndicator size={12} colorClassName={statusColorClass} />
          ) : (
            <StatusDot colorClassName={statusDotClass} size={8} />
          )}
          <Text className="text-terminal-foreground text-xs font-medium">
            {statusLabel}
          </Text>
        </View>
        <View className="flex-row items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            accessibilityLabel="Clear terminal"
            onPress={() => {
              clearBuffer();
              webViewRef.current?.injectJavaScript(
                'window.orchTerm && window.orchTerm.clear(); true;',
              );
            }}
          >
            <Icon as={Trash2} className="text-terminal-foreground size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            accessibilityLabel="Reconnect terminal"
            onPress={handleReconnect}
          >
            <Icon as={RefreshCw} className="text-terminal-foreground size-4" />
          </Button>
        </View>
      </View>

      {error ? (
        <View className="px-5 pt-2">
          <NoticeBanner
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
        style={{ flex: 1, backgroundColor: colors.terminal }}
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        className="border-terminal-divider grow-0 border-t"
        contentContainerStyle={{
          paddingHorizontal: 10,
          paddingTop: 8,
          gap: 6,
          alignItems: 'center',
          paddingBottom: Math.max(8, insets.bottom),
        }}
      >
        <Pressable
          onPress={toggleCtrl}
          className={cn(
            'rounded-lg px-3 py-1.5',
            ctrlActive ? 'bg-primary' : 'bg-terminal-chip'
          )}
        >
          <Text
            className={cn(
              'text-xs font-medium',
              ctrlActive ? 'text-primary-foreground' : 'text-terminal-foreground'
            )}
          >
            Ctrl
          </Text>
        </Pressable>

        <Pressable
          onPress={toggleAlt}
          className={cn(
            'rounded-lg px-3 py-1.5',
            altActive ? 'bg-primary' : 'bg-terminal-chip'
          )}
        >
          <Text
            className={cn(
              'text-xs font-medium',
              altActive ? 'text-primary-foreground' : 'text-terminal-foreground'
            )}
          >
            Alt
          </Text>
        </Pressable>

        {QUICK_KEYS.map((k) => (
          <Pressable
            key={k.label}
            onPress={() => sendInput(k.seq)}
            className="bg-terminal-chip active:bg-terminal-chip-pressed rounded-lg px-3 py-1.5"
          >
            <Text className="text-terminal-foreground text-xs font-medium">
              {k.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
