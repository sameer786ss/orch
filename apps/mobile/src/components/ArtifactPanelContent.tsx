import { Image } from 'expo-image';
import { AtSign, Download, ExternalLink } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import {
  loadArtifact,
  previewArtifactLocally,
  saveArtifactToDevice,
  type ArtifactContent,
  type ArtifactRequest,
} from '@/data/artifactLoader';
import { FileIcon } from '@/icons/FileIcon';
import { formatBytes } from '@/utils/formatting';
import { FullCodeViewer } from './CodeBlockView';
import { CopyButton } from './CopyButton';
import { NoticeBanner } from './NoticeBanner';
import { CenteredLoader } from './StatusIndicators';
import { ChatMarkdown } from './chat/ChatMarkdown';

function ZoomableStage({ children }: { children: React.ReactNode }) {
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
    .minPointers(1)
    .manualActivation(true)
    .onTouchesMove((_, state) => {
      if (scale.value > 1.05) {
        state.activate();
      } else {
        state.fail();
      }
    })
    .onUpdate((e) => {
      if (scale.value > 1.05) {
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
      className="flex-1"
      onLayout={(e) => {
        stageW.value = e.nativeEvent.layout.width;
        stageH.value = e.nativeEvent.layout.height;
      }}
    >
      <GestureDetector gesture={composed}>
        <Animated.View
          className="w-full flex-1 items-center justify-center"
          style={animStyle}
        >
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

export function ArtifactPanelContent({
  request,
  allowMention = false,
  onMentionPath,
  onSnackbar,
  onOpenArtifact,
}: {
  request: ArtifactRequest;
  allowMention?: boolean;
  onMentionPath?: (path: string) => void;
  onSnackbar: (msg: string) => void;
  onOpenArtifact?: (req: ArtifactRequest) => void;
}) {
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

  const handleNativePreview = async () => {
    if (!content || content.kind !== 'DownloadOnly') return;
    try {
      const opened = await previewArtifactLocally(content.fileUri);
      if (!opened) {
        onSnackbar('No installed app can open this file type');
      }
    } catch (err) {
      onSnackbar(err instanceof Error ? err.message : 'Unable to preview file');
    }
  };

  return (
    <View className="flex-1">
      {content ? (
        <View className="border-border flex-row items-center justify-between gap-2 border-b px-5 py-2">
          <View className="flex-1 flex-row items-center gap-2">
            <FileIcon name={content.title} size={18} />
            <Text
              numberOfLines={1}
              className="text-muted-foreground flex-1 text-xs font-medium"
            >
              {content.filePath}
            </Text>
          </View>
          <View className="flex-row items-center gap-1">
            {content.kind === 'Text' || content.kind === 'Markdown' ? (
              <CopyButton text={content.text} accessibilityLabel="Copy file" />
            ) : null}
            <Button
              variant="ghost"
              size="icon-xs"
              accessibilityLabel="Save to device"
              onPress={() => void handleSave()}
            >
              <Icon as={Download} className="text-foreground size-4.5" />
            </Button>
            {canMention ? (
              <Button
                variant="secondary"
                size="xs"
                onPress={() => onMentionPath?.(content.filePath)}
              >
                <Icon as={AtSign} className="text-foreground size-3.5" />
                <Text>Mention</Text>
              </Button>
            ) : null}
          </View>
        </View>
      ) : null}

      {loading ? (
        <CenteredLoader />
      ) : error ? (
        <View className="p-5">
          <NoticeBanner message={error} tone="error" />
        </View>
      ) : content?.kind === 'Image' ? (
        <View className="bg-terminal flex-1">
          <ZoomableStage>
            <Image
              source={{ uri: content.uri }}
              contentFit="contain"
              style={{ width: '100%', height: '100%' }}
            />
          </ZoomableStage>
        </View>
      ) : content?.kind === 'Markdown' ? (
        <ScrollView contentContainerClassName="p-5 pb-8">
          <ChatMarkdown
            markdown={content.text}
            workspaceUri={request.workspaceUri}
            onOpenWorkspaceFile={
              onOpenArtifact
                ? (path, title) =>
                    onOpenArtifact({
                      path,
                      title,
                      workspaceUri: request.workspaceUri,
                    })
                : undefined
            }
          />
        </ScrollView>
      ) : content?.kind === 'DownloadOnly' ? (
        <View className="flex-1 items-center justify-center p-5">
          <Card className="bg-surface-high w-full max-w-[340px] rounded-2xl border-0 py-6">
            <CardContent className="items-center gap-2.5 px-6">
              <FileIcon name={content.title} size={42} />
              <Text className="text-foreground text-center text-base font-semibold">
                {content.title}
              </Text>
              {content.sizeBytes != null ? (
                <Text className="text-muted-foreground text-center text-xs">
                  {formatBytes(content.sizeBytes)} · {content.mime}
                </Text>
              ) : null}
              <View className="mt-2 flex-row gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  className="rounded-full"
                  onPress={() => void handleNativePreview()}
                >
                  <Icon as={ExternalLink} className="text-secondary-foreground size-4" />
                  <Text>Open</Text>
                </Button>
                <Button
                  size="sm"
                  className="rounded-full"
                  onPress={() => void handleSave()}
                >
                  <Icon as={Download} className="text-primary-foreground size-4" />
                  <Text>Save to device</Text>
                </Button>
              </View>
            </CardContent>
          </Card>
        </View>
      ) : content?.kind === 'Text' ? (
        <FullCodeViewer
          text={content.text}
          fileName={content.title}
          truncated={content.truncated}
        />
      ) : null}
    </View>
  );
}
