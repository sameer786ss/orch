import {
  useIsFocused,
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import {
  AlertCircle,
  ArrowDown,
  FolderOpen,
  MoreVertical,
  SquarePen,
  Terminal,
} from 'lucide-react-native';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Pressable,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import {
  KeyboardController,
  useKeyboardHandler,
} from 'react-native-keyboard-controller';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { Button, Menu, Separator } from 'heroui-native';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { NoticeBanner } from '@/components/NoticeBanner';
import { CenteredLoader } from '@/components/StatusIndicators';
import { Composer } from '@/components/chat/Composer';
import { InteractionDock } from '@/components/chat/InteractionDock';
import { ChatRowRenderer } from '@/components/chat/MessageRows';
import { StatusDock } from '@/components/chat/StatusDock';
import {
  rowsOfTimeline,
  type ChatRow,
  type UserBubbleAttachment,
} from '@/data/chatRows';
import { useChatStore } from '@/data/chatStore';
import { useChatScreenContext } from '@/data/selectors';
import { LAYOUT, useAdaptiveLayout } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { InspectorTarget, RootStackParamList } from '@/navigation/types';
import { workspaceDisplayName } from '@/utils/workspaceDisplay';
import { DockedInspectorPane, insertChatMention } from './InspectorScreen';

const SCROLL_BOTTOM_THRESHOLD = 48;

export function ChatScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Chat'>>();
  const isFocused = useIsFocused();
  const { expanded } = useAdaptiveLayout();
  const insets = useSafeAreaInsets();

  const listRef = useRef<FlashListRef<ChatRow>>(null);
  const pinnedToBottomRef = useRef(true);
  const userDraggingRef = useRef(false);
  const appliedParamsRef = useRef<string | null>(null);
  const rowCountRef = useRef(0);

  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [dockedStack, setDockedStack] = useState<InspectorTarget[]>([]);

  const focusedSv = useSharedValue(isFocused);
  const kbHeightSv = useSharedValue(0);

  useEffect(() => {
    focusedSv.value = isFocused;
    if (!isFocused) {
      kbHeightSv.value = 0;
    }
  }, [isFocused, focusedSv, kbHeightSv]);

  const scrollPinnedOnKeyboardOpen = useCallback(() => {
    if (pinnedToBottomRef.current && rowCountRef.current > 0) {
      requestAnimationFrame(() => {
        listRef.current?.scrollToEnd({ animated: false });
      });
    }
  }, []);

  useKeyboardHandler(
    {
      onStart: (e) => {
        'worklet';
        if (focusedSv.value || e.height === 0) {
          kbHeightSv.value = e.height;
        }
      },
      onMove: (e) => {
        'worklet';
        if (focusedSv.value || e.height === 0) {
          kbHeightSv.value = e.height;
        }
      },
      onEnd: (e) => {
        'worklet';
        if (focusedSv.value || e.height === 0) {
          kbHeightSv.value = e.height;
        }
        if (focusedSv.value && e.height > 0) {
          scheduleOnRN(scrollPinnedOnKeyboardOpen);
        }
      },
    },
    [scrollPinnedOnKeyboardOpen],
  );

  const composerImeStyle = useAnimatedStyle(() => ({
    paddingBottom: Math.max(insets.bottom + 4, kbHeightSv.value + 4),
  }));

  const conversationKey = useChatStore((s) => s.conversationKey);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const activeThreadLoading = useChatStore((s) => s.activeThreadLoading);
  const activeThreadError = useChatStore((s) => s.activeThreadError);
  const runError = useChatStore((s) => s.runError);
  const pendingSend = useChatStore((s) => s.pendingSend);
  const timelineBlocks = useChatStore((s) => s.timeline.blocks);
  const activeRun = useChatStore((s) => s.timeline.activeRun);
  const pendingInteractions = useChatStore(
    (s) => s.timeline.pendingInteractions,
  );
  const taskStatus = useChatStore((s) => s.timeline.taskStatus);
  const respondingInteractionId = useChatStore(
    (s) => s.respondingInteractionId,
  );
  const respondingDecision = useChatStore((s) => s.respondingDecision);

  const openThread = useChatStore((s) => s.openThread);
  const startNewChat = useChatStore((s) => s.startNewChat);
  const respondInteraction = useChatStore((s) => s.respondInteraction);

  const {
    activeThread,
    workspaces,
    resolvedWorkspaceUri,
    activeWorkspace,
  } = useChatScreenContext();

  const paramThreadId = route.params?.threadId;
  useEffect(() => {
    if (!paramThreadId || appliedParamsRef.current === paramThreadId) return;
    appliedParamsRef.current = paramThreadId;
    if (useChatStore.getState().activeThreadId !== paramThreadId) {
      void openThread(paramThreadId);
    }
  }, [paramThreadId, openThread]);

  const dockedTarget = dockedStack[dockedStack.length - 1] ?? null;

  useEffect(() => {
    if (!expanded && dockedTarget) {
      setDockedStack([]);
      navigation.navigate('Inspector', { target: dockedTarget });
    }
  }, [expanded, dockedTarget, navigation]);

  const running =
    activeRun != null &&
    (activeRun.status === 'running' ||
      activeRun.status === 'waiting_interaction');

  const rows = useMemo(
    () => rowsOfTimeline(timelineBlocks, activeRun?.id ?? null, running, pendingSend),
    [timelineBlocks, activeRun?.id, running, pendingSend],
  );
  rowCountRef.current = rows.length;

  useEffect(() => {
    pinnedToBottomRef.current = true;
    userDraggingRef.current = false;
    setShowJumpToBottom(false);
  }, [activeThreadId, conversationKey]);

  useEffect(() => {
    setDockedStack([]);
  }, [conversationKey]);

  useEffect(() => {
    if (!pendingSend) return;
    pinnedToBottomRef.current = true;
    userDraggingRef.current = false;
    setShowJumpToBottom(false);
    const raf = requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: false });
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingSend]);

  const scrollToBottom = useCallback((animated: boolean) => {
    pinnedToBottomRef.current = true;
    userDraggingRef.current = false;
    setShowJumpToBottom(false);
    listRef.current?.scrollToEnd({ animated });
  }, []);

  const updateScrollPinned = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>, forceCheck: boolean) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      const distFromBottom =
        contentSize.height - (contentOffset.y + layoutMeasurement.height);
      const atBottom = distFromBottom <= SCROLL_BOTTOM_THRESHOLD;
      if (atBottom) {
        pinnedToBottomRef.current = true;
      } else if (userDraggingRef.current || forceCheck) {
        pinnedToBottomRef.current = false;
      }
      const nextJump = !pinnedToBottomRef.current && rows.length > 0;
      setShowJumpToBottom((prev) => (prev === nextJump ? prev : nextJump));
    },
    [rows.length],
  );

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      updateScrollPinned(e, false);
    },
    [updateScrollPinned],
  );

  const handleScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      updateScrollPinned(e, true);
      userDraggingRef.current = false;
    },
    [updateScrollPinned],
  );

  const openInspectorTarget = useCallback(
    (target: InspectorTarget, pushOnDocked = false) => {
      if (expanded) {
        setDockedStack((prev) =>
          pushOnDocked ? [...prev, target] : [target],
        );
      } else {
        navigation.navigate('Inspector', { target });
      }
    },
    [expanded, navigation],
  );

  const handleOpenAttachSheet = useCallback(() => {
    navigation.navigate('AttachmentSheet');
  }, [navigation]);

  const handleOpenContextSheet = useCallback(() => {
    navigation.navigate('ContextSheet');
  }, [navigation]);

  const handleInsertMentionFromArtifact = useCallback(
    (filePath: string) => {
      insertChatMention(filePath);
      if (expanded) {
        setDockedStack([]);
      }
    },
    [expanded],
  );

  const handleOpenWorkPanel = useCallback(
    (runId: string, blockId: string) => {
      openInspectorTarget({
        type: 'work',
        runId,
        blockId,
        threadId: activeThreadId,
      });
    },
    [activeThreadId, openInspectorTarget],
  );

  const handleOpenWorkspaceFile = useCallback(
    (fullPath: string, fileTitle: string) => {
      openInspectorTarget({
        type: 'artifact',
        request: {
          path: fullPath,
          title: fileTitle,
          workspaceUri: resolvedWorkspaceUri,
        },
        allowMention: true,
      });
    },
    [openInspectorTarget, resolvedWorkspaceUri],
  );

  const handleOpenUserAttachment = useCallback(
    (att: UserBubbleAttachment) => {
      openInspectorTarget({
        type: 'artifact',
        request: {
          path: att.name,
          title: att.name,
          localUri: att.uri,
          mime: att.mime,
        },
      });
    },
    [openInspectorTarget],
  );

  const renderRow = useCallback(
    ({ item }: { item: ChatRow }) => (
      <ChatRowRenderer
        row={item}
        workspaceUri={resolvedWorkspaceUri}
        onOpenWorkPanel={handleOpenWorkPanel}
        onOpenWorkspaceFile={handleOpenWorkspaceFile}
        onOpenUserAttachment={handleOpenUserAttachment}
      />
    ),
    [
      resolvedWorkspaceUri,
      handleOpenWorkPanel,
      handleOpenWorkspaceFile,
      handleOpenUserAttachment,
    ],
  );

  const title = activeThread?.title || 'New run';
  const subtitle = activeWorkspace
    ? workspaceDisplayName(activeWorkspace)
    : 'No workspace';

  useLayoutEffect(() => {
    const hasMenuActions = Boolean(resolvedWorkspaceUri || activeThreadId);
    navigation.setOptions({
      headerTitle: () => (
        <View className="max-w-[220px]">
          <Text numberOfLines={1} className="text-foreground text-base font-semibold">
            {title}
          </Text>
          <Text numberOfLines={1} className="text-muted text-xs">
            {subtitle}
          </Text>
        </View>
      ),
      headerRight: hasMenuActions
        ? () => (
            <Menu>
              <Menu.Trigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  accessibilityLabel="Chat options"
                >
                  <Icon as={MoreVertical} className="text-foreground size-5" />
                </Button>
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Overlay />
                <Menu.Content
                  presentation="popover"
                  placement="bottom"
                  align="end"
                  offset={6}
                  insets={insets}
                  width={196}
                >
                  {resolvedWorkspaceUri ? (
                    <>
                      <Menu.Item
                        onPress={() =>
                          openInspectorTarget({
                            type: 'files',
                            workspaceUri: resolvedWorkspaceUri,
                          })
                        }
                      >
                        <Icon
                          as={FolderOpen}
                          className={cn(
                            'size-4',
                            dockedTarget?.type === 'files'
                              ? 'text-accent'
                              : 'text-foreground',
                          )}
                        />
                        <Menu.ItemTitle
                          className={cn(
                            dockedTarget?.type === 'files' && 'text-accent font-medium',
                          )}
                        >
                          Files
                        </Menu.ItemTitle>
                      </Menu.Item>
                      <Menu.Item
                        onPress={() =>
                          openInspectorTarget({
                            type: 'terminal',
                            workspaceUri: resolvedWorkspaceUri,
                          })
                        }
                      >
                        <Icon
                          as={Terminal}
                          className={cn(
                            'size-4',
                            dockedTarget?.type === 'terminal'
                              ? 'text-accent'
                              : 'text-foreground',
                          )}
                        />
                        <Menu.ItemTitle
                          className={cn(
                            dockedTarget?.type === 'terminal' && 'text-accent font-medium',
                          )}
                        >
                          Terminal
                        </Menu.ItemTitle>
                      </Menu.Item>
                    </>
                  ) : null}

                  {resolvedWorkspaceUri && activeThreadId ? (
                    <Separator className="my-1" />
                  ) : null}

                  {activeThreadId ? (
                    <Menu.Item
                      onPress={() => startNewChat(resolvedWorkspaceUri)}
                    >
                      <Icon as={SquarePen} className="text-foreground size-4" />
                      <Menu.ItemTitle>New chat</Menu.ItemTitle>
                    </Menu.Item>
                  ) : null}
                </Menu.Content>
              </Menu.Portal>
            </Menu>
          )
        : undefined,
    });
  }, [
    navigation,
    insets,
    title,
    subtitle,
    resolvedWorkspaceUri,
    activeThreadId,
    startNewChat,
    dockedTarget?.type,
    openInspectorTarget,
  ]);

  return (
    <View className="bg-background flex-1">
      <View className="flex-1 flex-row">
        <Animated.View className="flex-1" style={composerImeStyle}>
          <View
            className="w-full flex-1 self-center"
            style={{ maxWidth: LAYOUT.CONTENT_MAX_WIDTH }}
          >
            {activeThreadLoading && rows.length === 0 ? (
              <CenteredLoader />
            ) : activeThreadError && rows.length === 0 ? (
              <EmptyState
                icon={AlertCircle}
                title="Couldn't load run"
                subtitle={activeThreadError}
                actionLabel="Retry"
                onAction={() => {
                  if (activeThreadId) void openThread(activeThreadId, true);
                }}
              />
            ) : (
              <FlashList
                ref={listRef}
                data={rows}
                keyExtractor={(item) => item.key}
                getItemType={(item) => item.type}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                maintainVisibleContentPosition={{
                  autoscrollToBottomThreshold: 0.25,
                  animateAutoScrollToBottom: false,
                }}
                onScrollBeginDrag={() => {
                  userDraggingRef.current = true;
                }}
                onScrollEndDrag={handleScrollEnd}
                onMomentumScrollEnd={handleScrollEnd}
                onScroll={handleScroll}
                scrollEventThrottle={48}
                renderItem={renderRow}
                ListEmptyComponent={
                  <Pressable
                    onPress={() => void KeyboardController.dismiss()}
                    className="items-center justify-center py-12"
                  >
                    <EmptyState
                      icon={Terminal}
                      title="What should we build?"
                      subtitle={
                        activeWorkspace
                          ? `Running inside ${workspaceDisplayName(activeWorkspace)}.`
                          : 'Select a workspace below to inspect, edit, or test code.'
                      }
                    />
                    {!activeThreadId && workspaces.length > 0 ? (
                      <View className="mt-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onPress={() =>
                            navigation.navigate('WorkspacePickerSheet')
                          }
                        >
                          <Icon as={FolderOpen} className="text-muted size-4" />
                          <Button.Label>
                            {activeWorkspace
                              ? workspaceDisplayName(activeWorkspace)
                              : 'Select workspace'}
                          </Button.Label>
                        </Button>
                      </View>
                    ) : null}
                  </Pressable>
                }
                contentContainerStyle={{ paddingTop: 8, paddingBottom: 12 }}
              />
            )}

            {showJumpToBottom ? (
              <View className="absolute right-3.5 bottom-2.5">
                <Button
                  variant="secondary"
                  size="sm"
                  isIconOnly
                  accessibilityLabel="Scroll to bottom"
                  onPress={() => scrollToBottom(true)}
                  className="shadow-md"
                >
                  <Icon as={ArrowDown} className="text-foreground size-4.5" />
                </Button>
              </View>
            ) : null}
          </View>

          {runError && (activeThreadError == null || rows.length > 0) ? (
            <View
              className="w-full self-center px-2.5 pb-1.5"
              style={{ maxWidth: LAYOUT.DOCK_MAX_WIDTH }}
            >
              <NoticeBanner message={runError} tone="error" />
            </View>
          ) : null}

          <InteractionDock
            interactions={pendingInteractions}
            workspaceLabel={
              activeWorkspace ? workspaceDisplayName(activeWorkspace) : ''
            }
            respondingId={respondingInteractionId}
            respondingDecision={respondingDecision}
            onRespond={respondInteraction}
          />

          <StatusDock status={taskStatus} />

          <Composer
            workspaceUri={resolvedWorkspaceUri}
            onOpenAttachSheet={handleOpenAttachSheet}
            onOpenContextSheet={handleOpenContextSheet}
            running={running}
          />
        </Animated.View>

        {expanded && dockedTarget ? (
          <DockedInspectorPane
            target={dockedTarget}
            workspaceName={
              activeWorkspace ? workspaceDisplayName(activeWorkspace) : undefined
            }
            canGoBack={dockedStack.length > 1}
            onBack={() => setDockedStack((prev) => prev.slice(0, -1))}
            onClose={() => setDockedStack([])}
            onOpenArtifact={(nextTarget) => openInspectorTarget(nextTarget, true)}
            onMentionPath={handleInsertMentionFromArtifact}
          />
        ) : null}
      </View>
    </View>
  );
}
