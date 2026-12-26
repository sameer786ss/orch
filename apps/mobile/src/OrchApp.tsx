import React, { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  createNavigationContainerRef,
  useNavigation,
  type Theme as NavigationTheme,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackNavigationProp,
} from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HomeHeader } from './components/HomeChrome';
import { AccountSheet } from './components/sheets/AccountSheet';
import { AttachmentSheet } from './components/sheets/AttachmentSheet';
import { ModelSheet } from './components/sheets/ModelSheet';
import { NewWorkspaceSheet } from './components/sheets/NewWorkspaceSheet';
import {
  RenameRunSheet,
  RunActionsSheet,
} from './components/sheets/RunActionSheets';
import { ToolRulesSheet } from './components/sheets/ToolRulesSheet';
import { UsageSheet } from './components/sheets/UsageSheet';
import { WorkspacePickerSheet } from './components/sheets/WorkspacePickerSheet';
import { useAuthStore } from './data/authStore';
import { useUpdateStore } from './data/updateStore';
import { Symbol, Symbols } from './icons/Symbols';
import type { HomeTabsParamList, RootStackParamList } from './navigation/types';
import { OrchNative } from './native/OrchNative';
import { AuthScreen } from './screens/AuthScreen';
import { ChatScreen } from './screens/ChatScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { InspectorScreen } from './screens/InspectorScreen';
import { RunsScreen } from './screens/RunsScreen';
import { SearchScreen } from './screens/SearchScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { WorkspacesScreen } from './screens/WorkspacesScreen';
import { OrchDimens, useOrchTheme } from './theme/theme';
import { FontFamilies } from './theme/typography';

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<HomeTabsParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

function TabBarIconBadge({
  glyph,
  focused,
  color,
  activePillColor,
}: {
  glyph: string;
  focused: boolean;
  color: string;
  activePillColor: string;
}) {
  return (
    <View
      style={[
        styles.tabPill,
        focused && { backgroundColor: activePillColor },
      ]}
    >
      <Symbol glyph={glyph} size={22} color={color} filled={focused} />
    </View>
  );
}

