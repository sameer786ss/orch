import { memo } from "react";
import { fileExt } from "@orch/protocol";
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

function OfficeDocIcon({ kind }: { kind: DocKind }) {
  if (kind === "word") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="file-icon" aria-hidden="true">
        <path
          d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"
          fill="#2563EB"
          fillOpacity="0.16"
          stroke="#3B82F6"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M14 2v6h6" stroke="#3B82F6" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M8 9.5h3.5M8 13.5h8M8 17h6" stroke="#60A5FA" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "sheet") {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="file-icon" aria-hidden="true">
        <path
          d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"
          fill="#16A34A"
          fillOpacity="0.16"
          stroke="#22C55E"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M14 2v6h6" stroke="#22C55E" strokeWidth="1.6" strokeLinejoin="round" />
        <rect x="7.5" y="11" width="9" height="7" rx="0.8" stroke="#4ADE80" strokeWidth="1.4" />
        <path d="M7.5 14.5h9M12 11v7" stroke="#4ADE80" strokeWidth="1.4" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" className="file-icon" aria-hidden="true">
      <path
        d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"
        fill="#EA580C"
        fillOpacity="0.16"
        stroke="#F97316"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M14 2v6h6" stroke="#F97316" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M8.5 17.5v-3M12 17.5v-5.5M15.5 17.5v-4" stroke="#FB923C" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export const FileIcon = memo(function FileIcon({ name, folder = false }: { name: string; folder?: boolean }) {
  if (folder) return <FolderIcon folderName={name} className="file-icon" aria-hidden="true" />;
  const doc = DOC_KINDS[fileExt(name)];
  if (doc) return <OfficeDocIcon kind={doc} />;
  return <SymbolFileIcon fileName={name} autoAssign className="file-icon" aria-hidden="true" />;
});
