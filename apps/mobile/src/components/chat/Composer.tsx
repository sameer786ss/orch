import { basenameOfPath, searchFileNames } from '@orch/api-client/pure';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { ArrowUp, ChevronDown, Mic, Plus, Square, X } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { KeyboardController } from 'react-native-keyboard-controller';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import {
  DICTATION_BAR_COUNT,
  subscribeDictationLevels,
  useDictationStore,
} from '@/data/dictationStore';
import { useWorkspaceFilesStore } from '@/data/workspaceFilesStore';
import { FileIcon } from '@/icons/FileIcon';
import { LAYOUT } from '@/lib/theme';
import { NoticeBanner } from '../NoticeBanner';

const EMPTY_INDEXED_PATHS: string[] = [];

export interface MentionMatch {
  query: string;
  start: number;
  end: number;
}

function extractMentionAtCursor(text: string, cursor: number): MentionMatch | null {
  const safeCursor = Math.max(0, Math.min(text.length, cursor));
  const before = text.slice(0, safeCursor);
  const m = before.match(/(?:^|\s)(@([^\s@]*))$/);
  if (!m || m[1] == null) return null;
  const fullToken = m[1];
  const start = safeCursor - fullToken.length;
  return {
    query: m[2] ?? '',
    start,
    end: safeCursor,
  };
}

const WaveformBar = React.memo(function WaveformBar({
  index,
  levelsSv,
}: {
  index: number;
  levelsSv: SharedValue<number[]>;
}) {
  const animStyle = useAnimatedStyle(() => {
    const lvl = levelsSv.value[index] ?? 0.08;
    const h = Math.max(4, Math.min(22, Math.round(lvl * 22)));
    return { height: h };
  });

  return (
    <Animated.View
      className="bg-primary w-0.75 rounded-xs"
      style={animStyle}
    />
  );
});

function DictationWaveformBar({ onStop }: { onStop: () => void }) {
  const dictating = useDictationStore((s) => s.dictating);
  const levelsSv = useSharedValue<number[]>(
    new Array<number>(DICTATION_BAR_COUNT).fill(0.08),
  );

  useEffect(() => {
    if (!dictating) return;
    return subscribeDictationLevels((next) => {
      levelsSv.value = next;
    });
  }, [dictating, levelsSv]);

  if (!dictating) return null;

  return (
    <View className="bg-surface-highest flex-row items-center gap-2 rounded-xl px-2.5 py-1.5">
      <Icon as={Mic} className="text-primary size-4" />
      <View className="h-6 flex-1 flex-row items-center justify-between gap-0.5">
        {Array.from({ length: DICTATION_BAR_COUNT }, (_, idx) => (
          <WaveformBar key={idx} index={idx} levelsSv={levelsSv} />
        ))}
      </View>
      <Button
        size="icon-xs"
        accessibilityLabel="Stop dictation"
        onPress={() => {
          void Haptics.selectionAsync();
          onStop();
        }}
      >
        <Icon as={Square} className="text-primary-foreground size-3.5" />
      </Button>
    </View>
  );
}

