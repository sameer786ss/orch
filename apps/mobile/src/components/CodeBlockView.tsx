import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Prism, useTokenize, type Token } from 'prism-react-renderer';
import { fileExt } from '@orch/api-client/pure';
import type { SyntaxPalette } from '../theme/colors';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../theme/typography';
import { OrchCopyButton } from './CopyButton';
import { OrchNotice } from './Feedback';

const MAX_HIGHLIGHT_CHARS = 180_000;
const MAX_HIGHLIGHT_LINES = 4000;

function resolvePrismLanguage(hint?: string | null, fileName?: string): string {
  let key = (hint ?? '').trim().toLowerCase().replace(/^\./, '');
  if (!key && fileName) {
    const base = fileName.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
    if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'bash';
    if (base === 'makefile' || base === 'gnumakefile' || base.startsWith('.env')) return 'bash';
    key = fileExt(base);
  }
  switch (key) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'jsx';
    case 'py':
    case 'pyi':
    case 'pyw':
      return 'python';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'rs':
      return 'rust';
    case 'yml':
      return 'yaml';
    case 'md':
    case 'mdx':
    case 'mdown':
      return 'markdown';
    case 'sh':
    case 'zsh':
    case 'shell':
    case 'shellscript':
      return 'bash';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
    case 'xhtml':
      return 'markup';
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
      return 'cpp';
    case 'cs':
    case 'java':
    case 'php':
      return 'clike';
    case 'jsonc':
    case 'json5':
    case 'jsonl':
      return 'json';
    default:
      return key || 'plain';
  }
}

function colorForTokenTypes(types: string[], palette: SyntaxPalette): string | undefined {
  for (let i = types.length - 1; i >= 0; i -= 1) {
    const t = types[i];
    if (t === 'comment' || t === 'prolog' || t === 'doctype' || t === 'cdata') {
      return palette.comment;
    }
    if (t === 'string' || t === 'char' || t === 'attr-value' || t === 'template-string') {
      return palette.string;
    }
    if (t === 'keyword' || t === 'atrule' || t === 'selector' || t === 'deleted') {
      return palette.keyword;
    }
    if (t === 'function' || t === 'method') {
      return palette.function;
    }
    if (
      t === 'boolean' ||
      t === 'number' ||
      t === 'constant' ||
      t === 'symbol' ||
      t === 'property' ||
      t === 'regex'
    ) {
      return palette.constant;
    }
    if (t === 'class-name' || t === 'builtin' || t === 'attr-name' || t === 'maybe-class-name') {
      return palette.type;
    }
    if (t === 'tag' || t === 'inserted') {
      return palette.tag;
    }
    if (t === 'punctuation' || t === 'operator') {
      return palette.punctuation;
    }
  }
  return undefined;
}

function usePrismLines(
  code: string,
  language?: string,
  fileName?: string,
): { lines: Token[][]; tooLarge: boolean } {
  const normalized = useMemo(
    () => code.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\t/g, '    '),
    [code],
  );
  const lang = useMemo(() => resolvePrismLanguage(language, fileName), [language, fileName]);
  const grammar = useMemo(() => {
    const langs = Prism.languages as Record<string, (typeof Prism.languages)[string]>;
    return langs[lang] ?? langs.clike;
  }, [lang]);

  const tooLarge = useMemo(() => {
    if (normalized.length > MAX_HIGHLIGHT_CHARS) return true;
    let lines = 1;
    for (let i = 0; i < normalized.length; i += 1) {
      if (normalized.charCodeAt(i) === 10) {
        lines += 1;
        if (lines > MAX_HIGHLIGHT_LINES) return true;
      }
    }
    return false;
  }, [normalized]);

  const tokenized = useTokenize({
    prism: Prism,
    code: tooLarge || lang === 'plain' ? '' : normalized,
    grammar,
    language: lang,
  });

  const lines = useMemo<Token[][]>(() => {
    if (tooLarge || lang === 'plain') {
      return normalized.split('\n').map((line) => [{ types: ['plain'], content: line }]);
    }
    return tokenized;
  }, [tooLarge, lang, normalized, tokenized]);

  return { lines, tooLarge };
}

function HighlightedLinesText({
  lines,
  syntax,
  textColor,
}: {
  lines: Token[][];
  syntax: SyntaxPalette;
  textColor: string;
}) {
  return (
    <Text selectable style={[CodeTextStyle, { color: textColor }]}>
      {lines.map((lineTokens, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 ? '\n' : null}
          {lineTokens.length === 0 || (lineTokens.length === 1 && lineTokens[0]?.empty)
            ? ' '
            : lineTokens.map((tok, tIdx) => {
                const color = colorForTokenTypes(tok.types, syntax);
                return (
                  <Text key={tIdx} style={color ? { color } : undefined}>
                    {tok.content}
                  </Text>
                );
              })}
        </React.Fragment>
      ))}
    </Text>
  );
}

export const CodeBlockView = React.memo(function CodeBlockView({
  code,
  language,
  lineNumbers = false,
}: {
  code: string;
  language?: string;
  lineNumbers?: boolean;
}) {
  const { colors, extra } = useOrchTheme();
  const { lines } = usePrismLines(code, language);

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
            <HighlightedLinesText
              lines={lines}
              syntax={extra.syntax}
              textColor={colors.onSurface}
            />
          </View>
        ) : (
          <HighlightedLinesText
            lines={lines}
            syntax={extra.syntax}
            textColor={colors.onSurface}
          />
        )}
      </ScrollView>
    </View>
  );
});

export const FullCodeViewer = React.memo(function FullCodeViewer({
  text,
  fileName,
  truncated,
}: {
  text: string;
  fileName: string;
  truncated?: boolean;
}) {
  const { colors, extra } = useOrchTheme();
  const { lines } = usePrismLines(text, undefined, fileName);

  const gutterNumbers = useMemo(
    () => lines.map((_, idx) => String(idx + 1).padStart(4, ' ')).join('\n'),
    [lines],
  );

  return (
    <View style={styles.flex}>
      {truncated ? (
        <View style={styles.noticePad}>
          <OrchNotice
            tone="warning"
            message="Showing preview (large file truncated)."
          />
        </View>
      ) : null}
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.fullVerticalContent}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          contentContainerStyle={styles.fullHorizontalContent}
        >
          <Text
            style={[
              CodeTextStyle,
              styles.fullGutter,
              { color: colors.onSurfaceVariant },
            ]}
          >
            {gutterNumbers}
          </Text>
          <HighlightedLinesText
            lines={lines}
            syntax={extra.syntax}
            textColor={colors.onSurface}
          />
        </ScrollView>
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  noticePad: {
    paddingHorizontal: 16,
    paddingTop: 12,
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
  fullVerticalContent: {
    paddingVertical: 12,
  },
  fullHorizontalContent: {
    paddingRight: 20,
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  fullGutter: {
    width: 46,
    paddingRight: 12,
    textAlign: 'right',
    opacity: 0.55,
  },
});
