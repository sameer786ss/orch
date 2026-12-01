import { useEffect, useState } from "react";
import { create } from "zustand";
import { LuCloud, LuFolder, LuFolderOpen, LuFolderPlus } from "react-icons/lu";
import { IS_WEB, platform } from "../../lib/platform";
import { useWorkspaceStore } from "../../lib/workspace";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

export type ProjectDialogMode = "mode" | "local" | "cloud";

export const useNewProjectDialog = create<{
  open: boolean;
  mode: ProjectDialogMode;
  setOpen: (open: boolean, mode?: ProjectDialogMode) => void;
}>((set) => ({
  open: false,
  mode: "mode",
  setOpen: (open, mode) =>
    set((prev) => ({
      open,
      mode: mode ?? (open ? prev.mode : "mode"),
    })),
}));

function ModeChooser({ onSelect }: { onSelect: (mode: "local" | "cloud") => void }) {
  return (
    <div className="mode-grid">
      <button type="button" className="card" onClick={() => onSelect("local")}>
        <LuFolderOpen />
        <strong>Local project</strong>
        <span className="card-text">Open or create a folder on this computer</span>
      </button>
      <button type="button" className="card" onClick={() => onSelect("cloud")}>
        <LuCloud />
        <strong>Cloud project</strong>
        <span className="card-text">Create a workspace folder in an E2B cloud sandbox</span>
      </button>
    </div>
  );
}

function LocalView({ onDone }: { onDone: () => void }) {
  const pickAndOpen = useWorkspaceStore((s) => s.pickAndOpen);
  const createLocalFolder = useWorkspaceStore((s) => s.createLocalFolder);
  const busy = useWorkspaceStore((s) => s.busy);
  const workspaceError = useWorkspaceStore((s) => s.error);
  const dismissError = useWorkspaceStore((s) => s.dismissError);
  const [tab, setTab] = useState<"open" | "create">("open");
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState("");
  const [initGit, setInitGit] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);

  const chooseParent = async () => {
    const selected = await platform.pickDirectory();
    if (selected) {
      setParentDir(selected);
      setLocalError(null);
    }
  };

  const handleOpenExisting = async () => {
    dismissError();
    if (await pickAndOpen()) onDone();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanParent = parentDir.trim();
    const cleanName = folderName.trim();
    if (!cleanParent) {
      setLocalError("Choose a parent location first.");
      return;
    }
    if (!cleanName) {
      setLocalError("Enter a folder name.");
      return;
    }
    setLocalError(null);
    dismissError();
    if (await createLocalFolder(cleanParent, cleanName, initGit)) {
      onDone();
    }
  };

  const shownError = localError || workspaceError;

  return (
    <>
      <div className="dialog-bar">
        <div className="segmented" role="tablist">
          <button
            type="button"
            role="tab"
            className="seg-btn"
            data-active={tab === "open"}
            onClick={() => setTab("open")}
          >
            <LuFolder />
            <span>Open folder</span>
          </button>
          <button
            type="button"
            role="tab"
            className="seg-btn"
            data-active={tab === "create"}
            onClick={() => setTab("create")}
          >
            <LuFolderPlus />
            <span>Create folder</span>
          </button>
        </div>
      </div>

      {tab === "open" ? (
        <div className="connect">
          <LuFolderOpen />
          <p>Select an existing project directory on this computer.</p>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => void handleOpenExisting()}>
            {busy && <span className="spinner" />}
            <span>Choose folder…</span>
          </Button>
          {shownError && <div className="alert">{shownError}</div>}
        </div>
      ) : (
        <form className="form-stack" onSubmit={(e) => void handleCreate(e)}>
          {shownError && <div className="alert">{shownError}</div>}
          <label className="form-field">
            <span className="form-label">Location</span>
            <div className="form-path">
              <input
                className="field"
                value={parentDir}
                readOnly
                placeholder="Choose parent directory"
                onClick={() => void chooseParent()}
              />
              <Button variant="subtle" size="lg" disabled={busy} onClick={() => void chooseParent()}>
                Browse…
              </Button>
            </div>
          </label>
          <label className="form-field">
            <span className="form-label">Folder name</span>
            <input
              className="field"
              value={folderName}
              onChange={(e) => {
                setFolderName(e.target.value);
                setLocalError(null);
              }}
              placeholder="my-project"
              spellCheck={false}
              autoFocus
            />
          </label>
          <label className="form-check">
            <input
              type="checkbox"
              checked={initGit}
              onChange={(e) => setInitGit(e.target.checked)}
            />
            <span>Initialize Git repository</span>
          </label>
          <div className="form-actions">
            <Button type="submit" variant="primary" size="lg" disabled={busy || !parentDir || !folderName.trim()}>
              {busy && <span className="spinner" />}
              <span>Create &amp; open</span>
            </Button>
          </div>
        </form>
      )}
    </>
  );
}

