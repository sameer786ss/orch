import React, { useEffect, useMemo, useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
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
import { OrchIconButton } from './components/Actions';
import { OrchAvatar } from './components/Identity';
import { AccountSheet } from './components/sheets/AccountSheet';
import { AttachmentSheet } from './components/sheets/AttachmentSheet';
import { ModelSheet } from './components/sheets/ModelSheet';
import { NewWorkspaceSheet } from './components/sheets/NewWorkspaceSheet';
import { RenameRunSheet } from './components/sheets/RenameRunSheet';
import { ToolRulesSheet } from './components/sheets/ToolRulesSheet';
import { UpdateSheet } from './components/sheets/UpdateSheet';
import { UsageSheet } from './components/sheets/UsageSheet';
import { WorkspacePickerSheet } from './components/sheets/WorkspacePickerSheet';
import { useAuthStore } from './data/authStore';
import { useUpdateStore } from './data/updateStore';
import { Symbol, Symbols } from './icons/Symbols';
import type { HomeTabsParamList, RootStackParamList } from './navigation/types';
import { OrchNative } from '../modules/orch-native';
import { AuthScreen } from './screens/AuthScreen';
import { ChatScreen } from './screens/ChatScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { InspectorScreen } from './screens/InspectorScreen';
import { RunsScreen } from './screens/RunsScreen';
import { SearchScreen } from './screens/SearchScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { WorkspacesScreen } from './screens/WorkspacesScreen';
import { OrchDimens, useOrchTheme } from './theme/theme';
import { OrchTextStyles } from './theme/typography';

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

function HomeHeaderActions() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const manifest = useUpdateStore((s) => s.manifest);

  return (
    <View style={styles.headerActions}>
      {manifest ? (
        <OrchIconButton
          glyph={Symbols.Download}
          variant="tonal"
          color={colors.primary}
          accessibilityLabel="App update available"
          onPress={() => navigation.navigate('UpdateSheet')}
        />
      ) : null}
      <OrchIconButton
        glyph={Symbols.Search}
        accessibilityLabel="Search"
        onPress={() => navigation.navigate('Search')}
      />
      <Pressable
        onPress={() => navigation.navigate('AccountSheet')}
        accessibilityRole="button"
        accessibilityLabel="Account"
        hitSlop={6}
        style={styles.avatarTap}
      >
        <OrchAvatar
          photoUrl={profile?.photoUrl ?? user?.photoURL}
          name={profile?.displayName ?? user?.displayName}
          email={profile?.email ?? user?.email}
          size={34}
        />
      </Pressable>
    </View>
  );
}

function HomeTabsNavigator() {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();

  return (
    <Tabs.Navigator
      screenOptions={{
        headerShown: true,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.onBackground,
        headerTitleStyle: {
          ...OrchTextStyles.titleLarge,
          color: colors.onBackground,
        },
        headerRightContainerStyle: { paddingRight: 14 },
        headerRight: () => <HomeHeaderActions />,
        lazy: true,
        tabBarShowLabel: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.onSurfaceVariant,
        tabBarStyle: {
          backgroundColor: colors.background,
          borderTopWidth: 0,
          elevation: 0,
          paddingTop: 10,
          paddingBottom: Math.max(10, insets.bottom),
          height: 70 + insets.bottom,
        },
        tabBarItemStyle: {
          justifyContent: 'center',
          alignItems: 'center',
        },
      }}
    >
      <Tabs.Screen
        name="RunsTab"
        component={RunsScreen}
        options={{
          title: 'Runs',
          tabBarAccessibilityLabel: 'Runs',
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
          tabBarAccessibilityLabel: 'Workspaces',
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
          tabBarAccessibilityLabel: 'Apps',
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
  );
}

export function OrchApp() {
  const { dark, colors } = useOrchTheme();
  const user = useAuthStore((s) => s.user);
  const pendingUpdatePrompt = useUpdateStore((s) => s.pendingPrompt);
  const consumeUpdatePrompt = useUpdateStore((s) => s.consumePrompt);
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

  useEffect(() => {
    if (user && pendingUpdatePrompt && navReadyRef.current && navigationRef.isReady()) {
      consumeUpdatePrompt();
      navigationRef.navigate('UpdateSheet');
    }
  }, [user, pendingUpdatePrompt, consumeUpdatePrompt]);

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
        if (useAuthStore.getState().user && useUpdateStore.getState().pendingPrompt) {
          useUpdateStore.getState().consumePrompt();
          navigationRef.navigate('UpdateSheet');
        }
      }}
    >
      <Stack.Navigator
        screenOptions={{
          headerShown: true,
          headerShadowVisible: false,
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.onBackground,
          headerTitleStyle: {
            ...OrchTextStyles.titleMedium,
            color: colors.onBackground,
          },
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        {!user ? (
          <Stack.Screen
            name="Auth"
            component={AuthScreen}
            options={{ headerShown: false }}
          />
        ) : (
          <>
            <Stack.Group>
              <Stack.Screen
                name="Home"
                component={HomeTabsNavigator}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="Search"
                component={SearchScreen}
                options={{ title: 'Search' }}
              />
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
                sheetInitialDetentIndex: 0,
                sheetExpandsWhenScrolledToEdge: false,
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
                options={{ sheetAllowedDetents: [0.55, 0.88] }}
              />
              <Stack.Screen
                name="WorkspacePickerSheet"
                component={WorkspacePickerSheet}
                options={{ sheetAllowedDetents: [0.52, 0.88] }}
              />
              <Stack.Screen
                name="NewWorkspaceSheet"
                component={NewWorkspaceSheet}
                options={{ sheetAllowedDetents: [0.56, 0.9] }}
              />
              <Stack.Screen
                name="AccountSheet"
                component={AccountSheet}
                options={{ sheetAllowedDetents: [0.6, 0.9] }}
              />
              <Stack.Screen
                name="UsageSheet"
                component={UsageSheet}
                options={{ sheetAllowedDetents: [0.52, 0.85] }}
              />
              <Stack.Screen
                name="ToolRulesSheet"
                component={ToolRulesSheet}
                options={{ sheetAllowedDetents: [0.52, 0.88] }}
              />
              <Stack.Screen
                name="RenameRunSheet"
                component={RenameRunSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
              <Stack.Screen
                name="UpdateSheet"
                component={UpdateSheet}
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
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  avatarTap: {
    marginLeft: 4,
    borderRadius: 20,
  },
  tabPill: {
    width: 56,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
