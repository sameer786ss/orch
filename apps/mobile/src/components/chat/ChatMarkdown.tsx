import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Text } from 'react-native-paper';
import { marked, type Token, type Tokens } from 'marked';
import { OrchCopyButton } from '../CopyButton';
import { OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';
import { highlightCodeBlock } from '../../utils/codeHighlighter';
import { openExternalUri } from '../../utils/formatting';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
};

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

export function CodeBlockView({
  code,
  language,
  lineNumbers = false,
}: {
  code: string;
  language?: string;
  lineNumbers?: boolean;
}) {
  const { colors, extra } = useOrchTheme();
  const lines = useMemo(
    () => highlightCodeBlock(code, language, extra.syntax),
    [code, language, extra.syntax],
  );

  return (
    <View
      style={[
        styles.codeBlock,
        {
          backgroundColor: colors.surfaceContainerLow,
          borderColor: colors.outlineVariant,
        },
      ]}
    >
      <View
        style={[
          styles.codeHeader,
          { borderBottomColor: colors.outlineVariant },
        ]}
      >
        <Text style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}>
          {language?.trim() || 'code'}
        </Text>
        <OrchCopyButton text={code} size={15} accessibilityLabel="Copy code" />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.codeScrollContent}
      >
        {lineNumbers ? (
          <View style={styles.codeWithNumbers}>
            <View style={styles.lineNumbersCol}>
              {lines.map((_, idx) => (
                <Text
                  key={idx}
                  style={[
                    CodeTextStyle,
                    styles.lineNum,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  {String(idx + 1).padStart(3, ' ')}
                </Text>
              ))}
            </View>
            <Text selectable style={[CodeTextStyle, { color: colors.onSurface }]}>
              {lines.map((spans, idx) => (
                <React.Fragment key={idx}>
                  {idx > 0 ? '\n' : null}
                  {spans.length === 0
                    ? ' '
                    : spans.map((sp, sIdx) => (
                        <Text
                          key={sIdx}
                          style={sp.color ? { color: sp.color } : undefined}
                        >
                          {sp.text}
                        </Text>
                      ))}
                </React.Fragment>
              ))}
            </Text>
          </View>
        ) : (
          <Text selectable style={[CodeTextStyle, { color: colors.onSurface }]}>
            {lines.map((spans, idx) => (
              <React.Fragment key={idx}>
                {idx > 0 ? '\n' : null}
                {spans.length === 0
                  ? ' '
                  : spans.map((sp, sIdx) => (
                      <Text
                        key={sIdx}
                        style={sp.color ? { color: sp.color } : undefined}
                      >
                        {sp.text}
                      </Text>
                    ))}
              </React.Fragment>
            ))}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

function renderInlineTokens(
  tokens: Token[] | undefined,
  colors: ReturnType<typeof useOrchTheme>['colors'],
  extra: ReturnType<typeof useOrchTheme>['extra'],
  keyPrefix: string,
): React.ReactNode {
  if (!tokens || tokens.length === 0) return null;
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}:${idx}`;
    switch (token.type) {
      case 'text': {
        const t = token as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) {
          return (
            <React.Fragment key={key}>
              {renderInlineTokens(t.tokens, colors, extra, key)}
            </React.Fragment>
          );
        }
        return decodeHtmlEntities(t.text);
      }
      case 'escape':
        return decodeHtmlEntities((token as Tokens.Escape).text);
      case 'br':
        return '\n';
      case 'strong':
        return (
          <Text key={key} style={OrchTextStyles.BoldInline}>
            {renderInlineTokens((token as Tokens.Strong).tokens, colors, extra, key)}
          </Text>
        );
      case 'em':
        return (
          <Text key={key} style={{ fontStyle: 'italic' }}>
            {renderInlineTokens((token as Tokens.Em).tokens, colors, extra, key)}
          </Text>
        );
      case 'del':
        return (
          <Text key={key} style={{ textDecorationLine: 'line-through' }}>
            {renderInlineTokens((token as Tokens.Del).tokens, colors, extra, key)}
          </Text>
        );
      case 'codespan':
        return (
          <Text
            key={key}
            style={[
              CodeTextStyle,
              {
                fontSize: 12.5,
                lineHeight: 19,
                color: extra.inlineCode,
                backgroundColor: colors.surfaceContainerHigh,
              },
            ]}
          >
            {` ${decodeHtmlEntities((token as Tokens.Codespan).text)} `}
          </Text>
        );
      case 'link': {
        const linkTok = token as Tokens.Link;
        return (
          <Text
            key={key}
            onPress={() => void openExternalUri(linkTok.href)}
            style={{
              color: colors.primary,
              textDecorationLine: 'underline',
            }}
          >
            {linkTok.tokens
              ? renderInlineTokens(linkTok.tokens, colors, extra, key)
              : decodeHtmlEntities(linkTok.text)}
          </Text>
        );
      }
      case 'image': {
        const imgTok = token as Tokens.Image;
        return (
          <Text
            key={key}
            onPress={() => void openExternalUri(imgTok.href)}
            style={{
              color: colors.primary,
              textDecorationLine: 'underline',
            }}
          >
            {imgTok.text?.trim() || imgTok.href}
          </Text>
        );
      }
      case 'html': {
        const raw = (token as Tokens.HTML).raw ?? '';
        if (/^<br\s*\/?>$/i.test(raw.trim())) return '\n';
        if (/^<!--[\s\S]*-->$/.test(raw.trim())) return null;
        return '';
      }
      default:
        return decodeHtmlEntities((token as { raw?: string }).raw ?? '');
    }
  });
}

function renderBlockToken(
  token: Token,
  colors: ReturnType<typeof useOrchTheme>['colors'],
  extra: ReturnType<typeof useOrchTheme>['extra'],
  key: string,
): React.ReactNode {
  switch (token.type) {
    case 'space':
      return null;
    case 'html': {
      const raw = (token as Tokens.HTML).raw?.trim() ?? '';
      if (!raw || raw.startsWith('<!--')) return null;
      if (/^<hr\s*\/?>$/i.test(raw)) {
        return (
          <View
            key={key}
            style={[styles.hr, { backgroundColor: colors.outlineVariant }]}
          />
        );
      }
      return null;
    }
    case 'heading': {
      const h = token as Tokens.Heading;
      const typStyle =
        h.depth === 1
          ? OrchTextStyles.headlineSmall
          : h.depth === 2
            ? OrchTextStyles.titleLarge
            : OrchTextStyles.titleSmall;
      return (
        <Text
          key={key}
          selectable
          style={[typStyle, styles.heading, { color: colors.onSurface }]}
        >
          {renderInlineTokens(h.tokens, colors, extra, key)}
        </Text>
      );
    }
    case 'paragraph': {
      const p = token as Tokens.Paragraph;
      const onlyImg =
        p.tokens?.length === 1 && p.tokens[0]?.type === 'image'
          ? (p.tokens[0] as Tokens.Image)
          : null;
      if (onlyImg && /^https?:\/\//i.test(onlyImg.href)) {
        return (
          <Pressable
            key={key}
            onPress={() => void openExternalUri(onlyImg.href)}
            style={[
              styles.inlineImageWrap,
              {
                backgroundColor: colors.surfaceContainerLow,
                borderColor: colors.outlineVariant,
              },
            ]}
          >
            <Image
              source={{ uri: onlyImg.href }}
              contentFit="contain"
              style={styles.inlineImage}
            />
          </Pressable>
        );
      }
      return (
        <Text
          key={key}
          selectable
          style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}
        >
          {renderInlineTokens(p.tokens, colors, extra, key)}
        </Text>
      );
    }
    case 'text': {
      const t = token as Tokens.Text;
      return (
        <Text
          key={key}
          selectable
          style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}
        >
          {t.tokens
            ? renderInlineTokens(t.tokens, colors, extra, key)
            : decodeHtmlEntities(t.text)}
        </Text>
      );
    }
    case 'code': {
      const c = token as Tokens.Code;
      return <CodeBlockView key={key} code={c.text} language={c.lang} />;
    }
    case 'blockquote': {
      const bq = token as Tokens.Blockquote;
      return (
        <View
          key={key}
          style={[
            styles.blockquote,
            {
              borderLeftColor: colors.primary,
              backgroundColor: colors.surfaceContainerLow,
            },
          ]}
        >
          {bq.tokens.map((inner, idx) =>
            renderBlockToken(inner, colors, extra, `${key}:bq:${idx}`),
          )}
        </View>
      );
    }
    case 'list': {
      const list = token as Tokens.List;
      return (
        <View key={key} style={styles.list}>
          {list.items.map((item, idx) => {
            const prefix = item.task
              ? item.checked
                ? '☑'
                : '☐'
              : list.ordered
                ? `${Number(list.start || 1) + idx}.`
                : '•';
            return (
              <View key={`${key}:li:${idx}`} style={styles.listItem}>
                <Text
                  style={[
                    OrchTextStyles.bodyLarge,
                    styles.bullet,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  {prefix}
                </Text>
                <View style={styles.listBody}>
                  {item.tokens.map((inner, iIdx) =>
                    renderBlockToken(
                      inner,
                      colors,
                      extra,
                      `${key}:li:${idx}:${iIdx}`,
                    ),
                  )}
                </View>
              </View>
            );
          })}
        </View>
      );
    }
    case 'table': {
      const table = token as Tokens.Table;
      return (
        <ScrollView
          key={key}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={[
            styles.tableWrap,
            { borderColor: colors.outlineVariant },
          ]}
        >
          <View>
            <View
              style={[
                styles.tableRow,
                {
                  backgroundColor: colors.surfaceContainerHigh,
                  borderBottomColor: colors.outlineVariant,
                },
              ]}
            >
              {table.header.map((cell, cIdx) => (
                <Text
                  key={`${key}:th:${cIdx}`}
                  style={[
                    OrchTextStyles.labelLarge,
                    styles.tableCell,
                    { color: colors.onSurface },
                  ]}
                >
                  {renderInlineTokens(cell.tokens, colors, extra, `${key}:th:${cIdx}`)}
                </Text>
              ))}
            </View>
            {table.rows.map((row, rIdx) => (
              <View
                key={`${key}:tr:${rIdx}`}
                style={[
                  styles.tableRow,
                  {
                    backgroundColor:
                      rIdx % 2 === 1
                        ? colors.surfaceContainerLow
                        : colors.surfaceContainerLowest,
                    borderBottomColor: colors.outlineVariant,
                  },
                ]}
              >
                {row.map((cell, cIdx) => (
                  <Text
                    key={`${key}:td:${rIdx}:${cIdx}`}
                    style={[
                      OrchTextStyles.bodyMedium,
                      styles.tableCell,
                      { color: colors.onSurface },
                    ]}
                  >
                    {renderInlineTokens(
                      cell.tokens,
                      colors,
                      extra,
                      `${key}:td:${rIdx}:${cIdx}`,
                    )}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    }
    case 'hr':
      return (
        <View
          key={key}
          style={[styles.hr, { backgroundColor: colors.outlineVariant }]}
        />
      );
    default: {
      const raw = (token as { raw?: string }).raw;
      if (!raw?.trim()) return null;
      return (
        <Text
          key={key}
          selectable
          style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}
        >
          {decodeHtmlEntities(raw.trim())}
        </Text>
      );
    }
  }
}

export const ChatMarkdown = React.memo(function ChatMarkdown({
  markdown,
}: {
  markdown: string;
}) {
  const { colors, extra } = useOrchTheme();
  const tokens = useMemo(() => {
    try {
      return marked.lexer(markdown);
    } catch {
      return [] as Token[];
    }
  }, [markdown]);

  if (!markdown.trim()) return null;

  return (
    <View style={styles.root}>
      {tokens.map((tok, idx) => renderBlockToken(tok, colors, extra, `md:${idx}`))}
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  heading: {
    marginTop: 4,
  },
  codeBlock: {
    borderRadius: OrchShapes.medium,
    borderWidth: 1,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeScrollContent: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  codeWithNumbers: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  lineNumbersCol: {
    marginRight: 12,
  },
  lineNum: {
    opacity: 0.65,
  },
  inlineImageWrap: {
    borderRadius: OrchShapes.medium,
    borderWidth: 1,
    overflow: 'hidden',
    height: 220,
    width: '100%',
  },
  inlineImage: {
    width: '100%',
    height: '100%',
  },
  blockquote: {
    borderLeftWidth: 3,
    paddingLeft: 12,
    paddingRight: 10,
    paddingVertical: 8,
    borderRadius: 6,
    gap: 6,
  },
  list: {
    gap: 6,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  bullet: {
    minWidth: 18,
  },
  listBody: {
    flex: 1,
    gap: 4,
  },
  tableWrap: {
    borderRadius: OrchShapes.small,
    borderWidth: 1,
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableCell: {
    minWidth: 110,
    maxWidth: 260,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 4,
  },
});
