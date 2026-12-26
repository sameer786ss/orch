import { fileExt } from '@orch/api-client/pure';
import type { SyntaxPalette } from '../theme/colors';

export interface HighlightSpan {
  text: string;
  color?: string;
}

type SyntaxLanguage =
  | 'C_LIKE'
  | 'RUST'
  | 'HCL'
  | 'PYTHON'
  | 'SHELL'
  | 'JSON'
  | 'JSONC'
  | 'YAML'
  | 'TOML'
  | 'INI'
  | 'MARKUP'
  | 'CSS'
  | 'SCSS'
  | 'SQL'
  | 'DIFF'
  | 'MARKDOWN'
  | 'PLAIN';

const COMMON_KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'data', 'debugger', 'default', 'defer', 'def', 'del', 'delete', 'do', 'dyn', 'elif', 'else',
  'enum', 'except', 'export', 'extends', 'extern', 'fallthrough', 'final', 'finally', 'fn',
  'for', 'from', 'fun', 'func', 'function', 'global', 'go', 'goto', 'if', 'impl', 'implements',
  'import', 'in', 'init', 'inline', 'instanceof', 'interface', 'internal', 'is', 'lambda',
  'let', 'loop', 'match', 'mod', 'module', 'mut', 'namespace', 'native', 'new', 'noinline',
  'nonlocal', 'not', 'object', 'open', 'operator', 'or', 'out', 'override', 'package', 'pass',
  'private', 'protected', 'pub', 'public', 'raise', 'range', 'readonly', 'ref', 'reified',
  'return', 'sealed', 'select', 'static', 'struct', 'super', 'suspend', 'switch', 'synchronized',
  'tailrec', 'template', 'this', 'throw', 'throws', 'trait', 'try', 'type', 'typealias',
  'typedef', 'typeof', 'unsafe', 'use', 'using', 'val', 'var', 'vararg', 'virtual', 'void',
  'volatile', 'when', 'where', 'while', 'with', 'yield', 'and',
]);

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac',
  'in', 'function', 'select', 'time', 'export', 'local', 'readonly', 'unset', 'shift',
  'return', 'exit', 'break', 'continue', 'set', 'trap', 'source', 'eval', 'exec',
]);

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create',
  'table', 'index', 'view', 'alter', 'drop', 'join', 'inner', 'left', 'right', 'outer', 'full',
  'cross', 'on', 'group', 'by', 'order', 'having', 'limit', 'offset', 'as', 'and', 'or', 'not',
  'in', 'is', 'null', 'distinct', 'union', 'all', 'exists', 'between', 'like', 'ilike', 'case',
  'when', 'then', 'else', 'end', 'primary', 'key', 'foreign', 'references', 'unique', 'default',
  'constraint', 'returning', 'with', 'recursive', 'asc', 'desc', 'begin', 'commit', 'rollback',
  'transaction', 'cascade', 'conflict', 'do', 'nothing',
]);

const CONSTANTS = new Set([
  'true', 'false', 'null', 'nil', 'none', 'None', 'True', 'False', 'undefined', 'NaN', 'Infinity',
]);

const BUILTIN_TYPES = new Set([
  'any', 'bool', 'boolean', 'byte', 'char', 'double', 'f32', 'f64', 'float', 'i8', 'i16', 'i32',
  'i64', 'i128', 'int', 'isize', 'long', 'never', 'number', 'short', 'str', 'string',
  'symbol', 'u8', 'u16', 'u32', 'u64', 'u128', 'uint', 'unknown', 'usize', 'Int', 'Long',
  'Double', 'Float', 'Boolean', 'String', 'Unit', 'Nothing', 'Any', 'Byte', 'Short', 'Char',
  'List', 'Map', 'Set', 'Sequence', 'Array', 'Result', 'Promise', 'Record', 'Partial',
  'Required', 'Readonly', 'Pick', 'Omit', 'ReactNode', 'JSX',
]);

const MAX_HIGHLIGHT_LINES = 5000;
const MAX_HIGHLIGHT_CHARS = 250_000;

