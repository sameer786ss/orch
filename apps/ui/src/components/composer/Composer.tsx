import { useEffect, useRef, useState } from "react";
import { basenameOfPath } from "@orch/api-client/core";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { useArtifactsStore } from "../../lib/artifacts";
import { useConnectorsQuery } from "../../lib/connectors";
import { attachmentsToInputDtos, revokeAttachmentPreviews } from "../../lib/files";
import { runtime } from "../../lib/runtime";
import { isRunActive, useChatStore, useSelectedModel } from "../../lib/store";
import { useCurrentWorkspace, warmWorkspace } from "../../lib/workspaces";
import { Attachment } from "../common/Attachment";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip } from "../ui/Tooltip";
import { ContextRing } from "./ContextRing";
import { InteractionDock } from "./InteractionDock";
import { extractPromptFromDoc, FileMention } from "./MentionNode";
import { ModelMenu } from "./ModelMenu";
import { StatusDock } from "./StatusDock";
import { Suggestions } from "./Suggestions";
import { WorkspacePicker } from "./WorkspacePicker";
import { useComposerAttachments } from "./hooks/useComposerAttachments";
import { useDictation } from "./hooks/useDictation";
import { useSuggestions } from "./hooks/useSuggestions";

const PLACEHOLDER = "Ask Orch to build, fix or explain… @ to mention files";

