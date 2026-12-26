import { basenameOfPath } from '@orch/api-client/pure';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  Text as RNText,
  View,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Renderer, useMarkdown, type MarkedStyles } from 'react-native-marked';
import { Image } from '@/components/ui/image';
import { Text } from '@/components/ui/text';
import { FONT_MONO, useAppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { openExternalUri } from '@/utils/formatting';
import { CodeBlockView } from '../CodeBlockView';

const STREAM_THROTTLE_MS = 80;

function useThrottledValue(value: string, delayMs: number): string {
  const [throttled, setThrottled] = useState(value);
  const throttledRef = useRef(value);
  const lastUpdatedRef = useRef(Date.now());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (value === throttledRef.current) return;

    const now = Date.now();
    const elapsed = now - lastUpdatedRef.current;
    if (elapsed >= delayMs) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lastUpdatedRef.current = now;
      throttledRef.current = value;
      setThrottled(value);
      return;
    }

    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      lastUpdatedRef.current = Date.now();
      throttledRef.current = value;
      setThrottled(value);
    }, delayMs - elapsed);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [value, delayMs]);

  return throttled;
}

const CONTINUATION_LINE_RE = /^(?:[-*+]\s|\d+[.)]\s|>|\||\[[^\]]+\]:)/;

function splitMarkdownSegments(source: string): string[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  if (normalized.length < 240 || !normalized.includes('\n\n')) {
    return [normalized];
  }

  const lines = normalized.split('\n');
  const segments: string[] = [];
  let buf: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trimStart();

    if (fenceChar) {
      buf.push(line);
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})\s*$/);
      if (
        closeMatch &&
        closeMatch[1]![0] === fenceChar &&
        closeMatch[1]!.length >= fenceLen
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (openMatch) {
      fenceChar = openMatch[1]![0] as '`' | '~';
      fenceLen = openMatch[1]!.length;
      buf.push(line);
      continue;
    }

    if (line.trim() === '' && buf.length > 0) {
      const prevLine = buf[buf.length - 1]?.trimStart() ?? '';
      const nextLine = lines[i + 1]?.trimStart() ?? '';
      const canSplit =
        nextLine !== '' &&
        !CONTINUATION_LINE_RE.test(prevLine) &&
        !CONTINUATION_LINE_RE.test(nextLine);
      if (canSplit) {
        segments.push(buf.join('\n'));
        buf = [];
        continue;
      }
    }

    buf.push(line);
  }

  if (buf.length > 0) {
    segments.push(buf.join('\n'));
  }

  return segments.length > 0 ? segments : [normalized];
}

class OrchMarkdownRenderer extends Renderer {
  private onLinkPressHandler: (href: string) => void;
  private onImagePressHandler: (uri: string, title?: string) => void;

  constructor(opts: {
    selectable?: boolean;
    onLinkPress: (href: string) => void;
    onImagePress: (uri: string, title?: string) => void;
  }) {
    super({ selectable: opts.selectable ?? true });
    this.onLinkPressHandler = opts.onLinkPress;
    this.onImagePressHandler = opts.onImagePress;
  }

  override paragraph(children: React.ReactNode[], _styles?: ViewStyle): React.ReactNode {
    return (
      <View key={this.getKey()} className="gap-1.5">
        {children}
      </View>
    );
  }

  override blockquote(children: React.ReactNode[], _styles?: ViewStyle): React.ReactNode {
    return (
      <View
        key={this.getKey()}
        className="border-primary bg-surface-low gap-2 rounded-xs border-l-[3px] px-3 py-2"
      >
        {children}
      </View>
    );
  }

  override heading(
    text: string | React.ReactNode[],
    styles?: TextStyle,
    depth?: number,
  ): React.ReactNode {
    return (
      <View
        key={this.getKey()}
        className={depth && depth <= 2 ? 'pt-1.5' : depth === 3 ? 'pt-1' : undefined}
      >
        <RNText selectable role="heading" style={styles}>
          {text}
        </RNText>
      </View>
    );
  }

  override hr(_styles?: ViewStyle): React.ReactNode {
    return <View key={this.getKey()} className="bg-border my-0.5 h-px w-full" />;
  }

  override listItem(children: React.ReactNode[], _styles?: ViewStyle): React.ReactNode {
    return (
      <View key={this.getKey()} className="flex-1 gap-1.5">
        {children}
      </View>
    );
  }

  override list(
    ordered: boolean,
    li: React.ReactNode[],
    _listStyle?: ViewStyle,
    _textStyle?: TextStyle,
    startIndex = 1,
  ): React.ReactNode {
    return (
      <View key={this.getKey()} className="gap-1.5">
        {li.map((itemNode, idx) => (
          <View key={idx} className="flex-row items-start gap-1.5 pl-1">
            <Text
              className={cn(
                'text-muted-foreground shrink-0 text-[15.5px] leading-5.5 font-medium',
                ordered ? 'min-w-5 tabular-nums' : 'w-3.5 text-center',
              )}
            >
              {ordered ? `${startIndex + idx}.` : '•'}
            </Text>
            {itemNode}
          </View>
        ))}
      </View>
    );
  }

  override text(
    children: string | React.ReactNode[],
    styles?: TextStyle,
  ): React.ReactNode {
    if (styles && Object.keys(styles).length > 0) {
      return (
        <RNText selectable key={this.getKey()} style={styles}>
          {children}
        </RNText>
      );
    }
    return (
      <Text
        selectable
        key={this.getKey()}
        className="text-foreground text-[15.5px] leading-5.5"
      >
        {children}
      </Text>
    );
  }