function resolveLanguage(hint?: string | null): SyntaxLanguage {
  const key = (hint ?? '').trim().toLowerCase().replace(/^\./, '');
  switch (key) {
    case '':
    case 'txt':
    case 'text':
    case 'plain':
    case 'log':
      return 'PLAIN';
    case 'rs':
    case 'rust':
      return 'RUST';
    case 'hcl':
    case 'tf':
    case 'tfvars':
    case 'terraform':
      return 'HCL';
    case 'kt':
    case 'kts':
    case 'kotlin':
    case 'java':
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
    case 'ts':
    case 'mts':
    case 'cts':
    case 'tsx':
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hh':
    case 'hpp':
    case 'hxx':
    case 'cs':
    case 'csx':
    case 'csharp':
    case 'go':
    case 'swift':
    case 'dart':
    case 'scala':
    case 'sc':
    case 'groovy':
    case 'gradle':
    case 'php':
    case 'phtml':
    case 'zig':
    case 'proto':
    case 'graphql':
    case 'gql':
    case 'sol':
    case 'prisma':
      return 'C_LIKE';
    case 'py':
    case 'pyi':
    case 'pyw':
    case 'python':
    case 'rb':
    case 'ruby':
    case 'r':
    case 'pl':
    case 'perl':
    case 'ex':
    case 'exs':
    case 'elixir':
      return 'PYTHON';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'shell':
    case 'shellscript':
    case 'fish':
    case 'ash':
    case 'dash':
    case 'ksh':
    case 'csh':
    case 'ps1':
    case 'psm1':
    case 'psd1':
    case 'powershell':
    case 'dockerfile':
    case 'docker':
    case 'makefile':
    case 'make':
    case 'mk':
    case 'env':
      return 'SHELL';
    case 'json':
    case 'jsonl':
    case 'ndjson':
    case 'arb':
      return 'JSON';
    case 'jsonc':
    case 'json5':
      return 'JSONC';
    case 'yaml':
    case 'yml':
      return 'YAML';
    case 'toml':
      return 'TOML';
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'cnf':
    case 'properties':
      return 'INI';
    case 'xml':
    case 'xsl':
    case 'xslt':
    case 'xsd':
    case 'html':
    case 'htm':
    case 'svg':
    case 'xhtml':
    case 'plist':
    case 'xaml':
    case 'csproj':
    case 'fsproj':
    case 'vbproj':
    case 'svelte':
    case 'vue':
    case 'astro':
      return 'MARKUP';
    case 'css':
    case 'pcss':
      return 'CSS';
    case 'scss':
    case 'sass':
    case 'less':
      return 'SCSS';
    case 'sql':
    case 'psql':
    case 'ddl':
    case 'dml':
      return 'SQL';
    case 'diff':
    case 'patch':
      return 'DIFF';
    case 'md':
    case 'markdown':
    case 'mdown':
    case 'mkdn':
    case 'mdx':
      return 'MARKDOWN';
    default:
      return 'PLAIN';
  }
}

function resolveLanguageFromFileName(fileName: string): SyntaxLanguage {
  const base = fileName.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'SHELL';
  if (base === 'makefile' || base === 'gnumakefile' || base === 'makefile.am' || base === 'makefile.in' || base === 'cmakelists.txt') {
    return 'SHELL';
  }
  if (base === 'gradlew' || base.startsWith('.env')) return 'SHELL';
  if (base.startsWith('.') && base.indexOf('.', 1) < 0) return 'PLAIN';
  const ext = fileExt(base);
  return ext ? resolveLanguage(ext) : 'PLAIN';
}

function isIdentStart(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$';
}

function isIdentPart(c: string): boolean {
  return isIdentStart(c) || (c >= '0' && c <= '9');
}

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9';
}

function isWhitespace(c: string): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r';
}

function scanQuoted(line: string, start: number, quote: string, allowEscapes: boolean): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i]!;
    if (allowEscapes && ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return line.length;
}

function scanNumber(line: string, start: number): number {
  let i = start;
  if (line[i] === '-') i++;
  while (
    i < line.length &&
    (isDigit(line[i]!) ||
      line[i] === '.' ||
      line[i] === '_' ||
      line[i] === 'x' ||
      line[i] === 'X' ||
      (line[i]! >= 'a' && line[i]! <= 'f') ||
      (line[i]! >= 'A' && line[i]! <= 'F'))
  ) {
    i++;
  }
  return i;
}

function scanIdentifier(line: string, start: number): number {
  let i = start + 1;
  while (i < line.length && isIdentPart(line[i]!)) i++;
  return i;
}

