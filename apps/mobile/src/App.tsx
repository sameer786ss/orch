import React, { useEffect } from 'react';
import { AppState, PermissionsAndroid, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import * as Sentry from '@sentry/react-native';
import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { OrchApp } from './OrchApp';
import { OrchCenteredLoader } from './components/Progress';
import { UpdateSheet } from './components/sheets/UpdateSheet';
import { useAppStore } from './data/appStore';
import { useAuthStore } from './data/authStore';
import { useUpdateStore } from './data/updateStore';
import { AuthScreen } from './screens/AuthScreen';
import { OrchThemeProvider, useOrchTheme } from './theme/theme';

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
  const { loading, user, init } = useAuthStore();
  const { bootstrap, resetSessionState, startEventStream, stopEventStream } =
    useAppStore();
  const { checkOnForeground } = useUpdateStore();

  useEffect(() => {
    const unsubAuth = init();
    void useAppStore.getState().loadInitialPreferences();
    return () => {
      unsubAuth();
    };
  }, [init]);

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

    void bootstrap();
    startEventStream();
    void checkOnForeground();

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        startEventStream();
        void bootstrap(true);
        void checkOnForeground();
      } else {
        stopEventStream();
      }
    });

    return () => {
      sub.remove();
      stopEventStream();
    };
  }, [user, bootstrap, resetSessionState, startEventStream, stopEventStream, checkOnForeground]);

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
          <UpdateSheet />
        </>
      )}
    </View>
  );
}

export function App() {
  const themeMode = useAppStore((s) => s.themeMode);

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
