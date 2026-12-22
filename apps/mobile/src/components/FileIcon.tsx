import { useMemo } from "react";
import { SvgXml } from "react-native-svg";
import symbolData from "../assets/symbols.json";
import { OrchColors } from "../theme/tokens";
import { Codicon, Codicons } from "./Codicon";

interface SymbolIndex {
  fileNames?: Record<string, string>;
  fileExtensions?: Record<string, string>;
  folderNames?: Record<string, string>;
  defaultFile?: string;
  defaultFolder?: string;
  defaultFolderOpened?: string;
}

const typedData = symbolData as {
  index: SymbolIndex;
  svgs: Record<string, string>;
};

function extractBaseName(rawName: string): string {
  return rawName.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
}

function simpleExtension(rawName: string): string {
  const base = extractBaseName(rawName);
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

function resolveSlug(rawName: string, isDir: boolean, opened: boolean): string {
  const index = typedData.index;
  const base = extractBaseName(rawName);
  const lower = base.toLowerCase();

  if (isDir) {
    return (
      index.folderNames?.[lower] ??
      (opened ? index.defaultFolderOpened ?? "folder-open" : index.defaultFolder ?? "folder")
    );
  }

  const defaultFile = index.defaultFile ?? "document";
  if (!lower) return defaultFile;
  if (index.fileNames?.[lower]) return index.fileNames[lower]!;

  const parts = lower.split(".");
  let extKey = "";
  if (parts.length > 1 && !(parts.length === 2 && parts[0] === "")) {
    for (let i = parts.length - 2; i >= 0; i--) {
      const candidate = parts.slice(i).join(".");
      if (index.fileExtensions?.[candidate]) {
        extKey = candidate;
        break;
      }
    }
    if (!extKey) extKey = parts[parts.length - 1] ?? "";
  }
  return (extKey && index.fileExtensions?.[extKey]) || defaultFile;
}

export function FileIcon({
  name,
  isDir = false,
  opened = false,
  size = 16,
}: {
  name: string;
  isDir?: boolean;
  opened?: boolean;
  size?: number;
}) {
  const ext = !isDir ? simpleExtension(name) : "";
  const xml = useMemo(() => {
    const slug = resolveSlug(name, isDir, opened);
    return (
      typedData.svgs[slug] ??
      typedData.svgs[isDir ? "folder" : "document"] ??
      null
    );
  }, [name, isDir, opened]);

  if (ext === "doc" || ext === "docx") {
    return <Codicon glyph={Codicons.FileText} size={size} color={OrchColors.officeWord} />;
  }
  if (ext === "xls" || ext === "xlsx") {
    return <Codicon glyph={Codicons.Table} size={size} color={OrchColors.officeExcel} />;
  }
  if (ext === "ppt" || ext === "pptx") {
    return <Codicon glyph={Codicons.Graph} size={size} color={OrchColors.officePowerPoint} />;
  }

  if (!xml) {
    return (
      <Codicon
        glyph={isDir ? (opened ? Codicons.FolderOpened : Codicons.Folder) : Codicons.File}
        size={size}
        color={OrchColors.textSecondary}
      />
    );
  }

  return <SvgXml xml={xml} width={size} height={size} />;
}