function pushSpan(spans: HighlightSpan[], text: string, color?: string) {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.color === color) {
    last.text += text;
  } else {
    spans.push({ text, color });
  }
}

interface BlockState {
  inBlockComment: boolean;
  inXmlComment: boolean;
}

function highlightCodeLine(
  line: string,
  state: BlockState,
  palette: SyntaxPalette,
  opts: { hashComments: boolean; slashComments: boolean; isRust: boolean; isShell?: boolean; isSql?: boolean },
): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  const n = line.length;
  let i = 0;

  while (i < n) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 2), palette.comment);
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }

    const c = line[i]!;
    if (opts.slashComments && c === '/' && i + 1 < n && line[i + 1] === '/') {
      pushSpan(spans, line.slice(i), palette.comment);
      return spans;
    }
    if (opts.slashComments && c === '/' && i + 1 < n && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        state.inBlockComment = true;
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 2), palette.comment);
      i = end + 2;
      continue;
    }
    if (opts.isSql && c === '-' && i + 1 < n && line[i + 1] === '-') {
      pushSpan(spans, line.slice(i), palette.comment);
      return spans;
    }
    if (opts.hashComments && c === '#' && (!opts.isShell || i === 0 || isWhitespace(line[i - 1]!))) {
      pushSpan(spans, line.slice(i), palette.comment);
      return spans;
    }
    if (c === '"' || c === "'" || c === '`') {
      const end = scanQuoted(line, i, c, c !== "'" || !opts.isShell);
      pushSpan(spans, line.slice(i, end), palette.string);
      i = end;
      continue;
    }
    if ((c === '-' && i + 1 < n && isDigit(line[i + 1]!)) || isDigit(c)) {
      const end = scanNumber(line, i);
      pushSpan(spans, line.slice(i, end), palette.constant);
      i = end;
      continue;
    }
    if (isIdentStart(c)) {
      const end = scanIdentifier(line, i);
      const word = line.slice(i, end);
      let color: string | undefined;
      if (opts.isSql && SQL_KEYWORDS.has(word.toLowerCase())) {
        color = palette.keyword;
      } else if (opts.isShell && SHELL_KEYWORDS.has(word)) {
        color = palette.keyword;
      } else if (COMMON_KEYWORDS.has(word)) {
        color = palette.keyword;
      } else if (CONSTANTS.has(word)) {
        color = palette.constant;
      } else if (BUILTIN_TYPES.has(word) || (word[0]! >= 'A' && word[0]! <= 'Z' && /[a-z]/.test(word))) {
        color = palette.type;
      } else if (end < n && line[end] === '(') {
        color = palette.function;
      } else if (opts.isRust && end < n && line[end] === '!') {
        color = palette.function;
      }
      pushSpan(spans, word, color);
      i = end;
      continue;
    }
    if ('{}[](),.;:+-*/=<>!&|?~%^@#'.includes(c)) {
      pushSpan(spans, c, palette.punctuation);
      i++;
      continue;
    }
    pushSpan(spans, c, undefined);
    i++;
  }
  return spans;
}

function highlightMarkupLine(line: string, state: BlockState, palette: SyntaxPalette): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  const n = line.length;
  let i = 0;

  while (i < n) {
    if (state.inXmlComment) {
      const end = line.indexOf('-->', i);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 3), palette.comment);
      state.inXmlComment = false;
      i = end + 3;
      continue;
    }

    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        state.inXmlComment = true;
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 3), palette.comment);
      i = end + 3;
      continue;
    }

    const c = line[i]!;
    if (c === '<') {
      const close = line.indexOf('>', i + 1);
      if (close < 0) {
        pushSpan(spans, line.slice(i), palette.tag);
        return spans;
      }
      const tagChunk = line.slice(i, close + 1);
      // Simple inner scan for tag name, attributes, and quoted attribute values
      let j = 0;
      while (j < tagChunk.length) {
        const ch = tagChunk[j]!;
        if (ch === '<' || ch === '>' || ch === '/' || ch === '=') {
          pushSpan(spans, ch, palette.punctuation);
          j++;
        } else if (ch === '"' || ch === "'") {
          const qEnd = scanQuoted(tagChunk, j, ch, true);
          pushSpan(spans, tagChunk.slice(j, qEnd), palette.string);
          j = qEnd;
        } else if (isWhitespace(ch)) {
          pushSpan(spans, ch, undefined);
          j++;
        } else {
          let k = j;
          while (k < tagChunk.length && !isWhitespace(tagChunk[k]!) && !'<>/="'.includes(tagChunk[k]!) && tagChunk[k] !== "'") {
            k++;
          }
          const token = tagChunk.slice(j, k);
          const isTagName = j === 1 || (j === 2 && tagChunk[1] === '/');
          pushSpan(spans, token, isTagName ? palette.tag : palette.type);
          j = k;
        }
      }
      i = close + 1;
      continue;
    }

    pushSpan(spans, c, undefined);
    i++;
  }
  return spans;
}

