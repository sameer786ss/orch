import { isValidElement, memo, type ReactNode } from "react";
import {
  AUDIO_EXTENSIONS,
  BINARY_EXTENSIONS,
  IMAGE_VIEWER_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  PDF_EXTENSIONS,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from "@orch/protocol";
import { math } from "@streamdown/math";
import { Streamdown, type CodeHighlighterPlugin, type Components } from "streamdown";
import "katex/dist/katex.min.css";
import "streamdown/styles.css";
import { useArtifactsStore } from "../../lib/artifacts";
import { useWorkspaceImageUrl } from "../../lib/images";
import { runtime } from "../../lib/runtime";
import { orchCodePlugin } from "../../lib/shiki";
import { createMentionRegex, looksLikePath } from "../../lib/utils";
import { FileChip } from "../common/FileChip";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";

export function renderTextWithMentions(text: string): ReactNode {
  if (!text) return text;
  const parts: ReactNode[] = [];
  const regex = createMentionRegex();
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const isBracketed = match[1] !== undefined;
    const path = (match[1] ?? match[3] ?? "").trim();
    const lineRange = match[2] ?? match[4] ?? "";
    if (!path || (!isBracketed && !looksLikePath(path))) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(<FileChip key={match.index} path={path} lineRange={lineRange || undefined} />);
    last = match.index + match[0].length;
  }

  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const WORKSPACE_FILE_EXTENSIONS = new Set<string>([
  ...TEXT_EXTENSIONS,
  ...MARKDOWN_EXTENSIONS,
  ...PDF_EXTENSIONS,
  ...IMAGE_VIEWER_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...BINARY_EXTENSIONS,
]);

function isWorkspaceLink(href: string): boolean {
  if (href.startsWith("file:")) return true;
  if (href.startsWith("#") || href.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return false;
  if (/^www\./i.test(href)) return false;
  const clean = href.replace(/#L\d+(?:-\d+)?$/, "");
  if (clean.includes("/")) return true;
  const dot = clean.lastIndexOf(".");
  if (dot <= 0) return false;
  return WORKSPACE_FILE_EXTENSIONS.has(clean.slice(dot + 1).toLowerCase());
}

function isSafeExternalHref(href: string): boolean {
  try {
    const parsed = new URL(href);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif|bmp|ico|avif);/i;

function parseWorkspaceHref(href: string): { path: string; lineRange?: string } {
  let raw = href;
  if (raw.startsWith("file://")) {
    raw = raw.slice(7);
    if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
  } else if (raw.startsWith("file:")) {
    raw = raw.slice(5);
  }
  const lineMatch = /(#L\d+(?:-\d+)?)$/.exec(raw);
  const bare = lineMatch ? raw.slice(0, lineMatch.index) : raw;
  try {
    return { path: decodeURIComponent(bare), lineRange: lineMatch?.[1] };
  } catch {
    return { path: bare, lineRange: lineMatch?.[1] };
  }
}

function nodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}

function WorkspaceImage({ src, alt }: { src: string; alt?: string }) {
  const isData = src.startsWith("data:");
  const safeDataUrl = isData && SAFE_DATA_IMAGE_RE.test(src) ? src : null;
  const parsedPath = isData ? null : parseWorkspaceHref(src).path;
  const version = useArtifactsStore((s) => (parsedPath ? s.fileVersions[parsedPath] ?? 0 : 0));
  const workspaceUrl = useWorkspaceImageUrl(parsedPath, version);
  const url = isData ? safeDataUrl : workspaceUrl;
  return (
    <span className="media">
      {url && <img src={url} alt={alt ?? ""} loading="lazy" />}
      {(!url || alt) && <span>{alt || src}</span>}
    </span>
  );
}

const COMPONENTS: Components = {
  table: ({ children }) => (
    <div className="table">
      <table>{children}</table>
    </div>
  ),
  a: ({ node: _node, href, children, ...props }) => {
    const link = href ?? "";
    if (!link) return <span {...props}>{children}</span>;
    if (isWorkspaceLink(link)) {
      const { path, lineRange } = parseWorkspaceHref(link);
      const label = nodeText(children).trim();
      if (label && looksLikePath(path)) return <FileChip path={path} name={label} lineRange={lineRange} />;
      const openWorkspaceFile = () => useArtifactsStore.getState().openFile(path);
      return (
        <a
          {...props}
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.preventDefault();
            openWorkspaceFile();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openWorkspaceFile();
            }
          }}
        >
          {children}
        </a>
      );
    }
    if (!isSafeExternalHref(link)) {
      return <span>{children}</span>;
    }
    const openExternalLink = () => void runtime.openExternal(link);
    return (
      <a
        {...props}
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.preventDefault();
          openExternalLink();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openExternalLink();
          }
        }}
      >
        {children}
      </a>
    );
  },
  img: ({ src, alt }) => {
    const source = typeof src === "string" ? src : "";
    if (!source) return null;
    if (/^https?:/i.test(source)) {
      return (
        <Button variant="subtle" size="sm" title={source} onClick={() => void runtime.openExternal(source)}>
          <span>{alt || "Remote image"}</span>
          <Codicon name="link-external" />
        </Button>
      );
    }
    return <WorkspaceImage src={source} alt={alt} />;
  },
};

const PLUGINS = { code: orchCodePlugin as unknown as CodeHighlighterPlugin, math };
const SHIKI_THEME: ["github-dark", "github-dark"] = ["github-dark", "github-dark"];
const STREAMDOWN_CONTROLS = { code: { copy: true, download: false }, table: false } as const;
const STREAMING_ANIMATED = { animation: "fadeIn", duration: 150, sep: "word" } as const;

export const Markdown = memo(function Markdown({
  children,
  streaming = false,
}: {
  children: string;
  streaming?: boolean;
}) {
  if (!children?.trim()) return null;
  return (
    <div className="prose selectable">
      <Streamdown
        plugins={PLUGINS}
        components={COMPONENTS}
        mode={streaming ? "streaming" : "static"}
        isAnimating={streaming}
        lineNumbers={false}
        codeBlockMaxHeight={0}
        tableMaxHeight={0}
        shikiTheme={SHIKI_THEME}
        controls={STREAMDOWN_CONTROLS}
        animated={streaming ? STREAMING_ANIMATED : false}
      >
        {children}
      </Streamdown>
    </div>
  );
});
