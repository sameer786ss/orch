import { Zoomable } from "@likashefqet/react-native-image-zoom";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { Fragment, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import CodeHighlighter from "react-native-code-highlighter";
import { useMarkdown } from "react-native-marked";
import Pdf from "react-native-pdf";
import { SvgXml } from "react-native-svg";
import { atomOneDarkReasonable } from "react-syntax-highlighter/dist/esm/styles/hljs";
import { Codicon, CodiconLoading, Codicons } from "../components/Codicon";
import { FileIcon } from "../components/FileIcon";
import {
  formatByteSize,
  OrchActionChip,
  OrchBanner,
  OrchBottomSheetModal,
  OrchCenteredShimmer,
  OrchCopyButton,
  OrchHeaderIconButton,
  OrchPrimaryButton,
  OrchSheetHeader,
} from "../components/OrchPrimitives";
import { useArtifactStore, type ArtifactContent } from "../state/artifactStore";
import { OrchColors, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

function VideoArtifactView({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
  });
  return (
    <View style={styles.mediaCenter}>
      <VideoView
        player={player}
        style={styles.video}
        nativeControls
        fullscreenOptions={{ enable: true }}
      />
    </View>
  );
}

function AudioArtifactView({ uri, title }: { uri: string; title: string }) {
  const player = useAudioPlayer(uri);
  const status = useAudioPlayerStatus(player);
  const duration = Math.max(0, status.duration || 0);
  const current = Math.max(0, status.currentTime || 0);

  return (
    <View style={styles.mediaCenter}>
      <View style={styles.audioCard}>
        <Codicon glyph={Codicons.FileMedia} size={28} color={OrchColors.accent} />
        <Text style={styles.audioTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.audioTime}>
          {`${Math.floor(current)}s / ${Math.floor(duration)}s`}
        </Text>
        <OrchPrimaryButton
          text={status.playing ? "Pause" : "Play"}
          icon={status.playing ? Codicons.PrimitiveSquare : Codicons.ChevronRight}
          onPress={() => {
            if (status.playing) player.pause();
            else player.play();
          }}
        />
      </View>
    </View>
  );
}

function MarkdownArtifactView({ text }: { text: string }) {
  const elements = useMarkdown(text, {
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
      h1: {
        fontFamily: OrchFonts.display,
        fontSize: 22,
        color: OrchColors.textPrimary,
      },
      h2: {
        fontFamily: OrchFonts.display,
        fontSize: 19,
        color: OrchColors.textPrimary,
      },
    },
  });
  return (
    <ScrollView contentContainerStyle={styles.scrollContent}>
      {elements.map((el, i) => (
        <Fragment key={`art_md_${i}`}>{el}</Fragment>
      ))}
    </ScrollView>
  );
}

function ArtifactBody({
  content,
  title,
  rawMarkdown,
  onShare,
  saving,
}: {
  content: ArtifactContent;
  title: string;
  rawMarkdown: boolean;
  onShare: () => void;
  saving: boolean;
}) {
  if (content.kind === "text" || (content.kind === "markdown" && rawMarkdown)) {
    return (
      <ScrollView contentContainerStyle={styles.codeScrollWrap}>
        {content.truncated ? (
          <View style={styles.truncWrap}>
            <OrchBanner text="File truncated for preview." />
          </View>
        ) : null}
        <CodeHighlighter
          hljsStyle={atomOneDarkReasonable}
          language={content.ext || "text"}
          scrollViewProps={{
            horizontal: true,
            contentContainerStyle: { padding: 14 },
          }}
          textStyle={styles.codeText}
        >
          {content.text}
        </CodeHighlighter>
      </ScrollView>
    );
  }

  if (content.kind === "markdown") {
    return <MarkdownArtifactView text={content.text} />;
  }

  if (content.kind === "image") {
    return (
      <Zoomable style={styles.zoomWrap}>
        {content.isSvg && content.svgXml ? (
          <SvgXml xml={content.svgXml} width="90%" height="90%" />
        ) : (
          <Image
            source={{ uri: content.localUri }}
            style={styles.zoomImage}
            contentFit="contain"
          />
        )}
      </Zoomable>
    );
  }

  if (content.kind === "pdf") {
    return (
      <Pdf
        source={{ uri: content.localUri }}
        style={styles.pdf}
        trustAllCerts={false}
      />
    );
  }

  if (content.kind === "video") {
    return <VideoArtifactView uri={content.localUri} />;
  }

  if (content.kind === "audio") {
    return <AudioArtifactView uri={content.localUri} title={title} />;
  }

  return (
    <View style={styles.mediaCenter}>
      <View style={styles.audioCard}>
        <FileIcon name={title} size={32} />
        <Text style={styles.audioTitle} numberOfLines={2}>
          {title}
        </Text>
        <Text style={styles.audioTime}>
          {`${content.mime} · ${formatByteSize(content.sizeBytes)}`}
        </Text>
        <OrchPrimaryButton
          text={saving ? "Opening..." : "Share / Save"}
          icon={Codicons.Download}
          loading={saving}
          onPress={onShare}
        />
      </View>
    </View>
  );
}