function highlightCssLine(line: string, state: BlockState, palette: SyntaxPalette, allowLineComments: boolean): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  const n = line.length;
  let i = 0;
  while (i < n) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 2), palette.comment);
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }
    const c = line[i]!;
    if (allowLineComments && c === '/' && i + 1 < n && line[i + 1] === '/') {
      pushSpan(spans, line.slice(i), palette.comment);
      return spans;
    }
    if (c === '/' && i + 1 < n && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        state.inBlockComment = true;
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 2), palette.comment);
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = scanQuoted(line, i, c, true);
      pushSpan(spans, line.slice(i, end), palette.string);
      i = end;
      continue;
    }
    if (c === '#' && i + 1 < n && /[0-9a-fA-F]/.test(line[i + 1]!)) {
      let end = i + 1;
      while (end < n && /[0-9a-fA-F]/.test(line[end]!)) end++;
      pushSpan(spans, line.slice(i, end), palette.constant);
      i = end;
      continue;
    }
    if (c === '@' || c === '$') {
      let end = i + 1;
      while (end < n && (isIdentPart(line[end]!) || line[end] === '-')) end++;
      pushSpan(spans, line.slice(i, end), palette.keyword);
      i = end;
      continue;
    }
    if (isDigit(c) || (c === '.' && i + 1 < n && isDigit(line[i + 1]!))) {
      const end = scanNumber(line, i);
      let unitEnd = end;
      while (unitEnd < n && /[a-zA-Z%]/.test(line[unitEnd]!)) unitEnd++;
      pushSpan(spans, line.slice(i, unitEnd), palette.constant);
      i = unitEnd;
      continue;
    }
    if (isIdentStart(c) || c === '-') {
      let end = i + 1;
      while (end < n && (isIdentPart(line[end]!) || line[end] === '-')) end++;
      let look = end;
      while (look < n && isWhitespace(line[look]!)) look++;
      const color = line[look] === ':' ? palette.function : line[look] === '(' ? palette.type : undefined;
      pushSpan(spans, line.slice(i, end), color);
      i = end;
      continue;
    }
    if ('{}():;,>+~.*'.includes(c)) {
      pushSpan(spans, c, palette.punctuation);
      i++;
      continue;
    }
    pushSpan(spans, c, undefined);
    i++;
  }
  return spans;
}

function highlightMarkdownLine(line: string, palette: SyntaxPalette): HighlightSpan[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return [{ text: line, color: palette.keyword }];
  }
  if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
    return [{ text: line, color: palette.type }];
  }
  if (trimmed.startsWith('>')) {
    return [{ text: line, color: palette.comment }];
  }
  if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
    const idx = line.search(/[-*+\d]/);
    const markerEnd = line.indexOf(' ', idx);
    if (markerEnd > 0) {
      return [
        { text: line.slice(0, markerEnd + 1), color: palette.punctuation },
        { text: line.slice(markerEnd + 1) },
      ];
    }
  }
  return [{ text: line }];
}