  override code(
    text: string,
    language?: string,
    _containerStyle?: ViewStyle,
    _textStyle?: TextStyle,
  ): React.ReactNode {
    return <CodeBlockView key={this.getKey()} code={text} language={language} />;
  }

  override link(
    children: string | React.ReactNode[],
    href: string,
    textStyle?: TextStyle,
    title?: string,
  ): React.ReactNode {
    return (
      <RNText
        key={this.getKey()}
        selectable
        accessibilityRole="link"
        accessibilityLabel={title || href}
        onPress={() => this.onLinkPressHandler(href)}
        style={textStyle}
      >
        {children}
      </RNText>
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
        <RNText
          key={this.getKey()}
          onPress={() => this.onLinkPressHandler(cleanUri)}
          className="text-primary underline"
        >
          {alt || title || cleanUri}
        </RNText>
      );
    }
    return (
      <Pressable
        key={this.getKey()}
        onPress={() => this.onImagePressHandler(cleanUri, alt || title)}
        className="border-border bg-surface-low h-55 w-full overflow-hidden rounded-md border"
      >
        <Image
          source={{ uri: cleanUri }}
          contentFit="contain"
          accessibilityLabel={alt || title || 'Image'}
          className="size-full"
        />
      </Pressable>
    );
  }
}

type MdTheme = NonNullable<Parameters<typeof useMarkdown>[1]>['theme'];

const MarkdownSegment = React.memo(function MarkdownSegment({
  markdown,
  dark,
  mdTheme,
  mdStyles,
  renderer,
}: {
  markdown: string;
  dark: boolean;
  mdTheme: MdTheme;
  mdStyles: MarkedStyles;
  renderer: OrchMarkdownRenderer;
}) {
  const elements = useMarkdown(markdown, {
    colorScheme: dark ? 'dark' : 'light',
    theme: mdTheme,
    styles: mdStyles,
    renderer,
    selectable: true,
  });

  if (!markdown.trim()) return null;
  return <>{elements}</>;
});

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
  const { colors, isDark } = useAppTheme();
  const throttledMarkdown = useThrottledValue(markdown || '', STREAM_THROTTLE_MS);

  const mdTheme = useMemo<MdTheme>(
    () => ({
      colors: {
        code: colors.surfaceLow,
        link: colors.primary,
        text: colors.foreground,
        border: colors.border,
      },
    }),
    [colors],
  );

  const mdStyles = useMemo<MarkedStyles>(() => {
    const bodyText: TextStyle = {
      fontSize: 15.5,
      lineHeight: 22,
      color: colors.foreground,
    };

    return {
      text: bodyText,
      em: {
        ...bodyText,
        fontStyle: 'italic',
      },
      strong: {
        ...bodyText,
        fontWeight: '700',
      },
      strikethrough: {
        ...bodyText,
        textDecorationLine: 'line-through',
      },
      paragraph: {
        paddingVertical: 0,
        marginTop: 0,
        marginBottom: 0,
      },
      h1: {
        fontWeight: '700',
        fontSize: 21,
        lineHeight: 28,
        color: colors.foreground,
        marginTop: 0,
        marginBottom: 0,
        paddingBottom: 0,
        borderBottomWidth: 0,
      },
      h2: {
        fontWeight: '600',
        fontSize: 18.5,
        lineHeight: 25,
        color: colors.foreground,
        marginTop: 0,
        marginBottom: 0,
        paddingBottom: 0,
        borderBottomWidth: 0,
      },
      h3: {
        fontWeight: '600',
        fontSize: 16.5,
        lineHeight: 22,
        color: colors.foreground,
        marginTop: 0,
        marginBottom: 0,
      },
      h4: {
        fontWeight: '600',
        fontSize: 15.5,
        lineHeight: 22,
        color: colors.foreground,
        marginTop: 0,
        marginBottom: 0,
      },
      h5: {
        fontWeight: '600',
        fontSize: 15.5,
        lineHeight: 22,
        color: colors.foreground,
        marginTop: 0,
        marginBottom: 0,
      },
      h6: {
        fontWeight: '600',
        fontSize: 14.5,
        lineHeight: 20,
        color: colors.mutedForeground,
        marginTop: 0,
        marginBottom: 0,
      },
      codespan: {
        fontFamily: FONT_MONO,
        fontStyle: 'normal',
        fontSize: 13,
        lineHeight: 19,
        color: colors.inlineCode,
        backgroundColor: colors.surfaceHigh,
      },
      link: {
        ...bodyText,
        fontStyle: 'normal',
        color: colors.primary,
        textDecorationLine: 'underline',
      },
      li: bodyText,
      table: {
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: 10,
        marginVertical: 0,
      },
      tableRow: {
        borderBottomColor: colors.border,
      },
      tableCell: {
        borderColor: colors.border,
        paddingHorizontal: 10,
        paddingVertical: 6,
      },
    };
  }, [colors]);

  const renderer = useMemo(
    () =>
      new OrchMarkdownRenderer({
        selectable: true,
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
    [workspaceUri, onOpenWorkspaceFile, onOpenImage],
  );

  const segments = useMemo(
    () => (throttledMarkdown.trim() ? splitMarkdownSegments(throttledMarkdown) : []),
    [throttledMarkdown],
  );

  if (segments.length === 0) return null;

  return (
    <View className="gap-2.5">
      {segments.map((seg, idx) => (
        <MarkdownSegment
          key={idx}
          markdown={seg}
          dark={isDark}
          mdTheme={mdTheme}
          mdStyles={mdStyles}
          renderer={renderer}
        />
      ))}
    </View>
  );
});
