import { useCallback, useRef, useState, type WheelEvent } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { getBasename } from "../../lib/utils";
import { revokeAttachmentPreviews } from "../../lib/files";
import { MOTION_FAST, MOTION_HOME_LOWER, MOTION_SMOOTH } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { useConnectorsQuery } from "../../lib/connectors";
import {
  useBootstrapQuery,
  useCurrentWorkspace,
  useThreadsQuery,
  useWorkspaceSelection,
} from "../../lib/projects";
import { Attachment } from "../common/Attachment";
import { FinderLogo } from "../common/BrandIcons";
import { useFileFinder } from "../panel/FileFinder";
import { Button, IconButton } from "../ui/Button";
import { Codicon, type CodiconName } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip } from "../ui/Tooltip";
import { useArtifactsStore } from "../../lib/artifacts";
import { ProjectMenu } from "../projects/ProjectMenu";
import { ContextRing } from "./ContextRing";
import { FileMention, extractPromptFromDoc } from "./MentionNode";
import { ModelMenu } from "./ModelMenu";
import { ThinkingMenu } from "./ThinkingMenu";
import { Suggestions } from "./Suggestions";
import { DockedTasksBar } from "./ComposerPrompts";
import { useComposerAttachments } from "./hooks/useComposerAttachments";
import { useDictation } from "./hooks/useDictation";
import { useSuggestions } from "./hooks/useSuggestions";

const PLACEHOLDER = "Ask Orch… (@ to mention files)";

const STARTERS: { icon?: CodiconName; brand?: "finder"; title: string; prompt: string }[] = [
  {
    brand: "finder",
    title: "Map workspace architecture",
    prompt: "Explore this repository and summarize the main modules, entry points, and data flow.",
  },
  {
    icon: "diff",
    title: "Review recent git changes",
    prompt: "Inspect recent git changes or uncommitted diffs in this workspace and flag any bugs or edge cases.",
  },
  {
    icon: "code",
    title: "Run tests & fix failures",
    prompt: "Run the project's test suite and typechecker, diagnose any issues, and propose minimal fixes.",
  },
  {
    icon: "flame",
    title: "Audit dependencies & build",
    prompt: "Check build configuration, package dependencies, and scripts for redundant setup or potential issues.",
  },
];

