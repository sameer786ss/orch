import { useCallback, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { getBasename } from "../../lib/utils";
import { revokeAttachmentPreviews } from "../../lib/native";
import { useChatStore } from "../../lib/store";
import { useWorkspaceStore } from "../../lib/workspaces";
import { Attachment } from "../common/Attachment";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip } from "../ui/Tooltip";
import { useArtifactsStore } from "../../lib/artifacts";
import { ProjectMenu } from "../projects/ProjectMenu";
import { ContextRing } from "./ContextRing";
import { FileMention, extractPromptFromDoc } from "./MentionNode";
import { ModelMenu } from "./ModelMenu";
import { ThinkingMenu } from "./ThinkingMenu";
import { Suggestions } from "./Suggestions";
import { useComposerAttachments } from "./hooks/useComposerAttachments";
import { useDictation } from "./hooks/useDictation";
import { useSuggestions } from "./hooks/useSuggestions";

const PLACEHOLDER = "Ask anything, @ to mention";

export function Composer({ home }: { home: boolean }) {
  const send = useChatStore((s) => s.send);
  const cancel = useChatStore((s) => s.cancel);
  const streaming = useChatStore((s) => s.streaming);
  const selectedModel = useChatStore((s) => s.selectedModel);
  const usage = useChatStore((s) => s.sessionTokens);
  const imagesSupported = selectedModel?.supportsImages ?? false;
  const [notice, setNotice] = useState<string | null>(null);
  const [hasContent, setHasContent] = useState(false);

  const { attachments, setAttachments, removeAttachment, clearAttachments, pickFiles } = useComposerAttachments({
    modelSupportsImages: imagesSupported,
    modelName: selectedModel?.name,
    setNotice,
  });

  const rootRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const sendRef = useRef<() => Promise<void>>(async () => {});
  const insertRef = useRef<(path: string) => void>(() => {});

  const suggestions = useSuggestions({
    onInsertMention: (path) => insertRef.current(path),
  });
  const dictation = useDictation({ editorRef, setNotice });
  const live = useRef({ suggestions, dictation });
  live.current = { suggestions, dictation };

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
        dropcursor: false,
        gapcursor: false,
      }),
      Placeholder.configure({ placeholder: PLACEHOLDER, emptyEditorClass: "is-editor-empty" }),
      FileMention,
    ],
    editorProps: {
      attributes: { class: "composer-input", "aria-label": "Message" },
      handleKeyDown: (_view, event) => {
        if (event.isComposing || event.keyCode === 229) return false;
        const { suggestions: s, dictation: d } = live.current;
        if (s.isOpen && s.handleKeyDown(event)) return true;
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (d.recording) {
            void d.stopDictation().then(() => sendRef.current());
          } else {
            void sendRef.current();
          }
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      setHasContent(!ed.isEmpty);
      live.current.suggestions.checkToken(ed);
    },
    onSelectionUpdate: ({ editor: ed, transaction }) => {
      if (!transaction.docChanged) live.current.suggestions.checkToken(ed);
    },
    onFocus: () => {
      useWorkspaceStore.getState().warmActive();
    },
  });
  editorRef.current = editor;

  const insertMention = useCallback(
    (path: string) => {
      if (!editor) return;
      const range = suggestions.tokenRangeRef.current;
      const chain = editor.chain().focus();
      if (range) chain.deleteRange(range);
      chain
        .insertContent([
          { type: "mention", attrs: { id: path, label: getBasename(path) || path } },
          { type: "text", text: " " },
        ])
        .run();
      suggestions.close();
    },
    [editor, suggestions]
  );
  insertRef.current = insertMention;

  const doSend = useCallback(async () => {
    if (!editor) return;
    const text = extractPromptFromDoc(editor.state.doc).trim();
    if (!text && attachments.length === 0) return;
    const pending = attachments;
    const saved = editor.getJSON();
    editor.commands.clearContent();
    clearAttachments(false);
    setNotice(null);
    suggestions.close();
    if (await send(text, pending)) {
      revokeAttachmentPreviews(pending);
    } else {
      editor.commands.setContent(saved);
      setAttachments(pending);
    }
  }, [editor, attachments, clearAttachments, suggestions, send, setAttachments]);
  sendRef.current = doSend;

  const canSend = hasContent || attachments.length > 0;

  return (
    <div className="dock-inner">
      {home && (
        <div className="home-head">
          <ProjectMenu />
        </div>
      )}
      <div ref={rootRef} className="composer" data-recording={dictation.recording || undefined}>
        <Suggestions
          anchorRef={rootRef}
          open={suggestions.isOpen}
          query={suggestions.query}
          fileHits={suggestions.fileHits}
          loadingFiles={suggestions.loadingFiles}
          activeIndex={suggestions.activeIndex}
          onSelectFile={insertMention}
          onHighlight={suggestions.setHighlighted}
        />

        {attachments.length > 0 && (
          <div
            className="composer-files"
            onWheel={(e) => {
              if (e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
            }}
          >
            {attachments.map((a) => (
              <Attachment
                key={a.path}
                name={a.name}
                isImage={a.isImage}
                path={a.path}
                previewUrl={a.previewUrl}
                onOpen={a.file ? undefined : () => useArtifactsStore.getState().openFile(a.path)}
                onRemove={() => removeAttachment(a.path)}
              />
            ))}
          </div>
        )}

        {notice && (
          <div className="composer-notice" role="status">
            {notice}
          </div>
        )}

        <EditorContent editor={editor} />

        <div className="composer-row">
          <Menu>
            <Tooltip content="Add files or images">
              <MenuTrigger asChild>
                <Button icon size="sm" aria-label="Add attachment">
                  <Codicon name="add" />
                </Button>
              </MenuTrigger>
            </Tooltip>
            <MenuContent align="start" side="top">
              <MenuItem disabled={!imagesSupported} onSelect={() => imagesSupported && void pickFiles(true)}>
                <Codicon name="file-media" />
                <span className="row-label">Image</span>
              </MenuItem>
              <MenuItem onSelect={() => void pickFiles(false)}>
                <Codicon name="file-text" />
                <span className="row-label">File</span>
              </MenuItem>
            </MenuContent>
          </Menu>

          <ModelMenu />
          <ThinkingMenu />
          <span className="grow" />

          {(home || usage.contextTokens > 0) && (
            <ContextRing contextWindow={selectedModel?.contextWindow} usage={usage} />
          )}

          <IconButton
            size="sm"
            label={dictation.recording ? "Stop dictation" : "Voice dictation"}
            side="top"
            className="composer-mic"
            active={dictation.recording}
            onClick={() => void dictation.toggleDictation()}
          >
            {dictation.recording ? <Codicon name="primitive-square" /> : <Codicon name="mic" />}
          </IconButton>

          {streaming && (
            <IconButton
              size="sm"
              label="Stop generating"
              side="top"
              variant={canSend ? "ghost" : "primary"}
              className="composer-send"
              onClick={cancel}
            >
              <Codicon name="primitive-square" />
            </IconButton>
          )}

          {(!streaming || canSend) && (
            <IconButton
              size="sm"
              label={streaming ? "Steer" : "Send"}
              tip={streaming ? "Steer (Enter)" : "Send (Enter)"}
              side="top"
              variant="primary"
              className="composer-send"
              disabled={!canSend}
              onClick={() => void doSend()}
            >
              <Codicon name="arrow-up" />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
}
