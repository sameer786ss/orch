import { basenameOfPath, fileExt } from "@orch/api-client/core";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { LanguageRegistration, TokensResult } from "shiki";

type LangModule = { default: LanguageRegistration | LanguageRegistration[] };

const LANG_LOADERS: Record<string, () => Promise<LangModule>> = {
  bash: () => import("shiki/langs/bash.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/docker.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  hcl: () => import("shiki/langs/hcl.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  makefile: () => import("shiki/langs/make.mjs"),
  make: () => import("shiki/langs/make.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  mdx: () => import("shiki/langs/mdx.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  proto: () => import("shiki/langs/proto.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  zig: () => import("shiki/langs/zig.mjs"),
};

const ALIASES: Record<string, string> = {
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  yml: "yaml",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  md: "markdown",
  htm: "html",
  tf: "hcl",
  gql: "graphql",
  ps1: "powershell",
  dockerfile: "docker",
  makefile: "make",
  "c++": "cpp",
};

function normalizeLanguage(raw: string): string {
  const key = raw.trim().toLowerCase();
  return ALIASES[key] ?? key;
}

export function languageForPath(path: string): string {
  const base = basenameOfPath(path).toLowerCase();
  if (base === "dockerfile" || base === "makefile") return normalizeLanguage(base);
  return normalizeLanguage(fileExt(path));
}

const THEME_NAME = "github-dark";
const loadedLangs = new Set<string>();
const pendingLangs = new Map<string, Promise<boolean>>();
let highlighterPromise: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = import("shiki/themes/github-dark.mjs").then((themeMod) =>
      createHighlighterCore({
        themes: [themeMod.default],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true }),
      }),
    );
  }
  return highlighterPromise;
}

async function ensureLanguage(raw: string): Promise<{ hl: HighlighterCore; lang: string }> {
  const normalized = normalizeLanguage(raw);
  const hl = await getHighlighter();
  const loader = LANG_LOADERS[normalized];
  if (!loader) {
    return { hl, lang: "text" };
  }
  if (loadedLangs.has(normalized)) {
    return { hl, lang: normalized };
  }
  let inflight = pendingLangs.get(normalized);
  if (!inflight) {
    inflight = loader()
      .then(async (mod) => {
        await hl.loadLanguage(mod.default);
        loadedLangs.add(normalized);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        pendingLangs.delete(normalized);
      });
    pendingLangs.set(normalized, inflight);
  }
  const ok = await inflight;
  return { hl, lang: ok ? normalized : "text" };
}

export interface TokenSpan {
  content: string;
  color?: string;
}

export async function highlightSourceTokens(code: string, language: string): Promise<TokenSpan[][]> {
  const { hl, lang } = await ensureLanguage(language);
  const res = hl.codeToTokens(code, {
    lang: lang as never,
    theme: THEME_NAME,
  });
  return res.tokens.map((line) => line.map((tok) => ({ content: tok.content, color: tok.color })));
}

const MAX_CACHE_ENTRIES = 512;
const tokenCache = new Map<string, TokensResult>();

function setCachedResult(key: string, value: TokensResult): void {
  if (tokenCache.has(key)) tokenCache.delete(key);
  tokenCache.set(key, value);
  if (tokenCache.size > MAX_CACHE_ENTRIES) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
}

export const orchCodePlugin = {
  name: "shiki" as const,
  type: "code-highlighter" as const,
  supportsLanguage(language: string): boolean {
    const normalized = normalizeLanguage(language);
    return normalized in LANG_LOADERS;
  },
  getSupportedLanguages(): string[] {
    return Object.keys(LANG_LOADERS);
  },
  getThemes(): [string, string] {
    return [THEME_NAME, THEME_NAME];
  },
  highlight(
    {
      code,
      language,
      isIncomplete,
    }: { code: string; language: string; themes?: unknown; isIncomplete?: boolean },
    callback?: (result: TokensResult) => void,
  ): TokensResult | null {
    const normalized = normalizeLanguage(language);
    const resolvedKey = normalized in LANG_LOADERS ? normalized : "text";
    const cacheKey = `${resolvedKey}\n${code}`;
    const cached = tokenCache.get(cacheKey);
    if (cached) return cached;
    if (isIncomplete) return null;

    void ensureLanguage(resolvedKey)
      .then(({ hl, lang }) => {
        const hit = tokenCache.get(cacheKey);
        if (hit) {
          callback?.(hit);
          return;
        }
        const res = hl.codeToTokens(code, {
          lang: lang as never,
          themes: { light: THEME_NAME, dark: THEME_NAME },
        });
        setCachedResult(cacheKey, res);
        callback?.(res);
      })
      .catch(() => {
      });

    return null;
  },
};