export function Composer({ home }: { home: boolean }) {
  const send = useChatStore((s) => s.send);
  const cancel = useChatStore((s) => s.cancel);
  const streaming = useChatStore((s) => s.streaming);
  const selectedModelId = useChatStore((s) => s.selectedModelId);
  const { data: bootstrap } = useBootstrapQuery();
  const models = bootstrap?.models ?? [];
  const selectedModel = models.find((m) => m.id === selectedModelId) ?? models[0] ?? null;
  const usage = useChatStore((s) => s.sessionTokens);
  const omProgress = useChatStore((s) => s.omProgress);
  const { current: currentProject, workspacePath } = useCurrentWorkspace();
  const { data: sessions = [] } = useThreadsQuery(workspacePath);
  const selectSession = useChatStore((s) => s.selectSession);
  const modeId = useChatStore((s) => s.modeId);
  const switchMode = useChatStore((s) => s.switchMode);
  const tasks = useChatStore((s) => s.tasks);
  const { data: connectors = [] } = useConnectorsQuery();
  const connectedCount = connectors.reduce((n, c) => n + (c.connected ? 1 : 0), 0);
  const setFinderOpen = useFileFinder((s) => s.setOpen);
  const openTerminal = useArtifactsStore((s) => s.openTerminal);
  const imagesSupported = selectedModel?.vision ?? false;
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
      useWorkspaceSelection.getState().warmActive();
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

  const prefillPrompt = useCallback(
    (prompt: string) => {
      if (!editor) return;
      editor.commands.setContent(prompt);
      editor.commands.focus("end");
      setHasContent(true);
    },
    [editor]
  );

  const doSend = useCallback(async () => {
    if (!editor) return;
    const text = extractPromptFromDoc(editor.state.doc).trim();
    if (!text && attachments.length === 0) return;
    const pending = attachments;
    const saved = editor.getJSON();
    editor.commands.clearContent();
    setHasContent(false);
    clearAttachments(false);
    setNotice(null);
    suggestions.close();
    if (await send(text, pending)) {
      revokeAttachmentPreviews(pending);
    } else {
      editor.commands.setContent(saved);
      setHasContent(true);
      setAttachments(pending);
    }
  }, [editor, attachments, clearAttachments, suggestions, send, setAttachments]);
  sendRef.current = doSend;

  const canSend = hasContent || attachments.length > 0;
  const latestSession = sessions[0] ?? null;
  const workspaceMeta = [
    currentProject ? (__ORCH_IS_WEB__ ? "Cloud workspace" : "Local workspace") : "Shared scratch",
    sessions.length > 0 ? `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}` : null,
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
      <AnimatePresence initial={false}>
        {tasks.length > 0 && (
          <m.div
            key="docked-tasks"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={MOTION_FAST}
            style={{ overflow: "hidden" }}
          >
            <DockedTasksBar tasks={tasks} />
          </m.div>
        )}
      </AnimatePresence>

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
                  <MenuItem disabled={!imagesSupported} onSelect={() => imagesSupported && void pickFiles(true)}>
                    <Codicon name="file-media" />
                    <span className="row-label">
                      Image
                      <span className="menu-hint">Attach screenshots or mockups</span>
                    </span>
                  </MenuItem>
                  <MenuItem onSelect={() => void pickFiles(false)}>
                    <Codicon name="file-text" />
                    <span className="row-label">
                      File
                      <span className="menu-hint">Attach code, logs, or documents</span>
                    </span>
                  </MenuItem>
                </MenuContent>
              </Menu>

              <ModelMenu />
              <ThinkingMenu />
              <Tooltip content={modeId === "plan" ? "Switch to Build mode (full edits)" : "Switch to Plan mode (read-only)"}>
                <Button
                  size="sm"
                  className="composer-control"
                  aria-label="Agent mode"
                  onClick={() => void switchMode(modeId === "plan" ? "build" : "plan")}
                >
                  <Codicon name={modeId === "plan" ? "list-tree" : "code"} />
                  <span>{modeId === "plan" ? "Plan" : "Build"}</span>
                </Button>
              </Tooltip>
              <span className="grow" />

              {(home ||
                usage.contextTokens > 0 ||
                omProgress?.status === "observing" ||
                omProgress?.status === "reflecting") && (
                <ContextRing
                  contextWindow={selectedModel?.contextWindow}
                  usage={usage}
                  omProgress={omProgress}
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
                {dictation.recording ? <Codicon name="primitive-square" /> : <Codicon name="mic" />}
              </IconButton>

              <AnimatePresence initial={false}>
                {streaming && (
                  <m.div
                    key="composer-stop"
                    initial={{ opacity: 0, scale: 0.85 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={MOTION_FAST}
                    style={{ display: "inline-flex" }}
                  >
                    <IconButton
                      size="sm"
                      label="Stop generating"
                      side="top"
                      className="composer-stop"
                      onClick={cancel}
                    >
                      <Codicon name="primitive-square" />
                    </IconButton>
                  </m.div>
                )}
              </AnimatePresence>

              <AnimatePresence initial={false}>
                {(!streaming || canSend) && (
                  <m.div
                    key="composer-send"
                    initial={{ opacity: 0, scale: 0.85 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={MOTION_FAST}
                    style={{ display: "inline-flex" }}
                  >
                    <IconButton
                      size="sm"
                      label={streaming ? "Queue follow-up" : "Send"}
                      tip={streaming ? "Queue follow-up" : "Send"}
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

  return (
    <div className={home ? "dock-inner home-stage" : "dock-inner"}>
      {home && (
        <m.div
          className="home-hero"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={MOTION_SMOOTH}
        >
          <img src="/icon.png" alt="Orch" className="home-logo" />
          <h1 className="home-title">
            {currentProject ? `Build in ${currentProject.name}` : "What would you like to build?"}
          </h1>
          <div className="home-context">
            <ProjectMenu />
            <span className="home-meta">{workspaceMeta}</span>
          </div>
        </m.div>
      )}

      {composerEl}

      {home && (
        <m.div
          className="home-lower"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={MOTION_HOME_LOWER}
        >
          <div className="home-prompts" role="group" aria-label="Suggested prompts">
            {STARTERS.map((starter) => (
              <button
                key={starter.title}
                type="button"
                className="prompt-row"
                onClick={() => prefillPrompt(starter.prompt)}
              >
                <span className="prompt-icon">
                  {starter.brand === "finder" ? (
                    <FinderLogo />
                  ) : starter.icon ? (
                    <Codicon name={starter.icon} />
                  ) : null}
                </span>
                <span className="prompt-title truncate">{starter.title}</span>
                <Codicon name="chevron-right" className="prompt-arrow" />
              </button>
            ))}
          </div>

          <div className="home-quickbar">
            <div className="home-quick-actions">
              <button type="button" className="home-action-link" onClick={() => setFinderOpen(true)}>
                <FinderLogo />
                <span>Browse files</span>
              </button>
              <span className="home-dot" aria-hidden="true">·</span>
              <button type="button" className="home-action-link" onClick={openTerminal}>
                <Codicon name="terminal" />
                <span>Open terminal</span>
              </button>
            </div>

            {latestSession && (
              <button
                type="button"
                className="home-resume"
                title={latestSession.title || "Resume latest conversation"}
                onClick={() => void selectSession(latestSession.id, latestSession.state === "active")}
              >
                <span className="home-resume-label">Resume</span>
                <span className="home-resume-title truncate">{latestSession.title || "Recent session"}</span>
                <Codicon name="chevron-right" />
              </button>
            )}
          </div>
        </m.div>
      )}
    </div>
  );
}
