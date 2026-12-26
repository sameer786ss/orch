import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import {
  formatDurationSeconds,
  formatTokens,
} from '@orch/api-client/pure';
import {
  MAX_WORKED_FILE_CHIPS,
  USER_MESSAGE_COLLAPSED_LINES,
  type ChangedFileChip,
  type ChatRow,
  type CompactionBlockDto,
} from '../../data/chatRows';
import { FileIcon } from '../../icons/FileIcon';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { OrchCopyButton } from '../CopyButton';
import { useNowMillis } from '../HomeChrome';
import { OrchRunStatusIndicator } from '../Progress';
import { OrchExpandable } from '../ScreenLayout';
import { ChatMarkdown } from './ChatMarkdown';

function formatMessageClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function LiveElapsed({ startedAt }: { startedAt: number }) {
  const { colors } = useOrchTheme();
  const nowMs = useNowMillis(true, 1000);
  const label = formatDurationSeconds(Math.max(0, nowMs - startedAt), true);
  if (!label) return null;
  return (
    <Text style={[OrchTextStyles.LabelSmallTabular, { color: colors.onSurfaceVariant }]}>
      {label}
    </Text>
  );
}

const UserBubble = React.memo(function UserBubble({
  text,
  attachments,
  pending = false,
  onOpenAttachment,
}: {
  text: string;
  attachments: Array<{ name: string; mime: string; uri: string }>;
  pending?: boolean;
  onOpenAttachment?: (params: { name: string; mime: string; uri: string }) => void;
}) {
  const { colors } = useOrchTheme();
  const [expanded, setExpanded] = useState(false);
  const lines = (text || '').split('\n');
  const needsCollapse =
    lines.length > USER_MESSAGE_COLLAPSED_LINES || (text?.length ?? 0) > 420;

  return (
    <View style={[styles.userOuter, pending && styles.optimisticFade]}>
      <View
        style={[
          styles.userBubble,
          { backgroundColor: colors.surfaceContainerHigh },
        ]}
      >
        {attachments.length > 0 ? (
          <View style={styles.userAttachments}>
            {attachments.map((att, idx) => {
              const isImg = att.mime.startsWith('image/');
              return (
                <Pressable
                  key={`${att.name}:${idx}`}
                  disabled={!onOpenAttachment}
                  onPress={() => onOpenAttachment?.(att)}
                  android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                  style={[
                    styles.attChip,
                    { backgroundColor: colors.surfaceContainerHighest },
                  ]}
                >
                  {isImg ? (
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
                    style={[OrchTextStyles.labelSmall, { color: colors.onSurface }]}
                  >
                    {att.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {text.trim() ? (
          <>
            <Text
              selectable
              numberOfLines={
                needsCollapse && !expanded ? USER_MESSAGE_COLLAPSED_LINES : undefined
              }
              style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}
            >
              {text}
            </Text>
            {needsCollapse ? (
              <Pressable onPress={() => setExpanded((e) => !e)} hitSlop={6}>
                <Text style={[OrchTextStyles.labelMedium, { color: colors.primary }]}>
                  {expanded ? 'Show less' : 'Show more'}
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>
    </View>
  );
});

const WorkSummaryRow = React.memo(function WorkSummaryRow({
  runId,
  blockId,
  startedAt,
  live,
  hasFailure,
  statusText,
  changedFiles,
  onOpenWorkPanel,
  onOpenFile,
}: {
  runId: string;
  blockId: string;
  startedAt: number;
  live: boolean;
  hasFailure: boolean;
  statusText: string;
  changedFiles: ChangedFileChip[];
  onOpenWorkPanel: (runId: string, blockId: string) => void;
  onOpenFile: (fullPath: string, label: string) => void;
}) {
  const { colors } = useOrchTheme();
  const visibleFiles = changedFiles.slice(0, MAX_WORKED_FILE_CHIPS);
  const overflowCount = Math.max(0, changedFiles.length - MAX_WORKED_FILE_CHIPS);

  const indicatorColor = live
    ? colors.primary
    : hasFailure
      ? colors.error
      : colors.onSurfaceVariant;

  return (
    <View style={styles.workWrap}>
      <Pressable
        onPress={() => onOpenWorkPanel(runId, blockId)}
        android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
        style={({ pressed }) => [
          styles.workTrigger,
          pressed && { opacity: 0.78 },
        ]}
      >
        <OrchRunStatusIndicator
          running={live}
          color={indicatorColor}
          halo={live}
          size={15}
        />
        <Text
          numberOfLines={1}
          style={[
            OrchTextStyles.labelMedium,
            styles.workLabel,
            { color: live ? colors.onSurface : colors.onSurfaceVariant },
          ]}
        >
          {statusText}
        </Text>
        {live ? <LiveElapsed startedAt={startedAt} /> : null}
        <Symbol
          glyph={Symbols.ChevronRight}
          size={16}
          color={colors.onSurfaceVariant}
        />
      </Pressable>

      {changedFiles.length > 0 ? (
        <View style={styles.changedFilesRow}>
          {visibleFiles.map((f) => (
            <Pressable
              key={f.fullPath}
              onPress={() => onOpenFile(f.fullPath, f.label)}
              android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
              style={[
                styles.changedFileChip,
                {
                  backgroundColor: colors.surfaceContainer,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <FileIcon name={f.label} size={15} />
              <Text
                numberOfLines={1}
                style={[OrchTextStyles.labelSmall, { color: colors.onSurface }]}
              >
                {f.label}
              </Text>
            </Pressable>
          ))}
          {overflowCount > 0 ? (
            <Pressable
              onPress={() => onOpenWorkPanel(runId, blockId)}
              android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
              style={[
                styles.changedFileChip,
                {
                  backgroundColor: colors.surfaceContainer,
                  borderColor: colors.outlineVariant,
                },
              ]}
            >
              <Text
                style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}
              >
                +{overflowCount}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const CompactionSummaryRow = React.memo(function CompactionSummaryRow({
  block,
}: {
  block: CompactionBlockDto;
}) {
  const { colors } = useOrchTheme();
  const [expanded, setExpanded] = useState(false);
  const running = block.status === 'running';
  const beforeStr = formatTokens(block.tokensBefore);
  const afterStr =
    block.tokensAfter != null ? formatTokens(block.tokensAfter) : '…';

  return (
    <View
      style={[
        styles.compactionCard,
        {
          backgroundColor: colors.surfaceContainer,
          borderColor: colors.outlineVariant,
        },
      ]}
    >
      <Pressable
        onPress={() => {
          if (block.summary) setExpanded((e) => !e);
        }}
        android_ripple={
          block.summary ? { color: `${colors.onSurface}18`, foreground: true } : undefined
        }
        style={styles.compactionHeader}
      >
        <OrchRunStatusIndicator
          running={running}
          color={running ? colors.primary : colors.onSurfaceVariant}
          halo={running}
          size={14}
        />
        <Text
          numberOfLines={1}
          style={[
            OrchTextStyles.labelMedium,
            styles.workLabel,
            { color: colors.onSurfaceVariant },
          ]}
        >
          {running
            ? 'Compacting context…'
            : `Context compacted · ${beforeStr} → ${afterStr}`}
        </Text>
        {block.summary ? (
          <Symbol
            glyph={expanded ? Symbols.ExpandLess : Symbols.ExpandMore}
            size={18}
            color={colors.onSurfaceVariant}
          />
        ) : null}
      </Pressable>

      <OrchExpandable expanded={expanded && Boolean(block.summary)}>
        <View style={styles.compactionBody}>
          <ChatMarkdown markdown={block.summary ?? ''} />
        </View>
      </OrchExpandable>
    </View>
  );
});

export const ChatRowRenderer = React.memo(function ChatRowRenderer({
  row,
  workspaceUri,
  onOpenWorkPanel,
  onOpenWorkspaceFile,
  onOpenUserAttachment,
}: {
  row: ChatRow;
  workspaceUri: string | null;
  onOpenWorkPanel: (runId: string, blockId: string) => void;
  onOpenWorkspaceFile: (fullPath: string, title: string) => void;
  onOpenUserAttachment: (att: {
    name: string;
    mime: string;
    dataUrl: string;
  }) => void;
}) {
  const { colors } = useOrchTheme();

  switch (row.type) {
    case 'user':
      return (
        <UserBubble
          text={row.block.text || ''}
          attachments={(row.block.attachments ?? []).map((a) => ({
            name: a.name,
            mime: a.mime,
            uri: a.dataUrl,
          }))}
          onOpenAttachment={(att) =>
            onOpenUserAttachment({
              name: att.name,
              mime: att.mime,
              dataUrl: att.uri,
            })
          }
        />
      );
    case 'optimistic_user':
      return (
        <UserBubble
          text={row.text}
          attachments={row.attachments.map((a) => ({
            name: a.name,
            mime: a.mime,
            uri: a.uri,
          }))}
          pending
        />
      );
    case 'work':
      return (
        <WorkSummaryRow
          runId={row.runId}
          blockId={row.blockId}
          startedAt={row.startedAt}
          live={row.live}
          hasFailure={row.hasFailure}
          statusText={row.statusText}
          changedFiles={row.changedFiles}
          onOpenWorkPanel={onOpenWorkPanel}
          onOpenFile={onOpenWorkspaceFile}
        />
      );
    case 'compaction':
      return <CompactionSummaryRow block={row.block} />;
    case 'bot':
      return (
        <View style={styles.botWrap}>
          <ChatMarkdown
            markdown={row.text}
            workspaceUri={workspaceUri}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
          />
        </View>
      );
    case 'pending':
      return (
        <View style={styles.pendingWrap}>
          <OrchRunStatusIndicator
            running
            color={colors.primary}
            halo
            size={15}
          />
          <Text
            style={[
              OrchTextStyles.labelMedium,
              { color: colors.onSurfaceVariant },
            ]}
          >
            {row.label}
          </Text>
        </View>
      );
    case 'copy': {
      const clock = formatMessageClock(row.timestampMs);
      return (
        <View style={styles.copyRow}>
          <OrchCopyButton
            text={row.turnText}
            accessibilityLabel="Copy response"
          />
          {clock ? (
            <Text
              style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}
            >
              {clock}
            </Text>
          ) : null}
        </View>
      );
    }
  }
});

const styles = StyleSheet.create({
  userOuter: {
    alignItems: 'flex-end',
    paddingHorizontal: OrchDimens.PageGutter,
    marginVertical: 6,
  },
  optimisticFade: {
    opacity: 0.78,
  },
  userBubble: {
    maxWidth: '88%',
    borderRadius: OrchShapes.extraLarge,
    paddingHorizontal: 16,
    paddingVertical: 11,
    gap: 8,
  },
  userAttachments: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  attChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: OrchShapes.small,
    maxWidth: 200,
    overflow: 'hidden',
  },
  attThumb: {
    width: 24,
    height: 24,
    borderRadius: 6,
  },
  workWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    marginVertical: 4,
    gap: 6,
  },
  workTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
    borderRadius: OrchShapes.small,
    overflow: 'hidden',
  },
  workLabel: {
    flex: 1,
  },
  changedFilesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingLeft: 26,
  },
  changedFileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: OrchShapes.small,
    borderWidth: 1,
    maxWidth: 190,
    overflow: 'hidden',
  },
  compactionCard: {
    marginHorizontal: OrchDimens.PageGutter,
    marginVertical: 4,
    borderRadius: OrchShapes.medium,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    overflow: 'hidden',
  },
  compactionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  compactionBody: {
    paddingTop: 8,
  },
  botWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    marginVertical: 4,
  },
  pendingWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 8,
  },
  copyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: OrchDimens.PageGutter - 2,
    paddingTop: 2,
    paddingBottom: 10,
  },
});
