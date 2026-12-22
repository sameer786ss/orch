import type {
  ApprovalDecision,
  AttachmentInputDto,
  WorkedItemDto,
  WorkedToolCallStatus,
} from "@orch/api-client";
import { Image } from "expo-image";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import CodeHighlighter from "react-native-code-highlighter";
import { Renderer, useMarkdown, type RendererInterface } from "react-native-marked";
import { atomOneDarkReasonable } from "react-syntax-highlighter/dist/esm/styles/hljs";
import type { ChatRow } from "../../state/chatRows";
import { OrchColors, OrchFonts, OrchGlass, OrchRadii } from "../../theme/tokens";
import { Codicon, CodiconLoading, Codicons } from "../Codicon";
import { FileIcon } from "../FileIcon";
import { OrchBanner, OrchCopyButton, OrchShimmerText } from "../OrchPrimitives";
import { InlineApprovalCard, InlineQuestionCard } from "./InlinePrompts";

function toolGlyph(icon: string): string {
  switch (icon) {
    case "file":
      return Codicons.File;
    case "folder":
      return Codicons.Folder;
    case "terminal":
      return Codicons.Terminal;
    case "search":
      return Codicons.Search;
    case "globe":
      return Codicons.Globe;
    case "book":
      return Codicons.Book;
    case "zapOff":
      return Codicons.Warning;
    default:
      return Codicons.Chip;
  }
}

