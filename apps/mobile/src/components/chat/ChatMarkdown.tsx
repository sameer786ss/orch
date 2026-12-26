import React, { useMemo } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { Renderer, useMarkdown, type MarkedStyles } from 'react-native-marked';
import { basenameOfPath } from '@orch/api-client/pure';
import { OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';
import { openExternalUri } from '../../utils/formatting';
import { CodeBlockView } from '../CodeBlockView';

class OrchMarkdownRenderer extends Renderer {
  private onLinkPressHandler: (href: string) => void;
  private onImagePressHandler: (uri: string, title?: string) => void;
  private surfaceLowColor: string;
  private borderColor: string;

  constructor(opts: {
    selectable?: boolean;
    surfaceLowColor: string;
    borderColor: string;
    onLinkPress: (href: string) => void;
    onImagePress: (uri: string, title?: string) => void;
  }) {
    super({ selectable: opts.selectable ?? true });
    this.surfaceLowColor = opts.surfaceLowColor;
    this.borderColor = opts.borderColor;
    this.onLinkPressHandler = opts.onLinkPress;
    this.onImagePressHandler = opts.onImagePress;
  }

  override code(
    text: string,
    language?: string,
    _containerStyle?: ViewStyle,
    _textStyle?: TextStyle,
  ): React.ReactNode {
    return (
      <View key={this.getKey()} style={styles.blockGap}>
        <CodeBlockView code={text} language={language} />
      </View>
    );
  }

  override link(
    children: string | React.ReactNode[],
    href: string,
    textStyle?: TextStyle,
    title?: string,
  ): React.ReactNode {
    return (
      <Text
        key={this.getKey()}
        selectable
        accessibilityRole="link"
        accessibilityLabel={title || href}
        onPress={() => this.onLinkPressHandler(href)}
        style={textStyle}
      >
        {children}
      </Text>
    );
  }

  override image(
    uri: string,
    alt?: string,
    _style?: ImageStyle,
    title?: string,
  ): React.ReactNode {
    const cleanUri = uri.trim();
    if (!/^https?:\/\//i.test(cleanUri)) {
      return (
        <Text
          key={this.getKey()}
          onPress={() => this.onLinkPressHandler(cleanUri)}
          style={styles.fallbackImgLink}
        >
          {alt || title || cleanUri}
        </Text>
      );
    }
    return (
      <Pressable
        key={this.getKey()}
        onPress={() => this.onImagePressHandler(cleanUri, alt || title)}
        style={[
          styles.inlineImageWrap,
          {
            backgroundColor: this.surfaceLowColor,
            borderColor: this.borderColor,
          },
        ]}
      >
        <Image
          source={{ uri: cleanUri }}
          contentFit="contain"
          accessibilityLabel={alt || title || 'Image'}
          style={styles.inlineImage}
        />
      </Pressable>
    );
  }
}

export const ChatMarkdown = React.memo(function ChatMarkdown({
  markdown,
  workspaceUri,
  onOpenWorkspaceFile,
  onOpenImage,
}: {
  markdown: string;
  workspaceUri?: string | null;
  onOpenWorkspaceFile?: (path: string, title: string) => void;
  onOpenImage?: (uri: string, title?: string) => void;
}) {
  const { colors, extra, dark } = useOrchTheme();

  const mdTheme = useMemo<NonNullable<Parameters<typeof useMarkdown>[1]>['theme']>(
    () => ({
      colors: {
        code: colors.surfaceContainerLow,
        link: colors.primary,
        text: colors.onSurface,
        border: colors.outlineVariant,
      },
    }),
    [colors],
  );

  const mdStyles = useMemo<MarkedStyles>(
    () => ({
      text: {
        ...OrchTextStyles.bodyLarge,
        color: colors.onSurface,
      },
      paragraph: {
        paddingVertical: 0,
        marginTop: 0,
        marginBottom: 8,
      },
      strong: {
        ...OrchTextStyles.BoldInline,
        color: colors.onSurface,
      },
      h1: {
        ...OrchTextStyles.headlineSmall,
        color: colors.onSurface,
        marginTop: 10,
        marginBottom: 6,
        paddingBottom: 0,
        borderBottomWidth: 0,
      },
      h2: {
        ...OrchTextStyles.titleLarge,
        color: colors.onSurface,
        marginTop: 8,
        marginBottom: 4,
        paddingBottom: 0,
        borderBottomWidth: 0,
      },
      h3: {
        ...OrchTextStyles.titleMedium,
        color: colors.onSurface,
        marginTop: 6,
        marginBottom: 2,
      },
      h4: {
        ...OrchTextStyles.titleSmall,
        color: colors.onSurface,
        marginTop: 4,
        marginBottom: 2,
      },
      codespan: {
        ...CodeTextStyle,
        fontStyle: 'normal',
        fontSize: 13,
        lineHeight: 19,
        color: extra.inlineCode,
        backgroundColor: colors.surfaceContainerHigh,
      },
      link: {
        ...OrchTextStyles.bodyLarge,
        fontStyle: 'normal',
        color: colors.primary,
        textDecorationLine: 'underline',
      },
      blockquote: {
        borderLeftColor: colors.primary,
        borderLeftWidth: 3,
        backgroundColor: colors.surfaceContainerLow,
        paddingLeft: 12,
        paddingRight: 10,
        paddingVertical: 6,
        marginVertical: 6,
        borderRadius: 6,
        opacity: 1,
      },
      list: {
        marginTop: 0,
        marginBottom: 6,
      },
      li: {
        ...OrchTextStyles.bodyLarge,
        color: colors.onSurface,
      },
      hr: {
        backgroundColor: colors.outlineVariant,
        borderBottomWidth: 0,
        height: StyleSheet.hairlineWidth,
        marginVertical: 8,
      },
      table: {
        borderColor: colors.outlineVariant,
        borderWidth: 1,
        borderRadius: OrchShapes.small,
        marginVertical: 6,
      },
      tableRow: {
        borderBottomColor: colors.outlineVariant,
      },
      tableCell: {
        borderColor: colors.outlineVariant,
        paddingHorizontal: 10,
        paddingVertical: 6,
      },
    }),
    [colors, extra],
  );

  const renderer = useMemo(
    () =>
      new OrchMarkdownRenderer({
        selectable: true,
        surfaceLowColor: colors.surfaceContainerLow,
        borderColor: colors.outlineVariant,
        onLinkPress: (href) => {
          const trimmed = href.trim();
          if (!trimmed) return;
          const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
          if (!hasScheme && workspaceUri && onOpenWorkspaceFile) {
            const cleanPath = trimmed.replace(/^\.\//, '').split('#')[0] ?? trimmed;
            onOpenWorkspaceFile(cleanPath, basenameOfPath(cleanPath) || cleanPath);
            return;
          }
          void openExternalUri(trimmed);
        },
        onImagePress: (uri, title) => {
          if (onOpenImage) {
            onOpenImage(uri, title);
          } else {
            void openExternalUri(uri);
          }
        },
      }),
    [
      colors.surfaceContainerLow,
      colors.outlineVariant,
      workspaceUri,
      onOpenWorkspaceFile,
      onOpenImage,
    ],
  );

  const elements = useMarkdown(markdown || '', {
    colorScheme: dark ? 'dark' : 'light',
    theme: mdTheme,
    styles: mdStyles,
    renderer,
    selectable: true,
  });

  if (!markdown.trim()) return null;

  return <View style={styles.root}>{elements}</View>;
});

const styles = StyleSheet.create({
  root: {},
  blockGap: {
    marginVertical: 6,
  },
  inlineImageWrap: {
    borderRadius: OrchShapes.medium,
    borderWidth: 1,
    overflow: 'hidden',
    height: 220,
    width: '100%',
    marginVertical: 6,
  },
  inlineImage: {
    width: '100%',
    height: '100%',
  },
  fallbackImgLink: {
    textDecorationLine: 'underline',
  },
});
