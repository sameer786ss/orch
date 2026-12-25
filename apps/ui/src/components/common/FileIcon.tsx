import type { ReactNode } from "react";
import { fileExt } from "@orch/api-client/core";
import { FileIcon as SymbolFileIcon, FolderIcon } from "@react-symbols/icons/utils";

type DocKind = "word" | "sheet" | "slide";

const DOC_KINDS: Record<string, DocKind> = {
  doc: "word",
  docx: "word",
  xls: "sheet",
  xlsx: "sheet",
  ods: "sheet",
  ppt: "slide",
  pptx: "slide",
};

const DOC_THEMES: Record<DocKind, { fill: string; stroke: string; detail: ReactNode }> = {
  word: {
    fill: "#2563EB",
    stroke: "#3B82F6",
    detail: <path d="M8 9.5h3.5M8 13.5h8M8 17h6" stroke="#60A5FA" strokeWidth="1.6" strokeLinecap="round" />,
  },
  sheet: {
    fill: "#16A34A",
    stroke: "#22C55E",
    detail: (
      <>
        <rect x="7.5" y="11" width="9" height="7" rx="0.8" stroke="#4ADE80" strokeWidth="1.4" />
        <path d="M7.5 14.5h9M12 11v7" stroke="#4ADE80" strokeWidth="1.4" />
      </>
    ),
  },
  slide: {
    fill: "#EA580C",
    stroke: "#F97316",
    detail: <path d="M8.5 17.5v-3M12 17.5v-5.5M15.5 17.5v-4" stroke="#FB923C" strokeWidth="1.8" strokeLinecap="round" />,
  },
};

function OfficeDocIcon({ kind }: { kind: DocKind }) {
  const { fill, stroke, detail } = DOC_THEMES[kind];
  return (
    <svg viewBox="0 0 24 24" fill="none" className="file-icon" aria-hidden="true">
      <path
        d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"
        fill={fill}
        fillOpacity="0.16"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M14 2v6h6" stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
      {detail}
    </svg>
  );
}

export function FileIcon({ name, folder = false }: { name: string; folder?: boolean }) {
  if (folder) return <FolderIcon folderName={name} className="file-icon" aria-hidden="true" />;
  const doc = DOC_KINDS[fileExt(name)];
  if (doc) return <OfficeDocIcon kind={doc} />;
  return <SymbolFileIcon fileName={name} autoAssign className="file-icon" aria-hidden="true" />;
}
