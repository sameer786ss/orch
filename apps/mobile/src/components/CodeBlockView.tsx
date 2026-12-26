import { fileExt } from '@orch/api-client/pure';
import { Prism, useTokenize, type Token } from 'prism-react-renderer';
import React, { useMemo } from 'react';
import { ScrollView, Text as RNText, View } from 'react-native';
import { Text } from '@/components/ui/text';
import { FONT_MONO, useAppTheme, type SyntaxPalette } from '@/lib/theme';
import { CopyButton } from './CopyButton';
import { NoticeBanner } from './NoticeBanner';

const MAX_HIGHLIGHT_CHARS = 60_000;
const MAX_HIGHLIGHT_LINES = 1500;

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
    <RNText
      selectable
      style={{
        fontFamily: FONT_MONO,
        fontSize: 12.5,
        lineHeight: 20,
        color: textColor,
      }}
    >
      {lines.map((lineTokens, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 ? '\n' : null}
          {lineTokens.length === 0 || (lineTokens.length === 1 && lineTokens[0]?.empty)
            ? ' '
            : lineTokens.map((tok, tIdx) => {
                const color = colorForTokenTypes(tok.types, syntax);
                return (
                  <RNText key={tIdx} style={color ? { color } : undefined}>
                    {tok.content}
                  </RNText>
                );
              })}
        </React.Fragment>
      ))}
    </RNText>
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
  const { colors } = useAppTheme();
  const { lines } = usePrismLines(code, language);

  return (
    <View className="border-border bg-surface-low overflow-hidden rounded-md border">
      <View className="border-border flex-row items-center justify-between border-b px-3 py-1.5">
        <Text className="text-muted-foreground text-xs font-medium">
          {language?.trim() || 'code'}
        </Text>
        <CopyButton text={code} size={14} accessibilityLabel="Copy code" />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="px-3 py-2.5"
      >
        {lineNumbers ? (
          <View className="flex-row items-start">
            <View className="mr-3">
              {lines.map((_, idx) => (
                <Text
                  key={idx}
                  className="text-muted-foreground/65 font-mono text-[12.5px] leading-5"
                >
                  {String(idx + 1).padStart(3, ' ')}
                </Text>
              ))}
            </View>
            <HighlightedLinesText
              lines={lines}
              syntax={colors.syntax}
              textColor={colors.foreground}
            />
          </View>
        ) : (
          <HighlightedLinesText
            lines={lines}
            syntax={colors.syntax}
            textColor={colors.foreground}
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
  const { colors } = useAppTheme();
  const { lines } = usePrismLines(text, undefined, fileName);

  const gutterNumbers = useMemo(
    () => lines.map((_, idx) => String(idx + 1).padStart(4, ' ')).join('\n'),
    [lines],
  );

  return (
    <View className="flex-1">
      {truncated ? (
        <View className="px-4 pt-3">
          <NoticeBanner
            tone="warning"
            message="Showing preview (large file truncated)."
          />
        </View>
      ) : null}
      <ScrollView className="flex-1" contentContainerClassName="py-3">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          contentContainerClassName="flex-row items-start pr-5"
        >
          <Text className="text-muted-foreground/55 w-11.5 pr-3 text-right font-mono text-[12.5px] leading-5">
            {gutterNumbers}
          </Text>
          <HighlightedLinesText
            lines={lines}
            syntax={colors.syntax}
            textColor={colors.foreground}
          />
        </ScrollView>
      </ScrollView>
    </View>
  );
});