export const Composer = React.memo(function Composer({
  workspaceUri,
  onOpenAttachSheet,
  onOpenModelSheet,
  modelLabel,
  thinkingLabel,
  running,
}: {
  workspaceUri: string | null;
  onOpenAttachSheet: () => void;
  onOpenModelSheet: () => void;
  modelLabel: string;
  thinkingLabel?: string;
  running: boolean;
}) {
  const text = useChatStore((s) => s.promptText);
  const attachments = useChatStore((s) => s.attachments);
  const sending = useChatStore((s) => s.sendingPrompt);
  const setPromptText = useChatStore((s) => s.setPromptText);
  const removeAttachment = useChatStore((s) => s.removeAttachment);
  const sendPrompt = useChatStore((s) => s.sendPrompt);
  const cancelActiveRun = useChatStore((s) => s.cancelActiveRun);

  const indexedFilePaths = useWorkspaceFilesStore((s) =>
    workspaceUri
      ? s.indexedPaths[workspaceUri] ?? EMPTY_INDEXED_PATHS
      : EMPTY_INDEXED_PATHS,
  );

  const dictating = useDictationStore((s) => s.dictating);
  const dictationConnecting = useDictationStore((s) => s.connecting);
  const dictationError = useDictationStore((s) => s.error);
  const permissionBlocked = useDictationStore((s) => s.permissionBlocked);
  const clearDictationError = useDictationStore((s) => s.clearError);
  const [cursorPos, setCursorPos] = useState(text.length);
  const [canInputScroll, setCanInputScroll] = useState(false);

  const mentionMatch = useMemo(
    () => extractMentionAtCursor(text, cursorPos),
    [text, cursorPos],
  );
  const mentionSuggestions = useMemo(() => {
    if (!mentionMatch || indexedFilePaths.length === 0) return [];
    return searchFileNames(indexedFilePaths, mentionMatch.query, 8);
  }, [mentionMatch, indexedFilePaths]);

  const canSend =
    (text.trim().length > 0 || attachments.length > 0) && !sending;

  const dismissKeyboard = useCallback(() => {
    void KeyboardController.dismiss();
  }, []);

  const handleToggleDictation = useCallback(() => {
    const dic = useDictationStore.getState();
    if (dic.dictating || dic.connecting) {
      void dic.stop();
    } else {
      void dic.start({
        getText: () => useChatStore.getState().promptText,
        setText: (next) => useChatStore.getState().setPromptText(next),
      });
    }
  }, []);

  const handleInsertMention = useCallback(
    (filePath: string, range: { start: number; end: number }) => {
      const current = useChatStore.getState().promptText;
      const safeStart = Math.max(0, Math.min(current.length, range.start));
      const safeEnd = Math.max(safeStart, Math.min(current.length, range.end));
      const next = `${current.slice(0, safeStart)}@${filePath} ${current.slice(safeEnd)}`;
      setPromptText(next);
    },
    [setPromptText],
  );

  const swipeDownDismiss = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!canInputScroll)
        .activeOffsetY([14, 999])
        .failOffsetY(-10)
        .failOffsetX([-24, 24])
        .onStart(() => {
          scheduleOnRN(dismissKeyboard);
        }),
    [canInputScroll, dismissKeyboard],
  );

  return (
    <View
      className="w-full self-center px-2.5 pt-1.5 pb-1"
      style={{ maxWidth: LAYOUT.DOCK_MAX_WIDTH }}
    >
      {dictationError ? (
        <NoticeBanner
          message={dictationError}
          tone="error"
          actionLabel={permissionBlocked ? 'Settings' : 'Dismiss'}
          onAction={() => {
            if (permissionBlocked) {
              void Linking.openSettings();
            }
            clearDictationError();
          }}
          className="mb-1.5"
        />
      ) : null}

      {mentionSuggestions.length > 0 && mentionMatch ? (
        <View className="border-border bg-surface-high mb-1.5 max-h-48 overflow-hidden rounded-2xl border shadow-md">
          <ScrollView keyboardShouldPersistTaps="always" className="py-1">
            {mentionSuggestions.map((filePath) => (
              <Pressable
                key={filePath}
                onPress={() => {
                  void Haptics.selectionAsync();
                  handleInsertMention(filePath, {
                    start: mentionMatch.start,
                    end: mentionMatch.end,
                  });
                }}
                className="flex-row items-center gap-2 px-3.5 py-2 active:opacity-80"
              >
                <FileIcon name={basenameOfPath(filePath)} size={17} />
                <Text numberOfLines={1} className="text-foreground flex-1 text-xs">
                  {filePath}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <GestureDetector gesture={swipeDownDismiss}>
        <View className="border-border bg-surface-high gap-1 rounded-3xl border px-2.5 py-1.5">
          {attachments.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-1.5 px-1 py-1"
            >
              {attachments.map((att) => (
                <View
                  key={att.id}
                  className="bg-surface-highest flex-row items-center gap-1.5 rounded-lg px-2 py-1"
                >
                  {att.modality === 'image' ? (
                    <Image
                      source={{ uri: att.uri }}
                      contentFit="cover"
                      style={{ width: 24, height: 24, borderRadius: 6 }}
                    />
                  ) : (
                    <FileIcon name={att.name} size={18} />
                  )}
                  <Text
                    numberOfLines={1}
                    className="text-foreground max-w-[120px] text-xs font-medium"
                  >
                    {att.name}
                  </Text>
                  <Pressable
                    onPress={() => removeAttachment(att.id)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${att.name}`}
                  >
                    <Icon as={X} className="text-muted-foreground size-3.5" />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}

          <TextInput
            value={text}
            onChangeText={(next) => {
              setPromptText(next);
              if (cursorPos > next.length) {
                setCursorPos(next.length);
              }
            }}
            onSelectionChange={(e) => setCursorPos(e.nativeEvent.selection.end)}
            onContentSizeChange={(e) => {
              const scrollable = e.nativeEvent.contentSize.height > 142;
              setCanInputScroll((prev) => (prev === scrollable ? prev : scrollable));
            }}
            placeholder={
              dictating
                ? 'Listening…'
                : running
                  ? 'Steer running task…'
                  : 'Ask Orch anything…'
            }
            placeholderTextColorClassName="text-muted-foreground"
            cursorColorClassName="text-primary"
            multiline
            maxLength={32_000}
            className="text-foreground max-h-[150px] min-h-10 px-2 py-1.5 text-[15.5px] leading-5.5"
            style={{ textAlignVertical: 'top' }}
          />

          <DictationWaveformBar onStop={handleToggleDictation} />

          <View className="flex-row items-center justify-between">
            <View className="flex-1 flex-row items-center gap-1.5">
              <Button
                variant="ghost"
                size="icon-sm"
                accessibilityLabel="Add attachments or files"
                onPress={() => {
                  void Haptics.selectionAsync();
                  dismissKeyboard();
                  onOpenAttachSheet();
                }}
              >
                <Icon as={Plus} className="text-foreground size-5" />
              </Button>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  dismissKeyboard();
                  onOpenModelSheet();
                }}
                accessibilityRole="button"
                accessibilityLabel={`Model ${modelLabel}`}
                className="bg-surface-highest flex-row items-center gap-1 overflow-hidden rounded-full px-2.5 py-1.5 active:opacity-80"
              >
                <Text
                  numberOfLines={1}
                  className="text-muted-foreground max-w-[150px] text-xs font-medium"
                >
                  {modelLabel}
                </Text>
                {thinkingLabel ? (
                  <Text className="text-primary text-xs font-medium">
                    · {thinkingLabel}
                  </Text>
                ) : null}
                <Icon as={ChevronDown} className="text-muted-foreground size-3.5" />
              </Pressable>
            </View>

            <View className="flex-row items-center gap-1.5">
              {!dictating ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={dictationConnecting}
                  accessibilityLabel={
                    dictationConnecting ? 'Cancel dictation' : 'Voice dictation'
                  }
                  onPress={() => {
                    void Haptics.selectionAsync();
                    handleToggleDictation();
                  }}
                >
                  {dictationConnecting ? (
                    <ActivityIndicator size={16} colorClassName="text-foreground" />
                  ) : (
                    <Icon as={Mic} className="text-foreground size-4.5" />
                  )}
                </Button>
              ) : null}

              {running && !canSend ? (
                <Button
                  size="icon-sm"
                  className="bg-destructive-container"
                  accessibilityLabel="Stop run"
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    void cancelActiveRun();
                  }}
                >
                  <Icon
                    as={Square}
                    className="text-destructive-container-foreground size-4"
                  />
                </Button>
              ) : (
                <Button
                  size="icon-sm"
                  disabled={!canSend}
                  accessibilityLabel={running ? 'Steer run' : 'Send message'}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    dismissKeyboard();
                    void sendPrompt();
                  }}
                >
                  {sending ? (
                    <ActivityIndicator
                      size={16}
                      colorClassName="text-primary-foreground"
                    />
                  ) : (
                    <Icon as={ArrowUp} className="text-primary-foreground size-4.5" />
                  )}
                </Button>
              )}
            </View>
          </View>
        </View>
      </GestureDetector>
    </View>
  );
});
