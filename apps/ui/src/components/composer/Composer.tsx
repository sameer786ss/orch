import { useCallback, useLayoutEffect, useRef, useState, type WheelEvent } from "react";
import { basenameOfPath } from "@orch/protocol";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { useArtifactsStore } from "../../lib/artifacts";
import { useConnectorsQuery } from "../../lib/connectors";
import { attachmentsToInputDtos, revokeAttachmentPreviews } from "../../lib/files";
import { MOTION_FAST } from "../../lib/motion";
import { isRunActive, useChatStore, useSelectedModel } from "../../lib/store";
import {
  useCurrentWorkspace,
  warmWorkspace,
} from "../../lib/workspaces";
import { Attachment } from "../common/Attachment";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip } from "../ui/Tooltip";
import { ContextRing } from "./ContextRing";
import { InteractionDock } from "./InteractionDock";
import { extractPromptFromDoc, FileMention } from "./MentionNode";
import { ModelMenu } from "./ModelMenu";
import { StatusDock } from "./StatusDock";
import { Suggestions } from "./Suggestions";
import { ThinkingMenu } from "./ThinkingMenu";
import { WorkspacePicker } from "./WorkspacePicker";
import { useComposerAttachments } from "./hooks/useComposerAttachments";
import { useDictation } from "./hooks/useDictation";
import { useSuggestions } from "./hooks/useSuggestions";

const PLACEHOLDER = "Ask Orch… (@ to mention files)";

export function Composer({ home }: { home: boolean }) {
  const send = useChatStore((s) => s.send);
  const cancel = useChatStore((s) => s.cancel);
  const activeRun = useChatStore((s) => s.activeRun);
  const running = isRunActive(activeRun);
  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const taskStatus = useChatStore((s) => s.taskStatus);
  const pendingInteractions = useChatStore((s) => s.pendingInteractions);
  const promptTokens = useChatStore((s) => s.promptTokens);
  const eventContextWindow = useChatStore((s) => s.contextWindow);
  const compacting = useChatStore((s) => s.compacting);

  const { selectedModel } = useSelectedModel();

  const { workspacePath } = useCurrentWorkspace();
  const { data: connectors = [] } = useConnectorsQuery();
  const connectedCount = connectors.reduce((n, c) => n + (c.connected ? 1 : 0), 0);
  const imagesSupported = selectedModel?.vision ?? false;
  const [notice, setNotice] = useState<string | null>(null);
  const [hasContent, setHasContent] = useState(false);

  const { attachments, setAttachments, removeAttachment, clearAttachments, pickFiles } =
    useComposerAttachments({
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
  const live = useRef({ suggestions, dictation, workspacePath });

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
      void warmWorkspace(live.current.workspacePath);
    },
  });

  const insertMention = useCallback(
    (path: string) => {
      if (!editor) return;
      const range = suggestions.tokenRangeRef.current;
      const chain = editor.chain().focus();
      if (range) chain.deleteRange(range);
      chain
        .insertContent([
          { type: "mention", attrs: { id: path, label: basenameOfPath(path) || path } },
          { type: "text", text: " " },
        ])
        .run();
      suggestions.close();
    },
    [editor, suggestions],
  );

  const doSend = useCallback(async () => {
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
  }, [editor, attachments, clearAttachments, suggestions, send, setAttachments]);

  useLayoutEffect(() => {
    live.current = { suggestions, dictation, workspacePath };
    editorRef.current = editor;
    insertRef.current = insertMention;
    sendRef.current = doSend;
  });

  const canSend = hasContent || attachments.length > 0;
  const contextWindow = eventContextWindow || selectedModel?.contextWindow;
  const workspaceMeta = [
    __ORCH_IS_WEB__ ? "Cloud sandbox" : "Local workspace",
    connectedCount > 0 ? `${connectedCount} ${connectedCount === 1 ? "integration" : "integrations"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const composerEl = (
    <div
      ref={rootRef}
      className="composer"
      data-recording={dictation.recording || undefined}
    >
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

      <AnimatePresence initial={false}>
        {attachments.length > 0 && (
          <m.div
            key="attachments"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={MOTION_FAST}
            className="composer-files"
            onWheel={(e: WheelEvent<HTMLDivElement>) => {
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
          </m.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {notice && (
          <m.div
            key="notice"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={MOTION_FAST}
            className="composer-notice"
            role="status"
          >
            {notice}
          </m.div>
        )}
      </AnimatePresence>

      <EditorContent editor={editor} />

      <div className="composer-row">
        <Menu>
          <Tooltip content="Attach files or images">
            <MenuTrigger asChild>
              <Button icon size="sm" className="composer-control" aria-label="Add attachment">
                <Codicon name="add" />
              </Button>
            </MenuTrigger>
          </Tooltip>
          <MenuContent align="start" side="top">
            <MenuItem
              disabled={!imagesSupported}
              onSelect={() => imagesSupported && void pickFiles(true)}
            >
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

        {(promptTokens > 0 || compacting) && Boolean(contextWindow) && (
          <ContextRing
            contextWindow={contextWindow!}
            promptTokens={promptTokens}
            compacting={compacting}
          />
        )}

        <IconButton
          size="sm"
          label={dictation.recording ? "Stop dictation" : "Voice dictation"}
          side="top"
          className="composer-control composer-mic"
          active={dictation.recording}
          onClick={() => void dictation.toggleDictation()}
        >
          <Codicon name="mic" />
        </IconButton>

        <AnimatePresence initial={false}>
          {running && (
            <m.div
              key="composer-stop"
              className="composer-action"
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              transition={MOTION_FAST}
            >
              <IconButton
                size="sm"
                label="Stop generating"
                side="top"
                className="composer-stop"
                onClick={() => void cancel()}
              >
                <Codicon name="primitive-square" />
              </IconButton>
            </m.div>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {(!running || canSend) && (
            <m.div
              key="composer-send"
              className="composer-action"
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              transition={MOTION_FAST}
            >
              <IconButton
                size="sm"
                label={running ? "Steer agent" : "Send"}
                tip={running ? "Steer running turn" : "Send"}
                side="top"
                variant="primary"
                className="composer-send"
                disabled={!canSend}
                onClick={() => void doSend()}
              >
                <Codicon name="arrow-up" />
              </IconButton>
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );

  const hasStatus = Boolean(taskStatus && taskStatus.steps.length > 0);
  const hasInteractions = pendingInteractions.length > 0;

  return (
    <div className="dock-inner composer-stack">
      <AnimatePresence initial={false}>
        {(hasStatus || hasInteractions) && (
          <m.div
            key="composer-top-dock"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={MOTION_FAST}
            className="composer-top-dock"
          >
            {hasStatus && <StatusDock key={currentThreadId ?? "new"} status={taskStatus!} />}
            {hasInteractions && <InteractionDock interactions={pendingInteractions} />}
          </m.div>
        )}
      </AnimatePresence>

      {composerEl}

      {home && (
        <div className="composer-subbar">
          <WorkspacePicker />
          {workspaceMeta && <span className="composer-meta truncate">{workspaceMeta}</span>}
        </div>
      )}
    </div>
  );
}