function CloudView({ onDone }: { onDone: () => void }) {
  const createCloudProject = useWorkspaceStore((s) => s.createCloudProject);
  const busy = useWorkspaceStore((s) => s.busy);
  const workspaceError = useWorkspaceStore((s) => s.error);
  const dismissError = useWorkspaceStore((s) => s.dismissError);

  const [name, setName] = useState("");
  const [folderPath, setFolderPath] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setLocalError("Enter a project name.");
      return;
    }
    setLocalError(null);
    dismissError();
    if (await createCloudProject(cleanName, folderPath.trim() || null, repoUrl.trim() || null)) {
      onDone();
    }
  };

  const shownError = localError || workspaceError;

  return (
    <form className="form-stack" onSubmit={(e) => void handleCreate(e)}>
      {shownError && <div className="alert">{shownError}</div>}
      <label className="form-field">
        <span className="form-label">Project name</span>
        <input
          className="field"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setLocalError(null);
          }}
          placeholder="my-project"
          spellCheck={false}
          autoFocus
        />
      </label>
      <label className="form-field">
        <span className="form-label">Workspace folder path (optional)</span>
        <input
          className="field"
          value={folderPath}
          onChange={(e) => setFolderPath(e.target.value)}
          placeholder="Defaults to /home/user/workspace/<project-name>"
          spellCheck={false}
        />
      </label>
      <label className="form-field">
        <span className="form-label">Git repository URL to clone (optional)</span>
        <input
          className="field"
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
          placeholder="https://github.com/owner/repo.git"
          spellCheck={false}
        />
      </label>
      <div className="form-actions">
        <Button type="submit" variant="primary" size="lg" disabled={busy || !name.trim()}>
          {busy && <span className="spinner" />}
          <span>Create &amp; open</span>
        </Button>
      </div>
    </form>
  );
}

export function NewProjectDialog() {
  const open = useNewProjectDialog((s) => s.open);
  const rawMode = useNewProjectDialog((s) => s.mode);
  const mode: ProjectDialogMode = IS_WEB ? "cloud" : rawMode;
  const setOpen = useNewProjectDialog((s) => s.setOpen);
  const dismissWorkspaceError = useWorkspaceStore((s) => s.dismissError);

  useEffect(() => {
    if (open) {
      dismissWorkspaceError();
    }
  }, [open, dismissWorkspaceError]);

  const title =
    mode === "mode"
      ? "New project"
      : mode === "local"
        ? "Local project"
        : "Cloud project";

  return (
    <Dialog open={open} onOpenChange={(next) => setOpen(next)} title={title}>
      {!IS_WEB && mode !== "mode" && (
        <div className="dialog-bar">
          <div className="segmented">
            <button
              type="button"
              className="seg-btn"
              data-active={mode === "local"}
              onClick={() => setOpen(true, "local")}
            >
              <LuFolder />
              <span>Local</span>
            </button>
            <button
              type="button"
              className="seg-btn"
              data-active={mode === "cloud"}
              onClick={() => setOpen(true, "cloud")}
            >
              <LuCloud />
              <span>Cloud</span>
            </button>
          </div>
        </div>
      )}
      {mode === "mode" && <ModeChooser onSelect={(selected) => setOpen(true, selected)} />}
      {mode === "local" && <LocalView onDone={() => setOpen(false)} />}
      {mode === "cloud" && <CloudView onDone={() => setOpen(false)} />}
    </Dialog>
  );
}