function statusColor(status: WorkedToolCallStatus): string {
  switch (status) {
    case "completed":
      return OrchColors.success;
    case "error":
    case "denied":
      return OrchColors.error;
    case "waiting_approval":
      return OrchColors.warning;
    default:
      return OrchColors.accent;
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

function formatTimestamp(ts?: number): string {
  if (!ts) return "";
  const ms = ts < 1e12 ? ts * 1000 : ts;
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

class OrchMarkdownRenderer extends Renderer implements RendererInterface {
  override code(text: string, language?: string): ReactNode {
    const lang = language?.trim() || "text";
    return (
      <View key={this.getKey()} style={styles.codeBlock}>
        <View style={styles.codeHeader}>
          <Text style={styles.codeLang}>{lang}</Text>
          <OrchCopyButton text={text} size={14} />
        </View>
        <CodeHighlighter
          hljsStyle={atomOneDarkReasonable}
          language={lang}
          scrollViewProps={{
            horizontal: true,
            contentContainerStyle: styles.codeScrollContent,
          }}
          textStyle={styles.codeText}
        >
          {text}
        </CodeHighlighter>
      </View>
    );
  }

  override codespan(text: string): ReactNode {
    return (
      <Text key={this.getKey()} style={styles.inlineCode}>
        {text}
      </Text>
    );
  }

  override link(children: string | ReactNode[], href: string): ReactNode {
    return (
      <Text
        key={this.getKey()}
        style={styles.mdLink}
        onPress={() => {
          if (href) void Linking.openURL(href).catch(() => undefined);
        }}
      >
        {children}
      </Text>
    );
  }
}

const markdownRenderer = new OrchMarkdownRenderer();

function ChatMarkdown({ text }: { text: string }) {
  const elements = useMarkdown(text, {
    renderer: markdownRenderer,
    colorScheme: "dark",
    theme: {
      colors: {
        text: OrchColors.textPrimary,
        code: OrchColors.surfaceElevated,
        link: OrchColors.accentGlow,
        border: OrchGlass.cardBorder,
      },
    },
    styles: {
      text: {
        fontFamily: OrchFonts.body,
        fontSize: 15,
        lineHeight: 22,
        color: OrchColors.textPrimary,
      },
      paragraph: {
        marginVertical: 4,
      },
      h1: {
        fontFamily: OrchFonts.display,
        fontSize: 22,
        lineHeight: 28,
        fontWeight: "600",
        color: OrchColors.textPrimary,
        marginVertical: 6,
      },
      h2: {
        fontFamily: OrchFonts.display,
        fontSize: 19,
        lineHeight: 25,
        fontWeight: "600",
        color: OrchColors.textPrimary,
        marginVertical: 5,
      },
      h3: {
        fontFamily: OrchFonts.display,
        fontSize: 16,
        lineHeight: 22,
        fontWeight: "600",
        color: OrchColors.textPrimary,
        marginVertical: 4,
      },
      blockquote: {
        borderLeftColor: OrchColors.accent,
        borderLeftWidth: 3,
        paddingLeft: 10,
        marginVertical: 6,
      },
    },
  });

  return (
    <View style={styles.markdownWrap}>
      {elements.map((el, idx) => (
        <Fragment key={`md_${idx}`}>{el}</Fragment>
      ))}
    </View>
  );
}

function AttachmentChip({ attachment }: { attachment: AttachmentInputDto }) {
  const isImage = attachment.mime.startsWith("image/");
  if (isImage) {
    return (
      <View style={styles.imageThumbWrap}>
        <Image source={{ uri: attachment.dataUrl }} style={styles.imageThumb} contentFit="cover" />
      </View>
    );
  }
  return (
    <View style={styles.fileChip}>
      <FileIcon name={attachment.name} size={15} />
      <Text style={styles.fileChipText} numberOfLines={1}>
        {attachment.name}
      </Text>
    </View>
  );
}

function UserBubble({
  text,
  attachments,
}: {
  text: string;
  attachments: AttachmentInputDto[];
}) {
  const [expanded, setExpanded] = useState(false);
  const longPrompt = text.length > 360 || text.split("\n").length > 6;

  return (
    <View style={styles.userOuter}>
      {attachments.length > 0 ? (
        <View style={styles.userAttachments}>
          {attachments.map((att, idx) => (
            <AttachmentChip key={`${att.name}_${idx}`} attachment={att} />
          ))}
        </View>
      ) : null}
      {text.trim().length > 0 ? (
        <Pressable
          onPress={() => {
            if (longPrompt) setExpanded((v) => !v);
          }}
          style={styles.userBubble}
        >
          <Text
            selectable
            numberOfLines={longPrompt && !expanded ? 6 : undefined}
            style={styles.userText}
          >
            {text}
          </Text>
          {longPrompt ? (
            <Text style={styles.expandToggle}>{expanded ? "Show less" : "Show more"}</Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

function WorkBlock({
  items,
  stopped,
  live,
  startedAt,
  durationMs,
  connectorIcons,
  onOpenFile,
}: {
  items: WorkedItemDto[];
  stopped: boolean;
  live: boolean;
  startedAt: number;
  durationMs?: number | null;
  connectorIcons: Record<string, string>;
  onOpenFile: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(live);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!live) return;
    setExpanded(true);
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [live]);

  const elapsed = durationMs ?? (live ? Math.max(0, now - startedAt) : 0);
  const toolCount = items.filter((i) => i.type === "tool_call").length;

  const summary = live
    ? "Working"
    : stopped
      ? "Stopped"
      : toolCount > 0
        ? `Worked · ${toolCount} step${toolCount === 1 ? "" : "s"}`
        : "Thought";

  return (
    <View style={styles.workCard}>
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        style={styles.workHeader}
      >
        <Codicon
          glyph={expanded ? Codicons.ChevronDown : Codicons.ChevronRight}
          size={14}
          color={OrchColors.textSecondary}
        />
        {live ? (
          <OrchShimmerText text={summary} fontSize={13} />
        ) : (
          <Text style={styles.workHeaderTitle}>{summary}</Text>
        )}
        {elapsed > 0 ? (
          <Text style={styles.workDuration}>{formatDuration(elapsed)}</Text>
        ) : null}
      </Pressable>

      {expanded && items.length > 0 ? (
        <View style={styles.workBody}>
          {items.map((item) => {
            if (item.type === "thought") {
              if (!item.text.trim()) return null;
              return (
                <View key={item.id} style={styles.thoughtRow}>
                  <Text selectable style={styles.thoughtText}>
                    {item.text.trim()}
                  </Text>
                </View>
              );
            }

            const disp = item.display;
            const label =
              item.status === "running" || item.status === "waiting_approval"
                ? disp.activeLabel
                : disp.label;
            const target = disp.filename ?? disp.targetText ?? disp.fullPath ?? "";
            const canOpen = Boolean(disp.opensArtifact && disp.fullPath);
            const iconUri = disp.connector ? connectorIcons[disp.connector] : undefined;

            return (
              <Pressable
                key={item.id}
                disabled={!canOpen}
                onPress={() => {
                  if (disp.fullPath) onOpenFile(disp.fullPath);
                }}
                style={({ pressed }) => [
                  styles.toolRow,
                  canOpen && pressed && { opacity: 0.75 },
                ]}
              >
                {item.status === "running" ? (
                  <CodiconLoading size={14} color={OrchColors.accent} />
                ) : iconUri ? (
                  <Image source={{ uri: iconUri }} style={styles.connectorTinyIcon} />
                ) : (
                  <Codicon
                    glyph={toolGlyph(disp.icon)}
                    size={14}
                    color={statusColor(item.status)}
                  />
                )}
                <Text style={styles.toolLabel} numberOfLines={1}>
                  {label}
                  {target ? (
                    <Text style={styles.toolTarget}> {target}</Text>
                  ) : null}
                  {disp.lineRange ? (
                    <Text style={styles.toolRange}> {disp.lineRange}</Text>
                  ) : null}
                </Text>
                {canOpen ? (
                  <Codicon glyph={Codicons.ChevronRight} size={12} color={OrchColors.textSecondary} />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

export function ChatRowView({
  row,
  submittingInteractions,
  connectorIcons,
  onOpenFile,
  onApproveTool,
  onRespondQuestion,
}: {
  row: ChatRow;
  submittingInteractions: Record<string, boolean>;
  connectorIcons: Record<string, string>;
  onOpenFile: (path: string) => void;
  onApproveTool: (interactionId: string, decision: ApprovalDecision) => void;
  onRespondQuestion: (interactionId: string, answer: string) => void;
}) {
  switch (row.kind) {
    case "user":
      return <UserBubble text={row.text} attachments={row.attachments} />;
    case "work":
      return (
        <WorkBlock
          items={row.items}
          stopped={row.stopped}
          live={row.live}
          startedAt={row.startedAt}
          durationMs={row.durationMs}
          connectorIcons={connectorIcons}
          onOpenFile={onOpenFile}
        />
      );
    case "text":
      return <ChatMarkdown text={row.text} />;
    case "compaction": {
      const b = row.block;
      const msg =
        b.status === "running"
          ? "Compacting conversation context..."
          : b.status === "failed"
            ? "Context compaction failed"
            : `Context compacted${b.tokensAfter != null ? ` (${b.tokensBefore.toLocaleString()} → ${b.tokensAfter.toLocaleString()} tokens)` : ""}`;
      return <OrchBanner text={msg} isError={b.status === "failed"} />;
    }
    case "pending":
      return (
        <View style={styles.pendingWrap}>
          <OrchShimmerText text={row.label} />
        </View>
      );
    case "notice":
      return <OrchBanner text={row.text} isError={row.isError} />;
    case "copy":
      return (
        <View style={styles.copyRow}>
          {row.text ? <OrchCopyButton text={row.text} size={15} /> : null}
          {row.ts ? <Text style={styles.timestamp}>{formatTimestamp(row.ts)}</Text> : null}
        </View>
      );
    case "approval":
      return (
        <InlineApprovalCard
          interaction={row.interaction}
          submitting={Boolean(submittingInteractions[row.interaction.id])}
          onApprove={onApproveTool}
        />
      );
    case "question":
      return (
        <InlineQuestionCard
          interaction={row.interaction}
          submitting={Boolean(submittingInteractions[row.interaction.id])}
          onRespond={onRespondQuestion}
        />
      );
  }
}

const styles = StyleSheet.create({
  userOuter: {
    alignItems: "flex-end",
    gap: 6,
  },
  userAttachments: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
  imageThumbWrap: {
    width: 72,
    height: 72,
    borderRadius: OrchRadii.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
  },
  imageThumb: {
    width: "100%",
    height: "100%",
  },
  fileChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: OrchColors.surfaceElevated,
    borderRadius: OrchRadii.full,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    paddingHorizontal: 12,
    paddingVertical: 7,
    maxWidth: 220,
  },
  fileChipText: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textPrimary,
    flexShrink: 1,
  },
  userBubble: {
    maxWidth: "85%",
    backgroundColor: OrchColors.surfaceRaised,
    borderRadius: OrchRadii.lg,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  userText: {
    fontFamily: OrchFonts.body,
    fontSize: 15,
    lineHeight: 22,
    color: OrchColors.textPrimary,
  },
  expandToggle: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    fontWeight: "600",
    color: OrchColors.accentGlow,
  },
  workCard: {
    borderRadius: OrchRadii.md,
    backgroundColor: "rgba(20, 19, 19, 0.72)",
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  workHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  workHeaderTitle: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "500",
    color: OrchColors.textSecondary,
    flex: 1,
  },
  workDuration: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
    marginLeft: "auto",
  },
  workBody: {
    gap: 6,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: OrchGlass.divider,
  },
  thoughtRow: {
    paddingVertical: 2,
  },
  thoughtText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    lineHeight: 18,
    color: OrchColors.textSecondary,
  },
  toolRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 3,
  },
  connectorTinyIcon: {
    width: 14,
    height: 14,
    borderRadius: 3,
  },
  toolLabel: {
    flex: 1,
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textPrimary,
  },
  toolTarget: {
    color: OrchColors.textSecondary,
    fontFamily: OrchFonts.mono,
    fontSize: 12,
  },
  toolRange: {
    color: OrchColors.textSecondary,
    fontSize: 11,
  },
  markdownWrap: {
    gap: 2,
  },
  codeBlock: {
    marginVertical: 6,
    borderRadius: OrchRadii.md,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    backgroundColor: OrchColors.obsidianDeep,
    overflow: "hidden",
  },
  codeHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: OrchColors.surface,
    borderBottomWidth: 1,
    borderBottomColor: OrchGlass.divider,
  },
  codeLang: {
    fontFamily: OrchFonts.mono,
    fontSize: 11,
    color: OrchColors.textSecondary,
    textTransform: "uppercase",
  },
  codeScrollContent: {
    padding: 12,
  },
  codeText: {
    fontFamily: OrchFonts.mono,
    fontSize: 12.5,
    lineHeight: 18,
  },
  inlineCode: {
    fontFamily: OrchFonts.mono,
    fontSize: 13,
    backgroundColor: OrchColors.surfaceElevated,
    color: OrchColors.syntaxString,
    paddingHorizontal: 4,
    borderRadius: 4,
  },
  mdLink: {
    color: OrchColors.accentGlow,
    textDecorationLine: "underline",
  },
  pendingWrap: {
    paddingVertical: 4,
  },
  copyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: -4,
  },
  timestamp: {
    fontFamily: OrchFonts.body,
    fontSize: 11,
    color: OrchColors.textSecondary,
  },
});