function highlightJsonLine(line: string, state: BlockState, palette: SyntaxPalette, allowComments: boolean): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  const n = line.length;
  let i = 0;
  while (i < n) {
    if (allowComments && state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 2), palette.comment);
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }
    const c = line[i]!;
    if (allowComments && c === '/' && i + 1 < n && line[i + 1] === '/') {
      pushSpan(spans, line.slice(i), palette.comment);
      return spans;
    }
    if (allowComments && c === '/' && i + 1 < n && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) {
        pushSpan(spans, line.slice(i), palette.comment);
        state.inBlockComment = true;
        return spans;
      }
      pushSpan(spans, line.slice(i, end + 2), palette.comment);
      i = end + 2;
      continue;
    }
    if (c === '"') {
      const end = scanQuoted(line, i, '"', true);
      let look = end;
      while (look < n && isWhitespace(line[look]!)) look++;
      const isKey = look < n && line[look] === ':';
      pushSpan(spans, line.slice(i, end), isKey ? palette.constant : palette.string);
      i = end;
      continue;
    }
    if ((c === '-' && i + 1 < n && isDigit(line[i + 1]!)) || isDigit(c)) {
      const end = scanNumber(line, i);
      pushSpan(spans, line.slice(i, end), palette.constant);
      i = end;
      continue;
    }
    if (isIdentStart(c)) {
      const end = scanIdentifier(line, i);
      const word = line.slice(i, end);
      pushSpan(spans, word, word === 'true' || word === 'false' || word === 'null' ? palette.keyword : undefined);
      i = end;
      continue;
    }
    if ('{}[],:'.includes(c)) {
      pushSpan(spans, c, palette.punctuation);
      i++;
      continue;
    }
    pushSpan(spans, c, undefined);
    i++;
  }
  return spans;
}

function highlightDiffLine(line: string, palette: SyntaxPalette): HighlightSpan[] {
  let color: string | undefined;
  if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('diff ') || line.startsWith('index ') || line === '+++' || line === '---') {
    color = palette.type;
  } else if (line.startsWith('@@')) {
    color = palette.function;
  } else if (line.startsWith('+')) {
    color = palette.tag;
  } else if (line.startsWith('-')) {
    color = palette.keyword;
  }
  return [{ text: line, color }];
}

function highlightLinesInternal(rawLines: string[], lang: SyntaxLanguage, palette: SyntaxPalette): HighlightSpan[][] {
  if (lang === 'PLAIN') {
    return rawLines.map((line) => [{ text: line }]);
  }
  const state: BlockState = {
    inBlockComment: false,
    inXmlComment: false,
  };
  return rawLines.map((line) => {
    switch (lang) {
      case 'DIFF':
        return highlightDiffLine(line, palette);
      case 'MARKUP':
        return highlightMarkupLine(line, state, palette);
      case 'CSS':
        return highlightCssLine(line, state, palette, false);
      case 'SCSS':
        return highlightCssLine(line, state, palette, true);
      case 'MARKDOWN':
        return highlightMarkdownLine(line, palette);
      case 'JSON':
        return highlightJsonLine(line, state, palette, false);
      case 'JSONC':
        return highlightJsonLine(line, state, palette, true);
      case 'PYTHON':
      case 'YAML':
      case 'TOML':
      case 'INI':
        return highlightCodeLine(line, state, palette, { hashComments: true, slashComments: false, isRust: false });
      case 'SHELL':
        return highlightCodeLine(line, state, palette, { hashComments: true, slashComments: false, isRust: false, isShell: true });
      case 'HCL':
        return highlightCodeLine(line, state, palette, { hashComments: true, slashComments: true, isRust: false });
      case 'RUST':
        return highlightCodeLine(line, state, palette, { hashComments: false, slashComments: true, isRust: true });
      case 'SQL':
        return highlightCodeLine(line, state, palette, { hashComments: false, slashComments: true, isRust: false, isSql: true });
      default:
        return highlightCodeLine(line, state, palette, { hashComments: false, slashComments: true, isRust: false });
    }
  });
}

export function highlightCodeBlock(code: string, language: string | undefined | null, palette: SyntaxPalette): HighlightSpan[][] {
  const normalized = code.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\t/g, '    ');
  if (!normalized) return [[]];
  const lines = normalized.split('\n');
  if (normalized.length > MAX_HIGHLIGHT_CHARS || lines.length > MAX_HIGHLIGHT_LINES) {
    return lines.map((line) => [{ text: line }]);
  }
  return highlightLinesInternal(lines, resolveLanguage(language), palette);
}

export function highlightCodeLines(code: string, fileName: string, palette: SyntaxPalette): HighlightSpan[][] {
  const normalized = code.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\t/g, '    ');
  const lines = normalized.split('\n');
  if (normalized.length > MAX_HIGHLIGHT_CHARS || lines.length > MAX_HIGHLIGHT_LINES) {
    return lines.map((line) => [{ text: line }]);
  }
  return highlightLinesInternal(lines, resolveLanguageFromFileName(fileName), palette);
}
