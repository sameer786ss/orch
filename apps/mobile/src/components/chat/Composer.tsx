import type { ClientLimitsDto, DirEntryDto } from "@orch/api-client";
import {
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
} from "@orch/protocol";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useEffect, useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { listMentionFiles } from "../../state/workspaceStore";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../../theme/tokens";
import { useVoiceDictation } from "../../voice/dictation";
import { Codicon, CodiconLoading, Codicons } from "../Codicon";
import { FileIcon } from "../FileIcon";
import { OrchCircleIconButton, OrchShimmerText } from "../OrchPrimitives";

export interface PendingAttachment {
  id: string;
  uri: string;
  name: string;
  mime: string;
  sizeBytes: number;
  isImage: boolean;
}

interface MentionToken {
  startIndex: number;
  endIndex: number;
  query: string;
}

function findActiveMention(text: string, cursor: number): MentionToken | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const prefix = text.slice(0, safeCursor);
  const atIndex = prefix.lastIndexOf("@");
  if (atIndex < 0) return null;
  if (atIndex > 0 && !/\s/.test(prefix[atIndex - 1]!)) return null;
  const query = prefix.slice(atIndex + 1);
  if (/\s/.test(query)) return null;
  return { startIndex: atIndex, endIndex: safeCursor, query };
}

