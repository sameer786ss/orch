import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { KeyboardController } from 'react-native-keyboard-controller';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import {
  basenameOfPath,
  searchFileNames,
} from '@orch/api-client/pure';
import { useChatStore } from '../../data/chatStore';
import {
  DICTATION_BAR_COUNT,
  subscribeDictationLevels,
  useDictationStore,
} from '../../data/dictationStore';
import { useWorkspaceFilesStore } from '../../data/workspaceFilesStore';
import { FileIcon } from '../../icons/FileIcon';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { OrchIconButton } from '../Actions';
import { OrchNotice } from '../Feedback';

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
  color,
}: {
  index: number;
  levelsSv: SharedValue<number[]>;
  color: string;
}) {
  const animStyle = useAnimatedStyle(() => {
    const lvl = levelsSv.value[index] ?? 0.08;
    const h = Math.max(4, Math.min(22, Math.round(lvl * 22)));
    return { height: h };
  });

  return (
    <Animated.View
      style={[
        styles.waveBar,
        { backgroundColor: color },
        animStyle,
      ]}
    />
  );
});

function DictationWaveformBar({ onStop }: { onStop: () => void }) {
  const { colors } = useOrchTheme();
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
    <View
      style={[
        styles.dictationBar,
        { backgroundColor: colors.surfaceContainerHighest },
      ]}
    >
      <Symbol glyph={Symbols.Mic} size={17} color={colors.primary} />
      <View style={styles.waveform}>
        {Array.from({ length: DICTATION_BAR_COUNT }, (_, idx) => (
          <WaveformBar
            key={idx}
            index={idx}
            levelsSv={levelsSv}
            color={colors.primary}
          />
        ))}
      </View>
      <OrchIconButton
        glyph={Symbols.Stop}
        variant="filled"
        size="extra-small"
        accessibilityLabel="Stop dictation"
        onPress={() => {
          void Haptics.selectionAsync();
          onStop();
        }}
      />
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
  const { colors } = useOrchTheme();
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
    <View style={styles.outer}>
      {dictationError ? (
        <OrchNotice
          message={dictationError}
          tone="error"
          actionLabel={permissionBlocked ? 'Settings' : 'Dismiss'}
          onAction={() => {
            if (permissionBlocked) {
              void Linking.openSettings();
            }
            clearDictationError();
          }}
          style={styles.errBanner}
        />
      ) : null}

      {mentionSuggestions.length > 0 && mentionMatch ? (
        <View
          style={[
            styles.mentionPopup,
            {
              backgroundColor: colors.surfaceContainerHigh,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
          <ScrollView
            keyboardShouldPersistTaps="always"
            style={styles.mentionScroll}
          >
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
                android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                style={styles.mentionRow}
              >
                <FileIcon name={basenameOfPath(filePath)} size={17} />
                <Text
                  numberOfLines={1}
                  style={[
                    OrchTextStyles.bodySmall,
                    { color: colors.onSurface, flex: 1 },
                  ]}
                >
                  {filePath}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <GestureDetector gesture={swipeDownDismiss}>
        <View
          style={[
            styles.pill,
            {
              backgroundColor: colors.surfaceContainerHigh,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
        {attachments.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.attachmentsStrip}
          >
            {attachments.map((att) => (
              <View
                key={att.id}
                style={[
                  styles.attPill,
                  { backgroundColor: colors.surfaceContainerHighest },
                ]}
              >
                {att.modality === 'image' ? (
                  <Image
                    source={{ uri: att.uri }}
                    contentFit="cover"
                    style={styles.attThumb}
                  />
                ) : (
                  <FileIcon name={att.name} size={18} />
                )}
                <Text
                  numberOfLines={1}
                  style={[
                    OrchTextStyles.labelSmall,
                    styles.attName,
                    { color: colors.onSurface },
                  ]}
                >
                  {att.name}
                </Text>
                <Pressable
                  onPress={() => removeAttachment(att.id)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${att.name}`}
                >
                  <Symbol
                    glyph={Symbols.Close}
                    size={15}
                    color={colors.onSurfaceVariant}
                  />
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
          placeholderTextColor={colors.onSurfaceVariant}
          multiline
          maxLength={32_000}
          style={[
            OrchTextStyles.bodyLarge,
            styles.input,
            { color: colors.onSurface },
          ]}
        />

        <DictationWaveformBar onStop={handleToggleDictation} />

        <View style={styles.toolbarRow}>
          <View style={styles.leftControls}>
            <OrchIconButton
              glyph={Symbols.Add}
              size="extra-small"
              accessibilityLabel="Add attachments or files"
              onPress={() => {
                void Haptics.selectionAsync();
                dismissKeyboard();
                onOpenAttachSheet();
              }}
            />
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                dismissKeyboard();
                onOpenModelSheet();
              }}
              android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
              accessibilityRole="button"
              accessibilityLabel={`Model ${modelLabel}`}
              style={[
                styles.modelPill,
                { backgroundColor: colors.surfaceContainerHighest },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  OrchTextStyles.labelSmall,
                  { color: colors.onSurfaceVariant, maxWidth: 150 },
                ]}
              >
                {modelLabel}
              </Text>
              {thinkingLabel ? (
                <Text
                  style={[
                    OrchTextStyles.labelSmall,
                    { color: colors.primary },
                  ]}
                >
                  · {thinkingLabel}
                </Text>
              ) : null}
              <Symbol
                glyph={Symbols.ExpandMore}
                size={15}
                color={colors.onSurfaceVariant}
              />
            </Pressable>
          </View>

          <View style={styles.rightControls}>
            {!dictating ? (
              <OrchIconButton
                glyph={Symbols.Mic}
                size="extra-small"
                loading={dictationConnecting}
                accessibilityLabel={
                  dictationConnecting ? 'Cancel dictation' : 'Voice dictation'
                }
                onPress={() => {
                  void Haptics.selectionAsync();
                  handleToggleDictation();
                }}
              />
            ) : null}

            {running && !canSend ? (
              <OrchIconButton
                glyph={Symbols.Stop}
                variant="tonal"
                size="extra-small"
                containerColor={colors.errorContainer}
                color={colors.onErrorContainer}
                accessibilityLabel="Stop run"
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  void cancelActiveRun();
                }}
              />
            ) : (
              <OrchIconButton
                glyph={Symbols.ArrowUpward}
                variant="filled"
                size="extra-small"
                disabled={!canSend}
                loading={sending}
                accessibilityLabel={running ? 'Steer run' : 'Send message'}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  dismissKeyboard();
                  void sendPrompt();
                }}
              />
            )}
          </View>
        </View>
      </View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  outer: {
    ...OrchDimens.DockPadding,
    maxWidth: OrchDimens.DockMaxWidth,
    width: '100%',
    alignSelf: 'center',
  },
  errBanner: {
    marginBottom: 6,
  },
  mentionPopup: {
    borderRadius: OrchShapes.large,
    borderWidth: 1,
    marginBottom: 6,
    maxHeight: 190,
    overflow: 'hidden',
    elevation: 4,
  },
  mentionScroll: {
    paddingVertical: 4,
  },
  mentionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  pill: {
    borderRadius: OrchShapes.extraLarge,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 6,
    gap: 4,
  },
  attachmentsStrip: {
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  attPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: OrchShapes.small,
  },
  attThumb: {
    width: 24,
    height: 24,
    borderRadius: 6,
  },
  attName: {
    maxWidth: 120,
  },
  dictationBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: OrchShapes.medium,
  },
  waveform: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 24,
    gap: 2,
  },
  waveBar: {
    width: 3,
    borderRadius: 2,
  },
  input: {
    maxHeight: 150,
    minHeight: 40,
    paddingHorizontal: 8,
    paddingVertical: 6,
    textAlignVertical: 'top',
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  leftControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  rightControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: OrchShapes.extraExtraLarge,
    overflow: 'hidden',
  },
});
