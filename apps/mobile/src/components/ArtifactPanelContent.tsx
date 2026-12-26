import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Surface, Text } from 'react-native-paper';
import { OrchButton, OrchIconButton } from './Actions';
import { OrchCopyButton } from './CopyButton';
import { OrchNotice } from './Feedback';
import { OrchCenteredLoader } from './Progress';
import { ChatMarkdown } from './chat/ChatMarkdown';
import {
  loadArtifact,
  saveArtifactToDevice,
  type ArtifactContent,
  type ArtifactRequest,
} from '../data/artifactLoader';
import { FileIcon } from '../icons/FileIcon';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchNative, type PdfPageDimension } from '../native/OrchNative';
import {
  OrchDarkColorsOverlay,
  OrchDimens,
  OrchShapes,
  useOrchTheme,
} from '../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../theme/typography';
import { highlightCodeLines, type HighlightSpan } from '../utils/codeHighlighter';
import { formatBytes } from '../utils/formatting';

function ZoomableImage({ uri }: { uri: string }) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const stageW = useSharedValue(0);
  const stageH = useSharedValue(0);

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = Math.max(1, Math.min(5, savedScale.value * e.scale));
    })
    .onEnd(() => {
      if (scale.value <= 1.05) {
        scale.value = withTiming(1);
        savedScale.value = 1;
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedX.value = 0;
        savedY.value = 0;
      } else {
        savedScale.value = scale.value;
        const maxX = Math.max(0, (stageW.value * (scale.value - 1)) / 2);
        const maxY = Math.max(0, (stageH.value * (scale.value - 1)) / 2);
        const clampedX = Math.max(-maxX, Math.min(maxX, translateX.value));
        const clampedY = Math.max(-maxY, Math.min(maxY, translateY.value));
        translateX.value = withTiming(clampedX);
        translateY.value = withTiming(clampedY);
        savedX.value = clampedX;
        savedY.value = clampedY;
      }
    });

  const pan = Gesture.Pan()
    .onUpdate((e) => {
      if (scale.value > 1) {
        const maxX = Math.max(0, (stageW.value * (scale.value - 1)) / 2);
        const maxY = Math.max(0, (stageH.value * (scale.value - 1)) / 2);
        translateX.value = Math.max(
          -maxX,
          Math.min(maxX, savedX.value + e.translationX),
        );
        translateY.value = Math.max(
          -maxY,
          Math.min(maxY, savedY.value + e.translationY),
        );
      }
    })
    .onEnd(() => {
      savedX.value = translateX.value;
      savedY.value = translateY.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (scale.value > 1.2) {
        scale.value = withTiming(1);
        savedScale.value = 1;
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedX.value = 0;
        savedY.value = 0;
      } else {
        scale.value = withTiming(2.4);
        savedScale.value = 2.4;
      }
    });

  const composed = Gesture.Simultaneous(pinch, pan, doubleTap);

  const animStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <View
      style={styles.flex}
      onLayout={(e) => {
        stageW.value = e.nativeEvent.layout.width;
        stageH.value = e.nativeEvent.layout.height;
      }}
    >
      <GestureDetector gesture={composed}>
        <Animated.View style={[styles.imageStage, animStyle]}>
          <Image source={{ uri }} contentFit="contain" style={styles.fullImage} />
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function PdfPageRow({
  fileUri,
  pageIndex,
  aspectRatio,
  targetWidth,
}: {
  fileUri: string;
  pageIndex: number;
  aspectRatio: number;
  targetWidth: number;
}) {
  const { colors } = useOrchTheme();
  const [renderedUri, setRenderedUri] = useState<string | null>(null);
  const [renderError, setRenderError] = useState(false);
  const pageHeight = Math.max(120, Math.round(targetWidth / Math.max(0.2, aspectRatio)));

  useEffect(() => {
    let cancelled = false;
    setRenderedUri(null);
    setRenderError(false);
    void OrchNative.renderPdfPage(fileUri, pageIndex, Math.round(targetWidth * 2))
      .then((uri) => {
        if (!cancelled) setRenderedUri(uri);
      })
      .catch(() => {
        if (!cancelled) setRenderError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [fileUri, pageIndex, targetWidth]);

  return (
    <View
      style={[
        styles.pdfPageBox,
        {
          width: targetWidth,
          height: pageHeight,
          backgroundColor: colors.surfaceContainerLow,
        },
      ]}
    >
      {renderedUri ? (
        <Image
          source={{ uri: renderedUri }}
          contentFit="contain"
          style={styles.fullImage}
        />
      ) : renderError ? (
        <View style={styles.pdfError}>
          <Symbol glyph={Symbols.Error} size={22} color={colors.error} />
          <Text style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}>
            Unable to render page {pageIndex + 1}
          </Text>
        </View>
      ) : (
        <OrchCenteredLoader />
      )}
    </View>
  );
}

function PdfViewer({ fileUri }: { fileUri: string }) {
  const { width } = useWindowDimensions();
  const [pages, setPages] = useState<PdfPageDimension[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void OrchNative.getPdfInfo(fileUri)
      .then((info) => {
        if (!cancelled) {
          setPages(info.pages);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to open PDF');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fileUri]);

  if (loading) return <OrchCenteredLoader />;
  if (error) {
    return (
      <View style={styles.padded}>
        <OrchNotice message={error} tone="error" />
      </View>
    );
  }

  const targetWidth = Math.max(240, Math.min(720, width - 32));

  return (
    <FlatList
      data={pages}
      keyExtractor={(_, idx) => String(idx)}
      contentContainerStyle={styles.pdfList}
      renderItem={({ item, index }) => (
        <PdfPageRow
          fileUri={fileUri}
          pageIndex={index}
          aspectRatio={item.aspectRatio}
          targetWidth={targetWidth}
        />
      )}
    />
  );
}

function CodeViewer({
  text,
  title,
  truncated,
}: {
  text: string;
  title: string;
  truncated?: boolean;
}) {
  const { colors, extra } = useOrchTheme();
  const highlighted = useMemo(
    () => highlightCodeLines(text, title, extra.syntax),
    [text, title, extra.syntax],
  );

  return (
    <View style={styles.flex}>
      {truncated ? (
        <View style={styles.padded}>
          <OrchNotice
            tone="warning"
            message="Showing preview (large file truncated)."
          />
        </View>
      ) : null}
      <FlatList
        data={highlighted}
        keyExtractor={(_, idx) => String(idx)}
        initialNumToRender={45}
        maxToRenderPerBatch={60}
        windowSize={7}
        contentContainerStyle={styles.codeContent}
        renderItem={({ item, index }) => (
          <View style={styles.codeRow}>
            <Text
              style={[
                CodeTextStyle,
                styles.gutter,
                { color: colors.onSurfaceVariant },
              ]}
            >
              {String(index + 1).padStart(4, ' ')}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <Text selectable style={[CodeTextStyle, { color: colors.onSurface }]}>
                {item.length === 0
                  ? ' '
                  : item.map((sp: HighlightSpan, sIdx: number) => (
                      <Text
                        key={sIdx}
                        style={sp.color ? { color: sp.color } : undefined}
                      >
                        {sp.text}
                      </Text>
                    ))}
              </Text>
            </ScrollView>
          </View>
        )}
      />
    </View>
  );
}

export function ArtifactPanelContent({
  request,
  allowMention = false,
  onMentionPath,
  onSnackbar,
}: {
  request: ArtifactRequest;
  allowMention?: boolean;
  onMentionPath?: (path: string) => void;
  onSnackbar: (msg: string) => void;
}) {
  const { colors } = useOrchTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState<ArtifactContent | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setContent(null);
    void loadArtifact({
      workspaceUri: request.workspaceUri,
      path: request.path,
      localUri: request.localUri,
      mime: request.mime,
      title: request.title,
    })
      .then((res) => {
        if (!cancelled) {
          setContent(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load file');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    request.path,
    request.workspaceUri,
    request.localUri,
    request.mime,
    request.title,
  ]);

  const canMention = Boolean(
    allowMention && onMentionPath && !request.localUri && request.workspaceUri,
  );

  const handleSave = async () => {
    if (!content) return;
    try {
      const saved = await saveArtifactToDevice(content);
      if (saved) onSnackbar('Saved to device');
    } catch (err) {
      onSnackbar(err instanceof Error ? err.message : 'Failed to save file');
    }
  };

  return (
    <View style={styles.flex}>
      {content ? (
        <View
          style={[
            styles.toolbar,
            { borderBottomColor: colors.outlineVariant },
          ]}
        >
          <View style={styles.toolbarLeft}>
            <FileIcon name={content.title} size={18} />
            <Text
              numberOfLines={1}
              style={[
                OrchTextStyles.labelMedium,
                { color: colors.onSurfaceVariant, flex: 1 },
              ]}
            >
              {content.filePath}
            </Text>
          </View>
          <View style={styles.toolbarActions}>
            {content.kind === 'Text' || content.kind === 'Markdown' ? (
              <OrchCopyButton text={content.text} accessibilityLabel="Copy file" />
            ) : null}
            <OrchIconButton
              glyph={Symbols.Download}
              size="extra-small"
              accessibilityLabel="Save to device"
              onPress={() => void handleSave()}
            />
            {canMention ? (
              <OrchButton
                label="Mention"
                variant="tonal"
                size="extra-small"
                glyph={Symbols.AlternateEmail}
                onPress={() => onMentionPath?.(content.filePath)}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {loading ? (
        <OrchCenteredLoader />
      ) : error ? (
        <View style={styles.padded}>
          <OrchNotice message={error} tone="error" />
        </View>
      ) : content?.kind === 'Image' ? (
        <OrchDarkColorsOverlay>
          <View style={[styles.flex, { backgroundColor: '#0E0D0C' }]}>
            <ZoomableImage uri={content.uri} />
          </View>
        </OrchDarkColorsOverlay>
      ) : content?.kind === 'Pdf' ? (
        <PdfViewer fileUri={content.fileUri} />
      ) : content?.kind === 'Markdown' ? (
        <ScrollView contentContainerStyle={styles.markdownPad}>
          <ChatMarkdown markdown={content.text} />
        </ScrollView>
      ) : content?.kind === 'DownloadOnly' ? (
        <View style={styles.downloadCenter}>
          <Surface
            elevation={0}
            backgroundColor={colors.surfaceContainerHigh}
            borderRadius={OrchShapes.extraLarge}
            style={styles.downloadCard}
          >
            <FileIcon name={content.title} size={42} />
            <Text
              style={[OrchTextStyles.titleMedium, { color: colors.onSurface }]}
            >
              {content.title}
            </Text>
            {content.sizeBytes != null ? (
              <Text
                style={[
                  OrchTextStyles.bodySmall,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {formatBytes(content.sizeBytes)} · {content.mime}
              </Text>
            ) : null}
            <OrchButton
              label="Save to device"
              glyph={Symbols.Download}
              onPress={() => void handleSave()}
            />
          </Surface>
        </View>
      ) : content?.kind === 'Text' ? (
        <CodeViewer
          text={content.text}
          title={content.title}
          truncated={content.truncated}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  padded: {
    padding: OrchDimens.PageGutter,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolbarLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  toolbarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  imageStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullImage: {
    width: '100%',
    height: '100%',
  },
  pdfList: {
    alignItems: 'center',
    gap: 12,
    padding: 16,
  },
  pdfPageBox: {
    borderRadius: OrchShapes.medium,
    overflow: 'hidden',
  },
  pdfError: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 16,
  },
  markdownPad: {
    padding: OrchDimens.PageGutter,
    paddingBottom: 32,
  },
  codeContent: {
    paddingVertical: 10,
    paddingRight: 16,
  },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 1,
  },
  gutter: {
    width: 44,
    paddingRight: 10,
    textAlign: 'right',
    opacity: 0.55,
  },
  downloadCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: OrchDimens.PageGutter,
  },
  downloadCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: OrchShapes.extraLarge,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
});