export function Composer({
  workspaceUri,
  limits,
  streaming,
  sending,
  disabled,
  attachments,
  onOpenAttach,
  onRemoveAttachment,
  onSend,
  onCancelRun,
  onNotice,
}: {
  workspaceUri: string;
  limits?: ClientLimitsDto;
  streaming: boolean;
  sending: boolean;
  disabled: boolean;
  attachments: PendingAttachment[];
  onOpenAttach: () => void;
  onRemoveAttachment: (id: string) => void;
  onSend: (text: string) => Promise<void>;
  onCancelRun: () => void;
  onNotice: (msg: string) => void;
}) {
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [mentions, setMentions] = useState<DirEntryDto[]>([]);
  const [partialSpeech, setPartialSpeech] = useState("");

  const maxTotalBytes = limits?.maxAttachmentTotalBytes ?? MAX_ATTACHMENT_TOTAL_BYTES;
  const maxFileBytes = limits?.maxAttachmentFileBytes ?? MAX_ATTACHMENT_SOURCE_BYTES;
  const totalAttachmentBytes = useMemo(
    () => attachments.reduce((sum, a) => sum + a.sizeBytes, 0),
    [attachments],
  );

  const activeMention = useMemo(() => findActiveMention(text, cursor), [text, cursor]);

  useEffect(() => {
    if (!activeMention) {
      setMentions([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void listMentionFiles(workspaceUri, activeMention.query, 12)
        .then((hits) => {
          if (!cancelled) setMentions(hits);
        })
        .catch(() => {
          if (!cancelled) setMentions([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeMention?.query, workspaceUri]);

  const dictation = useVoiceDictation({
    onPartial: (partial) => setPartialSpeech(partial),
    onFinal: (finalText) => {
      setPartialSpeech("");
      setText((prev) => {
        const trimmed = prev.trimEnd();
        return trimmed ? `${trimmed} ${finalText}` : finalText;
      });
    },
    onError: (msg) => {
      setPartialSpeech("");
      onNotice(msg);
    },
  });

  const handlePickMention = (entry: DirEntryDto) => {
    if (!activeMention) return;
    const before = text.slice(0, activeMention.startIndex);
    const after = text.slice(activeMention.endIndex);
    const inserted = `@${entry.path} `;
    const nextText = `${before}${inserted}${after}`;
    setText(nextText);
    setCursor(before.length + inserted.length);
    setMentions([]);
  };

  const canSend =
    !disabled &&
    !sending &&
    !dictation.isRecording &&
    (text.trim().length > 0 || attachments.length > 0);

  const handleSubmit = async () => {
    if (!canSend) return;
    const overFile = attachments.find((a) => a.sizeBytes > maxFileBytes);
    if (overFile) {
      onNotice(`${overFile.name} exceeds the file size limit.`);
      return;
    }
    if (totalAttachmentBytes > maxTotalBytes) {
      onNotice("Total attachment size exceeds limit.");
      return;
    }
    const payload = text;
    setText("");
    setCursor(0);
    setMentions([]);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      await onSend(payload);
    } catch {
      setText(payload);
    }
  };

  return (
    <View style={styles.container}>
      {mentions.length > 0 && activeMention ? (
        <View style={styles.mentionPopup}>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 190 }}>
            {mentions.map((entry) => (
              <Pressable
                key={entry.path}
                onPress={() => handlePickMention(entry)}
                style={({ pressed }) => [
                  styles.mentionRow,
                  pressed && { backgroundColor: OrchColors.surfaceRaised },
                ]}
              >
                <FileIcon name={entry.name} size={15} />
                <Text style={styles.mentionPath} numberOfLines={1}>
                  {entry.path}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.capsule}>
        {attachments.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.attachmentsRow}
          >
            {attachments.map((att) => (
              <View key={att.id} style={styles.attChip}>
                {att.isImage ? (
                  <Image source={{ uri: att.uri }} style={styles.attThumb} contentFit="cover" />
                ) : (
                  <FileIcon name={att.name} size={14} />
                )}
                <Text style={styles.attName} numberOfLines={1}>
                  {att.name}
                </Text>
                <Pressable onPress={() => onRemoveAttachment(att.id)} hitSlop={8}>
                  <Codicon glyph={Codicons.Close} size={13} color={OrchColors.textSecondary} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {dictation.isRecording ? (
          <View style={styles.dictationBanner}>
            <CodiconLoading size={14} color={OrchColors.accent} />
            <View style={{ flex: 1 }}>
              {partialSpeech ? (
                <Text style={styles.partialText} numberOfLines={2}>
                  {partialSpeech}
                </Text>
              ) : (
                <OrchShimmerText
                  text={dictation.status === "connecting" ? "Connecting mic..." : "Listening..."}
                  fontSize={13}
                />
              )}
            </View>
            <Pressable onPress={() => void dictation.cancel()} hitSlop={8}>
              <Text style={styles.dictationCancel}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        <TextInput
          value={text}
          onChangeText={(next) => {
            setText(next);
            setCursor(next.length);
          }}
          onSelectionChange={(ev) => setCursor(ev.nativeEvent.selection.end)}
          placeholder={streaming ? "Steer agent..." : "Ask Orch anything... (@ to mention files)"}
          placeholderTextColor={OrchColors.textSecondary}
          multiline
          editable={!disabled && !dictation.isRecording}
          style={styles.input}
        />

        <View style={styles.toolbar}>
          <View style={styles.leftActions}>
            <OrchCircleIconButton
              glyph={Codicons.Add}
              onPress={onOpenAttach}
              disabled={disabled || sending}
              size={OrchDimens.composerActionSize}
              iconSize={18}
            />
            <OrchCircleIconButton
              glyph={dictation.isRecording ? Codicons.PrimitiveSquare : Codicons.Mic}
              onPress={() => {
                if (dictation.isRecording) void dictation.stop();
                else void dictation.start();
              }}
              disabled={disabled || sending}
              backgroundColor={
                dictation.isRecording ? OrchColors.accent : OrchColors.surfaceRaised
              }
              color={dictation.isRecording ? OrchColors.background : OrchColors.textPrimary}
              size={OrchDimens.composerActionSize}
              iconSize={17}
            />
          </View>

          <View style={styles.rightActions}>
            {streaming ? (
              <OrchCircleIconButton
                glyph={Codicons.PrimitiveSquare}
                onPress={onCancelRun}
                backgroundColor={OrchColors.surfaceRaised}
                color={OrchColors.error}
                size={OrchDimens.composerActionSize}
                iconSize={15}
              />
            ) : null}

            <Pressable
              onPress={() => void handleSubmit()}
              disabled={!canSend}
              style={({ pressed }) => [
                styles.sendBtn,
                !canSend && styles.sendBtnDisabled,
                pressed && canSend && { opacity: 0.85 },
              ]}
            >
              {sending ? (
                <CodiconLoading size={16} color={OrchColors.background} />
              ) : (
                <>
                  {streaming ? <Text style={styles.steerText}>Steer</Text> : null}
                  <Codicon glyph={Codicons.ArrowUp} size={17} color={OrchColors.background} />
                </>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 8,
  },
  mentionPopup: {
    borderRadius: OrchRadii.md,
    backgroundColor: OrchColors.surfaceElevated,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
    overflow: "hidden",
  },
  mentionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  mentionPath: {
    flex: 1,
    fontFamily: OrchFonts.mono,
    fontSize: 12,
    color: OrchColors.textPrimary,
  },
  capsule: {
    borderRadius: OrchDimens.composerCapsuleRadius,
    backgroundColor: "rgba(20, 19, 19, 0.92)",
    borderWidth: 1,
    borderColor: OrchGlass.glassBorderRegular,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 8,
  },
  attachmentsRow: {
    gap: 8,
    paddingBottom: 2,
  },
  attChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: OrchColors.surfaceRaised,
    borderRadius: OrchRadii.full,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 190,
  },
  attThumb: {
    width: 18,
    height: 18,
    borderRadius: 4,
  },
  attName: {
    flexShrink: 1,
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textPrimary,
  },
  dictationBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: OrchColors.surfaceElevated,
    borderRadius: OrchRadii.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  partialText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textPrimary,
  },
  dictationCancel: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    fontWeight: "600",
    color: OrchColors.textSecondary,
  },
  input: {
    maxHeight: 136,
    minHeight: 38,
    fontFamily: OrchFonts.body,
    fontSize: 15,
    lineHeight: 21,
    color: OrchColors.textPrimary,
    paddingVertical: 2,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  leftActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  rightActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sendBtn: {
    height: OrchDimens.composerActionSize,
    minWidth: OrchDimens.composerActionSize,
    borderRadius: OrchDimens.composerActionSize / 2,
    backgroundColor: OrchColors.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    gap: 4,
  },
  sendBtnDisabled: {
    opacity: 0.38,
  },
  steerText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "600",
    color: OrchColors.background,
  },
});
