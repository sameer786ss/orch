import React, { useEffect, useRef } from 'react';
import { AppState, StyleSheet, type AppStateStatus } from 'react-native';
import Constants from 'expo-constants';
import * as Sentry from '@sentry/react-native';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { OrchApp } from './OrchApp';
import { OrchSnackbar } from './components/Feedback';
import { UpdateSheet } from './components/sheets/UpdateSheet';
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
import { OrchNative } from './native/OrchNative';
import { OrchThemeProvider, useOrchTheme } from './theme/theme';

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
  const { dark } = useOrchTheme();
  const snackbarMessage = useSessionStore((s) => s.snackbarMessage);
  const clearSnackbar = useSessionStore((s) => s.clearSnackbar);

  return (
    <>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <OrchApp />
      <OrchSnackbar
        message={snackbarMessage}
        visible={Boolean(snackbarMessage)}
        onDismiss={clearSnackbar}
      />
      <UpdateSheet />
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
    <GestureHandlerRootView style={styles.flex}>
      <SafeAreaProvider>
        <KeyboardProvider preserveEdgeToEdge>
          <OrchThemeProvider mode={themeMode}>
            <AppShell />
          </OrchThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
});

export const App = SENTRY_DSN ? Sentry.wrap(RootApp) : RootApp;

export default App;
