import '../global.css';
import React, { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import Constants from 'expo-constants';
import * as Sentry from '@sentry/react-native';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { PortalHost } from '@rn-primitives/portal';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { OrchApp } from './OrchApp';
import { ConfirmDialogHost } from './components/ConfirmDialog';
import { SnackbarHost } from './components/SnackbarHost';
import {
  bootstrapAppSession,
  handleAppBackground,
  handleAppForeground,
  resetSessionState,
  startEventStream,
} from './data/appStore';
import { useAuthStore } from './data/authStore';
import { useSessionStore } from './data/sessionStore';
import { useUpdateStore } from './data/updateStore';
import { applyUniwindTheme, useAppTheme } from './lib/theme';
import { OrchNative } from '../modules/orch-native';

void SplashScreen.preventAutoHideAsync().catch(() => {});

const extraSentryDsn = (
  Constants.expoConfig?.extra as { sentryDsn?: string } | undefined
)?.sentryDsn;
const SENTRY_DSN =
  process.env.EXPO_PUBLIC_SENTRY_DSN?.trim() || extraSentryDsn?.trim() || '';
if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    enableNative: true,
    tracesSampleRate: 0.1,
  });
}

function AppShell() {
  const { isDark, colors } = useAppTheme();
  const snackbarMessage = useSessionStore((s) => s.snackbarMessage);
  const clearSnackbar = useSessionStore((s) => s.clearSnackbar);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => {});
  }, [colors.background]);

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <OrchApp />
      <SnackbarHost
        message={snackbarMessage}
        visible={Boolean(snackbarMessage)}
        onDismiss={clearSnackbar}
      />
      <ConfirmDialogHost />
      <PortalHost />
    </>
  );
}

function RootApp() {
  const user = useAuthStore((s) => s.user);
  const authLoading = useAuthStore((s) => s.loading);
  const initAuth = useAuthStore((s) => s.init);

  const themeMode = useSessionStore((s) => s.themeMode);
  const loadInitialPreferences = useSessionStore(
    (s) => s.loadInitialPreferences,
  );
  const appStateRef = useRef<AppStateStatus>(
    (AppState.currentState ?? 'active') as AppStateStatus,
  );

  useEffect(() => {
    const unsub = initAuth();
    return () => unsub();
  }, [initAuth]);

  useEffect(() => {
    if (!authLoading) {
      SplashScreen.hide();
    }
  }, [authLoading]);

  useEffect(() => {
    applyUniwindTheme(themeMode);
    OrchNative.setSystemNightMode(themeMode);
  }, [themeMode]);

  useEffect(() => {
    if (authLoading) return;
    if (user) {
      void loadInitialPreferences(user.uid).then(() => {
        void bootstrapAppSession(true);
        startEventStream();
        void useUpdateStore.getState().checkOnForeground();
      });
    } else {
      void loadInitialPreferences();
      resetSessionState();
    }
  }, [user, authLoading, loadInitialPreferences]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      if (prevState !== 'active' && nextState === 'active') {
        handleAppForeground();
        if (useAuthStore.getState().user) {
          void useUpdateStore.getState().checkOnForeground();
        }
      } else if (prevState === 'active' && nextState === 'background') {
        handleAppBackground();
      }
    });
    return () => {
      sub.remove();
    };
  }, []);

  return (
    <GestureHandlerRootView className="flex-1 bg-background">
      <SafeAreaProvider>
        <KeyboardProvider preserveEdgeToEdge>
          <AppShell />
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export const App = SENTRY_DSN ? Sentry.wrap(RootApp) : RootApp;

export default App;
