import type { KeyboardEvent, MouseEvent } from "react";
import { basenameOfPath } from "@orch/api-client/pure";
import { NodeViewWrapper, ReactNodeViewRenderer, type Editor, type ReactNodeViewProps } from "@tiptap/react";
import Mention from "@tiptap/extension-mention";
import { useArtifactsStore } from "../../lib/artifacts";
import { FileIcon } from "../common/FileIcon";

type ProseNode = Editor["state"]["doc"];

function MentionView({ node }: ReactNodeViewProps) {
  const path = (node.attrs.id as string) || "";
  const name = (node.attrs.label as string) || basenameOfPath(path) || path;
  const open = () => path && useArtifactsStore.getState().openFile(path);

  return (
    <NodeViewWrapper
      as="span"
      className="chip"
      title={path}
      role="button"
      tabIndex={0}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        open();
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        open();
      }}
    >
      <FileIcon name={name} />
      <span className="chip-name">{name}</span>
    </NodeViewWrapper>
  );
}

export const FileMention = Mention.extend({
  name: "mention",
  addNodeView() {
    return ReactNodeViewRenderer(MentionView);
  },
});

export function extractPromptFromDoc(doc: ProseNode): string {
  const blocks: string[] = [];
  const collect = (node: ProseNode) => {
    if (node.isTextblock) {
      let line = "";
      node.descendants((child) => {
        if (child.type.name === "mention") {
          line += `@[${child.attrs.id || ""}]`;
          return false;
        }
        if (child.isText) {
          line += child.text;
        } else if (child.type.name === "hardBreak") {
          line += "\n";
        }
      });
      blocks.push(line);
      return;
    }
    node.forEach(collect);
  };
  doc.forEach(collect);
  return blocks.join("\n");
}