function HomeTabsNavigator() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const manifest = useUpdateStore((s) => s.manifest);
  const openUpdateSheet = useUpdateStore((s) => s.openSheet);

  return (
    <View style={[styles.flex, { backgroundColor: colors.background }]}>
      <HomeHeader
        title="Orch"
        hasUpdate={Boolean(manifest)}
        onOpenSearch={() => navigation.navigate('Search')}
        onOpenAccount={() => navigation.navigate('AccountSheet')}
        onOpenUpdates={openUpdateSheet}
      />
      <Tabs.Navigator
        screenOptions={{
          headerShown: false,
          lazy: true,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.onSurfaceVariant,
          tabBarAllowFontScaling: false,
          tabBarStyle: {
            backgroundColor: colors.surfaceContainer,
            borderTopColor: colors.outlineVariant,
            borderTopWidth: StyleSheet.hairlineWidth,
            paddingTop: 6,
            paddingBottom: Math.max(8, insets.bottom),
            height: 62 + insets.bottom,
          },
          tabBarItemStyle: {
            paddingVertical: 2,
          },
          tabBarLabelStyle: {
            fontFamily: FontFamilies.MonaSans,
            fontSize: 12,
            lineHeight: 16,
            includeFontPadding: false,
          },
        }}
      >
        <Tabs.Screen
          name="RunsTab"
          component={RunsScreen}
          options={{
            title: 'Runs',
            tabBarIcon: ({ focused, color }) => (
              <TabBarIconBadge
                glyph={Symbols.Stacks}
                focused={focused}
                color={color}
                activePillColor={colors.surfaceContainerHighest}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="WorkspacesTab"
          component={WorkspacesScreen}
          options={{
            title: 'Workspaces',
            tabBarIcon: ({ focused, color }) => (
              <TabBarIconBadge
                glyph={Symbols.DeployedCode}
                focused={focused}
                color={color}
                activePillColor={colors.surfaceContainerHighest}
              />
            ),
          }}
        />
        <Tabs.Screen
          name="ConnectorsTab"
          component={ConnectorsScreen}
          options={{
            title: 'Apps',
            tabBarIcon: ({ focused, color }) => (
              <TabBarIconBadge
                glyph={Symbols.Extension}
                focused={focused}
                color={color}
                activePillColor={colors.surfaceContainerHighest}
              />
            ),
          }}
        />
      </Tabs.Navigator>
    </View>
  );
}

export function OrchApp() {
  const { dark, colors } = useOrchTheme();
  const user = useAuthStore((s) => s.user);
  const pendingThreadIdRef = useRef<string | null>(null);
  const navReadyRef = useRef(false);

  const flushPendingThread = () => {
    const threadId = pendingThreadIdRef.current;
    if (!threadId || !navReadyRef.current || !useAuthStore.getState().user) {
      return;
    }
    pendingThreadIdRef.current = null;
    if (navigationRef.isReady()) {
      navigationRef.navigate('Chat', { threadId });
    }
  };

  useEffect(() => {
    const initial = OrchNative.getInitialThreadId();
    if (initial) {
      pendingThreadIdRef.current = initial;
      flushPendingThread();
    }
    const sub = OrchNative.addListener('onOpenThread', ({ threadId }) => {
      if (!threadId) return;
      pendingThreadIdRef.current = threadId;
      flushPendingThread();
    });
    return () => {
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (user) {
      flushPendingThread();
    } else {
      pendingThreadIdRef.current = null;
    }
  }, [user]);

  const navTheme = useMemo<NavigationTheme>(() => {
    const base = dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.background,
        card: colors.surface,
        text: colors.onSurface,
        border: colors.outlineVariant,
        notification: colors.error,
      },
    };
  }, [dark, colors]);

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      onReady={() => {
        navReadyRef.current = true;
        flushPendingThread();
      }}
    >
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        {!user ? (
          <Stack.Screen name="Auth" component={AuthScreen} />
        ) : (
          <>
            <Stack.Group>
              <Stack.Screen name="Home" component={HomeTabsNavigator} />
              <Stack.Screen name="Search" component={SearchScreen} />
              <Stack.Screen name="Workspace" component={WorkspaceScreen} />
              <Stack.Screen name="Chat" component={ChatScreen} />
              <Stack.Screen name="Inspector" component={InspectorScreen} />
            </Stack.Group>

            <Stack.Group
              screenOptions={{
                presentation: 'formSheet',
                headerShown: false,
                sheetGrabberVisible: true,
                sheetCornerRadius: OrchDimens.SheetTopRadius,
                sheetExpandsWhenScrolledToEdge: true,
                contentStyle: { backgroundColor: colors.surfaceContainerLow },
              }}
            >
              <Stack.Screen
                name="AttachmentSheet"
                component={AttachmentSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
              <Stack.Screen
                name="ModelSheet"
                component={ModelSheet}
                options={{ sheetAllowedDetents: [0.65, 0.92] }}
              />
              <Stack.Screen
                name="WorkspacePickerSheet"
                component={WorkspacePickerSheet}
                options={{ sheetAllowedDetents: [0.6, 0.9] }}
              />
              <Stack.Screen
                name="NewWorkspaceSheet"
                component={NewWorkspaceSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
              <Stack.Screen
                name="AccountSheet"
                component={AccountSheet}
                options={{ sheetAllowedDetents: [0.75, 0.95] }}
              />
              <Stack.Screen
                name="UsageSheet"
                component={UsageSheet}
                options={{ sheetAllowedDetents: [0.65, 0.92] }}
              />
              <Stack.Screen
                name="ToolRulesSheet"
                component={ToolRulesSheet}
                options={{ sheetAllowedDetents: [0.65, 0.92] }}
              />
              <Stack.Screen
                name="RunActionsSheet"
                component={RunActionsSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
              <Stack.Screen
                name="RenameRunSheet"
                component={RenameRunSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
            </Stack.Group>
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  tabPill: {
    width: 56,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