export function ArtifactPanelContent({ onDismiss }: { onDismiss: () => void }) {
  const state = useArtifactStore((s) => s.state);
  const saving = useArtifactStore((s) => s.saving);
  const shareCurrentArtifact = useArtifactStore((s) => s.shareCurrentArtifact);
  const [rawMarkdown, setRawMarkdown] = useState(false);

  const currentPath = state.status === "hidden" ? null : state.path;
  useEffect(() => {
    setRawMarkdown(false);
  }, [currentPath]);

  if (state.status === "hidden") return null;

  const readyText =
    state.status === "ready" &&
    (state.content.kind === "text" || state.content.kind === "markdown")
      ? state.content.text
      : null;

  return (
    <View style={styles.panel}>
      <OrchSheetHeader
        title={state.title}
        subtitle={state.path}
        onClose={onDismiss}
        trailing={
          <View style={styles.trailing}>
            {state.status === "ready" && state.content.kind === "markdown" ? (
              <OrchActionChip
                label={rawMarkdown ? "Rendered" : "Raw"}
                selected={rawMarkdown}
                onPress={() => setRawMarkdown((v) => !v)}
              />
            ) : null}
            {readyText !== null ? <OrchCopyButton text={readyText} size={17} /> : null}
            {state.status === "ready" ? (
              saving ? (
                <CodiconLoading size={18} color={OrchColors.textSecondary} />
              ) : (
                <OrchHeaderIconButton
                  glyph={Codicons.Download}
                  onPress={() => void shareCurrentArtifact()}
                  size={18}
                />
              )
            ) : null}
          </View>
        }
      />

      {state.status === "loading" ? (
        <OrchCenteredShimmer />
      ) : state.status === "error" ? (
        <View style={styles.errorWrap}>
          <OrchBanner text={state.message} isError />
        </View>
      ) : (
        <ArtifactBody
          content={state.content}
          title={state.title}
          rawMarkdown={rawMarkdown}
          onShare={() => void shareCurrentArtifact()}
          saving={saving}
        />
      )}
    </View>
  );
}

export function ArtifactSheet() {
  const status = useArtifactStore((s) => s.state.status);
  const close = useArtifactStore((s) => s.close);

  return (
    <OrchBottomSheetModal
      visible={status !== "hidden"}
      onDismiss={close}
      snapPoints={["80%", "95%"]}
    >
      <ArtifactPanelContent onDismiss={close} />
    </OrchBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    backgroundColor: OrchColors.background,
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  errorWrap: {
    padding: 16,
  },
  scrollContent: {
    padding: 16,
    gap: 4,
  },
  codeScrollWrap: {
    paddingBottom: 24,
  },
  truncWrap: {
    padding: 12,
  },
  codeText: {
    fontFamily: OrchFonts.mono,
    fontSize: 12.5,
    lineHeight: 18,
  },
  zoomWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: OrchColors.obsidianDeep,
  },
  zoomImage: {
    width: "100%",
    height: "100%",
  },
  pdf: {
    flex: 1,
    width: "100%",
    backgroundColor: OrchColors.obsidianDeep,
  },
  mediaCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  video: {
    width: "100%",
    aspectRatio: 16 / 9,
    borderRadius: OrchRadii.md,
    backgroundColor: OrchColors.obsidianDeep,
  },
  audioCard: {
    width: "100%",
    maxWidth: 340,
    alignItems: "center",
    gap: 12,
    backgroundColor: OrchColors.surfaceElevated,
    borderRadius: OrchRadii.lg,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    padding: 24,
  },
  audioTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 16,
    fontWeight: "600",
    color: OrchColors.textPrimary,
    textAlign: "center",
  },
  audioTime: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textSecondary,
  },
});
