import React, { useEffect } from 'react';
import { AppState, PermissionsAndroid, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import * as Sentry from '@sentry/react-native';
import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { enableScreens } from 'react-native-screens';
import { OrchApp } from './OrchApp';
import { OrchSnackbar } from './components/Feedback';
import { OrchCenteredLoader } from './components/Progress';
import { UpdateSheet } from './components/sheets/UpdateSheet';
import {
  bootstrapAppSession,
  resetSessionState,
  startEventStream,
  stopEventStream,
} from './data/appStore';
import { useAuthStore } from './data/authStore';
import { useSessionStore } from './data/sessionStore';
import { useUpdateStore } from './data/updateStore';
import { AuthScreen } from './screens/AuthScreen';
import { OrchThemeProvider, useOrchTheme } from './theme/theme';

enableScreens(true);

const ORCH_LOGO = require('../assets/images/ic_orch_logo.png');

const sentryDsn =
  (Constants.expoConfig?.extra?.sentryDsn as string | undefined)?.trim() || '';

if (sentryDsn && !__DEV__) {
  Sentry.init({
    dsn: sentryDsn,
    tracesSampleRate: 0.2,
  });
}

function RootStage() {
  const { colors, dark } = useOrchTheme();
  const loading = useAuthStore((s) => s.loading);
  const user = useAuthStore((s) => s.user);
  const initAuth = useAuthStore((s) => s.init);
  const checkOnForeground = useUpdateStore((s) => s.checkOnForeground);
  const snackbarMessage = useSessionStore((s) => s.snackbarMessage);
  const clearSnackbar = useSessionStore((s) => s.clearSnackbar);

  useEffect(() => {
    const unsubAuth = initAuth();
    void useSessionStore.getState().loadInitialPreferences();
    return () => {
      unsubAuth();
    };
  }, [initAuth]);

  useEffect(() => {
    if (!user) {
      resetSessionState();
      return;
    }

    if (Platform.OS === 'android' && Platform.Version >= 33) {
      void PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      ).catch(() => {});
    }

    void bootstrapAppSession(false);
    startEventStream();
    void checkOnForeground();

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        startEventStream();
        void bootstrapAppSession(true);
        void checkOnForeground();
      } else {
        stopEventStream();
      }
    });

    return () => {
      sub.remove();
      stopEventStream();
    };
  }, [user, checkOnForeground]);

  return (
    <View style={[styles.stage, { backgroundColor: colors.background }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      {loading ? (
        <View style={styles.splash}>
          <Image source={ORCH_LOGO} style={styles.splashLogo} contentFit="contain" />
          <OrchCenteredLoader />
        </View>
      ) : !user ? (
        <AuthScreen />
      ) : (
        <>
          <OrchApp />
          <OrchSnackbar
            message={snackbarMessage}
            visible={Boolean(snackbarMessage)}
            onDismiss={clearSnackbar}
          />
          <UpdateSheet />
        </>
      )}
    </View>
  );
}

export function App() {
  const themeMode = useSessionStore((s) => s.themeMode);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <OrchThemeProvider mode={themeMode}>
          <BottomSheetModalProvider>
            <RootStage />
          </BottomSheetModalProvider>
        </OrchThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  stage: {
    flex: 1,
  },
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splashLogo: {
    width: 64,
    height: 64,
    marginTop: 64,
  },
});

export default Sentry.wrap(App);
