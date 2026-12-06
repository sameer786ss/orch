import { memo } from "react";
import { FileIcon as SymbolFileIcon, FolderIcon } from "@react-symbols/icons/utils";
import { getExt } from "../../lib/utils";
import { Codicon, type CodiconName } from "../ui/Codicon";

const DOC_ICONS: Record<string, { icon: CodiconName; color: string }> = {
  doc: { icon: "file-text", color: "#2f6fd1" },
  docx: { icon: "file-text", color: "#2f6fd1" },
  xls: { icon: "table", color: "#1d8a4f" },
  xlsx: { icon: "table", color: "#1d8a4f" },
  ods: { icon: "table", color: "#1d8a4f" },
  ppt: { icon: "graph", color: "#d0532f" },
  pptx: { icon: "graph", color: "#d0532f" },
};

export const FileIcon = memo(function FileIcon({ name, folder = false }: { name: string; folder?: boolean }) {
  if (folder) return <FolderIcon folderName={name} className="file-icon" aria-hidden="true" />;
  const doc = DOC_ICONS[getExt(name)];
  if (doc) return <Codicon name={doc.icon} className="file-icon" style={{ color: doc.color }} />;
  return <SymbolFileIcon fileName={name} autoAssign className="file-icon" aria-hidden="true" />;
});
