import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import {
  NavigationContainer,
  createNavigationContainerRef,
  useNavigation,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackNavigationProp,
} from '@react-navigation/native-stack';
import { Boxes, Download, Layers, Puzzle, Search, type LucideIcon } from 'lucide-react-native';
import React, { useEffect, useRef } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchNative } from '../modules/orch-native';
import { UserAvatar } from './components/UserAvatar';
import { AccountSheet } from './components/sheets/AccountSheet';
import { AttachmentSheet } from './components/sheets/AttachmentSheet';
import { ContextSheet } from './components/sheets/ContextSheet';
import { ModelSheet } from './components/sheets/ModelSheet';
import { NewWorkspaceSheet } from './components/sheets/NewWorkspaceSheet';
import { RenameRunSheet } from './components/sheets/RenameRunSheet';
import { ToolRulesSheet } from './components/sheets/ToolRulesSheet';
import { UpdateSheet } from './components/sheets/UpdateSheet';
import { UsageSheet } from './components/sheets/UsageSheet';
import { WorkspacePickerSheet } from './components/sheets/WorkspacePickerSheet';
import { Button } from './components/ui/button';
import { Icon } from './components/ui/icon';
import { useAuthStore } from './data/authStore';
import { useUpdateStore } from './data/updateStore';
import { LAYOUT, NAV_THEME, useAppTheme } from './lib/theme';
import { cn } from './lib/utils';
import type { HomeTabsParamList, RootStackParamList } from './navigation/types';
import { AuthScreen } from './screens/AuthScreen';
import { ChatScreen } from './screens/ChatScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { InspectorScreen } from './screens/InspectorScreen';
import { RunsScreen } from './screens/RunsScreen';
import { SearchScreen } from './screens/SearchScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { WorkspacesScreen } from './screens/WorkspacesScreen';

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<HomeTabsParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

function TabBarIconBadge({
  icon,
  focused,
  color,
}: {
  icon: LucideIcon;
  focused: boolean;
  color: string;
}) {
  return (
    <View
      className={cn(
        'h-7.5 w-14 items-center justify-center rounded-full',
        focused && 'bg-surface-highest'
      )}
    >
      <Icon as={icon} size={21} color={color} />
    </View>
  );
}

function HomeHeaderActions() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const manifest = useUpdateStore((s) => s.manifest);

  return (
    <View className="flex-row items-center gap-1">
      {manifest ? (
        <Button
          variant="tonal"
          size="icon-sm"
          accessibilityLabel="App update available"
          onPress={() => navigation.navigate('UpdateSheet')}
        >
          <Icon as={Download} className="text-primary size-4.5" />
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="icon-sm"
        accessibilityLabel="Search"
        onPress={() => navigation.navigate('Search')}
      >
        <Icon as={Search} className="text-foreground size-5" />
      </Button>
      <Pressable
        onPress={() => navigation.navigate('AccountSheet')}
        accessibilityRole="button"
        accessibilityLabel="Account"
        hitSlop={6}
        className="ml-1 rounded-full active:opacity-80"
      >
        <UserAvatar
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
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();

  return (
    <Tabs.Navigator
      screenOptions={{
        headerShown: true,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
        headerTitleStyle: {
          fontWeight: '600',
          fontSize: 19,
          color: colors.foreground,
        },
        headerRightContainerStyle: { paddingRight: 14 },
        headerRight: () => <HomeHeaderActions />,
        lazy: true,
        tabBarShowLabel: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.mutedForeground,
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
            <TabBarIconBadge icon={Layers} focused={focused} color={color} />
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
            <TabBarIconBadge icon={Boxes} focused={focused} color={color} />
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
            <TabBarIconBadge icon={Puzzle} focused={focused} color={color} />
          ),
        }}
      />
    </Tabs.Navigator>
  );
}

export function OrchApp() {
  const { scheme, colors } = useAppTheme();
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

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={NAV_THEME[scheme]}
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
          headerTintColor: colors.foreground,
          headerTitleStyle: {
            fontWeight: '600',
            fontSize: 16,
            color: colors.foreground,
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
                sheetCornerRadius: LAYOUT.SHEET_TOP_RADIUS,
                sheetInitialDetentIndex: 0,
                contentStyle: { backgroundColor: colors.popover },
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
                name="AccountSheet"
                component={AccountSheet}
                options={{ sheetAllowedDetents: [0.6, 0.9] }}
              />
              <Stack.Screen
                name="UsageSheet"
                component={UsageSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
              <Stack.Screen
                name="ContextSheet"
                component={ContextSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
              <Stack.Screen
                name="ToolRulesSheet"
                component={ToolRulesSheet}
                options={{ sheetAllowedDetents: [0.52, 0.88] }}
              />
              <Stack.Screen
                name="UpdateSheet"
                component={UpdateSheet}
                options={{ sheetAllowedDetents: 'fitToContents' }}
              />
            </Stack.Group>

            <Stack.Group
              screenOptions={{
                presentation: 'transparentModal',
                headerShown: false,
                animation: 'fade',
                contentStyle: { backgroundColor: 'transparent' },
              }}
            >
              <Stack.Screen
                name="NewWorkspaceSheet"
                component={NewWorkspaceSheet}
              />
              <Stack.Screen
                name="RenameRunSheet"
                component={RenameRunSheet}
              />
            </Stack.Group>
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