export function Composer({ home }: { home: boolean }) {
  const send = useChatStore((s) => s.send);
  const cancel = useChatStore((s) => s.cancel);
  const running = useChatStore((s) => isRunActive(s.activeRun));
  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const taskStatus = useChatStore((s) => s.taskStatus);
  const pendingInteractions = useChatStore((s) => s.pendingInteractions);
  const promptTokens = useChatStore((s) => s.promptTokens);
  const cachedTokens = useChatStore((s) => s.cachedTokens);
  const totalInputTokens = useChatStore((s) => s.totalInputTokens);
  const totalOutputTokens = useChatStore((s) => s.totalOutputTokens);
  const totalReasoningTokens = useChatStore((s) => s.totalReasoningTokens);
  const totalCachedTokens = useChatStore((s) => s.totalCachedTokens);
  const eventContextWindow = useChatStore((s) => s.contextWindow);
  const compacting = useChatStore((s) => s.compacting);
  const { selectedModel } = useSelectedModel();
  const { workspacePath } = useCurrentWorkspace();
  const { data: connectors = [] } = useConnectorsQuery();
  const connectedCount = connectors.reduce((n, c) => n + (c.connected ? 1 : 0), 0);
  const modalities = selectedModel?.modalities ?? { image: false, file: false };
  const [notice, setNotice] = useState<string | null>(null);
  const [hasContent, setHasContent] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);

  const { attachments, setAttachments, removeAttachment, clearAttachments, pickFiles } = useComposerAttachments({
    modalities,
    setNotice,
  });

  const editorRef = useRef<Editor | null>(null);
  const sendRef = useRef<() => Promise<void>>(async () => {});
  const insertRef = useRef<(path: string) => void>(() => {});
  const suggestions = useSuggestions({ onInsertMention: (path) => insertRef.current(path) });
  const dictation = useDictation({ editorRef, setNotice });
  const live = useRef({ suggestions, dictation, workspacePath });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        blockquote: false,
        bold: false,
        bulletList: false,
        code: false,
        codeBlock: false,
        dropcursor: false,
        gapcursor: false,
        heading: false,
        horizontalRule: false,
        italic: false,
        link: false,
        listItem: false,
        listKeymap: false,
        orderedList: false,
        strike: false,
        trailingNode: false,
        underline: false,
      }),
      Placeholder.configure({ placeholder: PLACEHOLDER, emptyEditorClass: "is-editor-empty" }),
      FileMention,
    ],
    editorProps: {
      attributes: { class: "composer-input", "aria-label": "Message" },
      handleKeyDown: (_view, event) => {
        if (event.isComposing) return false;
        const { suggestions: s, dictation: d } = live.current;
        if (s.isOpen && s.handleKeyDown(event)) return true;
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          if (d.recording) void d.stopDictation().then(() => sendRef.current());
          else void sendRef.current();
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
      void warmWorkspace(live.current.workspacePath);
    },
  });

  const insertMention = (path: string) => {
    if (!editor) return;
    const range = suggestions.tokenRangeRef.current;
    const chain = editor.chain().focus();
    if (range) chain.deleteRange(range);
    chain
      .insertContent([{ type: "mention", attrs: { id: path, label: basenameOfPath(path) || path } }, { type: "text", text: " " }])
      .run();
    suggestions.close();
  };

  const doSend = async () => {
    if (!editor || useChatStore.getState().sending) return;
    const text = extractPromptFromDoc(editor.state.doc).trim();
    if (!text && attachments.length === 0) return;
    const pending = attachments;
    const saved = editor.getJSON();
    editor.commands.clearContent();
    setHasContent(false);
    clearAttachments(false);
    setNotice(null);
    suggestions.close();
    try {
      const dtos = await attachmentsToInputDtos(pending);
      await send({ text, attachments: dtos });
      revokeAttachmentPreviews(pending);
    } catch {
      editor.commands.setContent(saved);
      setHasContent(true);
      setAttachments(pending);
    }
  };

  useEffect(() => {
    live.current = { suggestions, dictation, workspacePath };
    editorRef.current = editor;
    insertRef.current = insertMention;
    sendRef.current = doSend;
  });

  const canSend = hasContent || attachments.length > 0;
  const contextWindow = eventContextWindow || selectedModel?.contextWindow;
  const hasStatus = Boolean(taskStatus && taskStatus.steps.length > 0);
  const hasInteractions = pendingInteractions.length > 0;
  const web = runtime.kind === "web";

  return (
    <div className="composer-stack">
      {(hasStatus || hasInteractions) && (
        <div className="composer-top">
          {hasStatus && <StatusDock key={currentThreadId ?? "new"} status={taskStatus!} />}
          {hasInteractions && <InteractionDock interactions={pendingInteractions} />}
        </div>
      )}
      <div className="composer" data-recording={dictation.recording || undefined}>
        <Suggestions
          open={suggestions.isOpen}
          query={suggestions.query}
          fileHits={suggestions.fileHits}
          loadingFiles={suggestions.loadingFiles}
          activeIndex={suggestions.activeIndex}
          onSelectFile={insertMention}
          onHighlight={suggestions.setHighlighted}
        />
        {home && (
          <div className="composer-ctx">
            <WorkspacePicker />
            <Tooltip content={web ? "Runs in an isolated cloud sandbox" : "Runs on this computer with your local tools"}>
              <span className="composer-env">
                <Icon name={web ? "cloud" : "laptop"} />
                {web ? "Cloud sandbox" : "Local"}
              </span>
            </Tooltip>
            {connectedCount > 0 && (
              <span className="composer-meta truncate">
                {connectedCount} {connectedCount === 1 ? "integration" : "integrations"}
              </span>
            )}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="composer-files">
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
          <Menu open={attachMenuOpen} onOpenChange={setAttachMenuOpen}>
            <Tooltip content={attachMenuOpen ? null : "Attach files or images"}>
              <MenuTrigger asChild>
                <Button icon size="sm" className="composer-control" aria-label="Add attachment">
                  <Icon name="plus" />
                </Button>
              </MenuTrigger>
            </Tooltip>
            <MenuContent align="start" side="top">
              <MenuItem disabled={!modalities.image} onSelect={() => modalities.image && void pickFiles("image")}>
                <Icon name="image" />
                <span className="row-label">Image</span>
                {!modalities.image && <span className="row-meta">Not supported by model</span>}
              </MenuItem>
              <MenuItem onSelect={() => void pickFiles("file")}>
                <Icon name="file" />
                <span className="row-label">{modalities.file ? "PDF or text file" : "Text file"}</span>
              </MenuItem>
            </MenuContent>
          </Menu>
          <ModelMenu />
          <span className="grow" />
          {(promptTokens > 0 || totalInputTokens > 0 || compacting) && Boolean(contextWindow) && (
            <ContextRing
              contextWindow={contextWindow!}
              promptTokens={promptTokens}
              cachedTokens={cachedTokens}
              totalInputTokens={totalInputTokens}
              totalOutputTokens={totalOutputTokens}
              totalReasoningTokens={totalReasoningTokens}
              totalCachedTokens={totalCachedTokens}
              compacting={compacting}
            />
          )}
          <IconButton
            size="sm"
            label={dictation.recording ? "Stop dictation" : "Dictate"}
            side="top"
            className="composer-control composer-mic"
            active={dictation.recording}
            onClick={() => void dictation.toggleDictation()}
          >
            <Icon name="mic" />
          </IconButton>
          {running && (
            <div className="composer-action">
              <IconButton size="sm" label="Stop" side="top" className="composer-stop" onClick={() => void cancel()}>
                <Icon name="stop" />
              </IconButton>
            </div>
          )}
          {(!running || canSend) && (
            <div className="composer-action">
              <IconButton
                size="sm"
                label={running ? "Steer" : "Send"}
                tip={running ? "Steer the running turn" : "Send"}
                side="top"
                variant="primary"
                className="composer-send"
                disabled={!canSend}
                onClick={() => void doSend()}
              >
                <Icon name="arrow-up" />
              </IconButton>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
