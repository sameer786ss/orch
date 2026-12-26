import React, { useMemo } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { Surface, Text } from 'react-native-paper';
import {
  basenameOfPath,
  searchFileNames,
} from '@orch/api-client/pure';
import { OrchIconButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import type { StagedAttachment } from '../../data/attachmentUploader';
import { useDictationStore } from '../../data/dictationStore';
import { FileIcon } from '../../icons/FileIcon';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

function extractMentionQuery(text: string): string | null {
  const m = text.match(/(?:^|\s)@([^\s@]*)$/);
  return m ? (m[1] ?? '') : null;
}

function DictationWaveformBar({ onStop }: { onStop: () => void }) {
  const { colors } = useOrchTheme();
  const dictating = useDictationStore((s) => s.dictating);
  const levels = useDictationStore((s) => s.levels);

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
        {levels.map((lvl, idx) => (
          <View
            key={idx}
            style={[
              styles.waveBar,
              {
                height: Math.max(4, Math.min(22, Math.round(lvl * 22))),
                backgroundColor: colors.primary,
              },
            ]}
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

export function Composer({
  text,
  onChangeText,
  attachments,
  onRemoveAttachment,
  onOpenAttachSheet,
  onSend,
  onStopRun,
  onOpenModelSheet,
  modelLabel,
  running,
  sending,
  onToggleDictation,
  indexedFilePaths,
  onInsertMention,
}: {
  text: string;
  onChangeText: (next: string) => void;
  attachments: StagedAttachment[];
  onRemoveAttachment: (id: string) => void;
  onOpenAttachSheet: () => void;
  onSend: () => void;
  onStopRun: () => void;
  onOpenModelSheet: () => void;
  modelLabel: string;
  running: boolean;
  sending: boolean;
  onToggleDictation: () => void;
  indexedFilePaths: string[];
  onInsertMention: (filePath: string) => void;
}) {
  const { colors } = useOrchTheme();
  const dictating = useDictationStore((s) => s.dictating);
  const dictationConnecting = useDictationStore((s) => s.connecting);
  const dictationError = useDictationStore((s) => s.error);
  const clearDictationError = useDictationStore((s) => s.clearError);

  const mentionQuery = useMemo(() => extractMentionQuery(text), [text]);
  const mentionSuggestions = useMemo(() => {
    if (mentionQuery == null || indexedFilePaths.length === 0) return [];
    return searchFileNames(indexedFilePaths, mentionQuery, 8);
  }, [mentionQuery, indexedFilePaths]);

  const canSend =
    (text.trim().length > 0 || attachments.length > 0) && !sending;

  return (
    <View style={styles.outer}>
      {dictationError ? (
        <OrchNotice
          message={dictationError}
          tone="error"
          actionLabel="Dismiss"
          onAction={clearDictationError}
          style={styles.errBanner}
        />
      ) : null}

      {mentionSuggestions.length > 0 ? (
        <Surface
          elevation={2}
          backgroundColor={colors.surfaceContainerHigh}
          borderRadius={OrchShapes.large}
          style={[
            styles.mentionPopup,
            { borderColor: colors.outlineVariant },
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
                  onInsertMention(filePath);
                }}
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
        </Surface>
      ) : null}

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
                  onPress={() => onRemoveAttachment(att.id)}
                  hitSlop={6}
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
          onChangeText={onChangeText}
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

        <DictationWaveformBar onStop={onToggleDictation} />

        <View style={styles.toolbarRow}>
          <View style={styles.leftControls}>
            <OrchIconButton
              glyph={Symbols.Add}
              size="extra-small"
              accessibilityLabel="Add attachments or files"
              onPress={() => {
                void Haptics.selectionAsync();
                onOpenAttachSheet();
              }}
            />
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                onOpenModelSheet();
              }}
              style={[
                styles.modelPill,
                { backgroundColor: colors.surfaceContainerHighest },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  OrchTextStyles.labelSmall,
                  { color: colors.onSurfaceVariant, maxWidth: 160 },
                ]}
              >
                {modelLabel}
              </Text>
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
                accessibilityLabel="Voice dictation"
                onPress={() => {
                  void Haptics.selectionAsync();
                  onToggleDictation();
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
                  onStopRun();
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
                  onSend();
                }}
              />
            )}
          </View>
        </View>
      </View>
    </View>
  );
}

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
  },
  mentionScroll: {
    paddingVertical: 4,
  },
  mentionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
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
    paddingVertical: 5,
    borderRadius: OrchShapes.extraExtraLarge,
  },
});
