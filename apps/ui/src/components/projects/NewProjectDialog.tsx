import { useEffect, useState } from "react";
import { create } from "zustand";
import { Checkbox as CheckboxPrimitive, Label as LabelPrimitive, Tabs as TabsPrimitive } from "radix-ui";
import { IS_WEB } from "../../lib/env";
import { native } from "../../lib/native";
import { useWorkspaceStore } from "../../lib/workspaces";
import { DesktopPcLogo, FinderLogo } from "../common/BrandIcons";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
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
      <button type="button" className="card mode-card" onClick={() => onSelect("local")}>
        <span className="card-icon">
          <DesktopPcLogo />
        </span>
        <strong>Local project</strong>
        <span className="card-text">Open or create a repository folder directly on this computer.</span>
      </button>
      <button type="button" className="card mode-card" onClick={() => onSelect("cloud")}>
        <span className="card-icon">
          <Codicon name="cloud" />
        </span>
        <strong>Cloud project</strong>
        <span className="card-text">Spin up an isolated cloud workspace with terminal and git sync.</span>
      </button>
    </div>
  );
}

function LocalView({ onDone }: { onDone: () => void }) {
  const pickAndOpen = useWorkspaceStore((s) => s.pickAndOpenLocal);
  const createLocalFolder = useWorkspaceStore((s) => s.createLocal);
  const busy = useWorkspaceStore((s) => s.busy);
  const workspaceError = useWorkspaceStore((s) => s.error);
  const dismissError = useWorkspaceStore((s) => s.dismissError);
  const [tab, setTab] = useState<"open" | "create">("open");
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState("");
  const [initGit, setInitGit] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);

  const chooseParent = async () => {
    const selected = await native.pickDirectory();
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
    <TabsPrimitive.Root value={tab} onValueChange={(v) => setTab(v as "open" | "create")}>
      <div className="dialog-bar">
        <TabsPrimitive.List className="segmented" aria-label="Local project mode">
          <TabsPrimitive.Trigger value="open" className="seg-btn" data-active={tab === "open"}>
            <Codicon name="folder" />
            <span>Open folder</span>
          </TabsPrimitive.Trigger>
          <TabsPrimitive.Trigger value="create" className="seg-btn" data-active={tab === "create"}>
            <Codicon name="new-folder" />
            <span>Create folder</span>
          </TabsPrimitive.Trigger>
        </TabsPrimitive.List>
      </div>

      {tab === "open" ? (
        <div className="connect">
          <span className="card-icon">
            <FinderLogo />
          </span>
          <p>Select an existing project directory on this computer.</p>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => void handleOpenExisting()}>
            {busy && <span className="spinner" />}
            <span>Choose folder…</span>
          </Button>
          {shownError && <div className="alert">{shownError}</div>}
        </div>
      ) : (
        <form onSubmit={(e) => void handleCreate(e)}>
          <div className="form-stack">
            {shownError && <div className="alert">{shownError}</div>}
            <LabelPrimitive.Root className="form-field">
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
            </LabelPrimitive.Root>
            <LabelPrimitive.Root className="form-field">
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
            </LabelPrimitive.Root>
            <LabelPrimitive.Root className="form-check">
              <CheckboxPrimitive.Root
                className="checkbox"
                checked={initGit}
                onCheckedChange={(checked) => setInitGit(checked === true)}
              >
                <CheckboxPrimitive.Indicator className="checkbox-indicator">
                  <Codicon name="check" />
                </CheckboxPrimitive.Indicator>
              </CheckboxPrimitive.Root>
              <span>Initialize Git repository</span>
            </LabelPrimitive.Root>
          </div>
          <div className="dialog-foot">
            <Button variant="subtle" onClick={onDone} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !parentDir || !folderName.trim()}>
              {busy && <span className="spinner" />}
              <span>Create &amp; open</span>
            </Button>
          </div>
        </form>
      )}
    </TabsPrimitive.Root>
  );
}

function CloudView({ onDone }: { onDone: () => void }) {
  const createCloudProject = useWorkspaceStore((s) => s.createCloud);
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
    <form onSubmit={(e) => void handleCreate(e)}>
      <div className="form-stack">
        {shownError && <div className="alert">{shownError}</div>}
        <LabelPrimitive.Root className="form-field">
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
        </LabelPrimitive.Root>
        <LabelPrimitive.Root className="form-field">
          <span className="form-label">Workspace folder path (optional)</span>
          <input
            className="field"
            value={folderPath}
            onChange={(e) => setFolderPath(e.target.value)}
            placeholder="cloud://my-project"
            spellCheck={false}
          />
        </LabelPrimitive.Root>
        <LabelPrimitive.Root className="form-field">
          <span className="form-label">Git repository URL to clone (optional)</span>
          <input
            className="field"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="https://github.com/owner/repo.git"
            spellCheck={false}
          />
        </LabelPrimitive.Root>
      </div>
      <div className="dialog-foot">
        <Button variant="subtle" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
          {busy && <span className="spinner" />}
          <span>Create workspace</span>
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
        : "New cloud workspace";
  const subtitle =
    mode === "mode"
      ? "Choose where your project files and terminal should live."
      : mode === "local"
        ? "Connect a local directory from this machine."
        : "Provision a workspace synced across sessions and devices.";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => setOpen(next)}
      title={title}
      subtitle={subtitle}
      iconNode={mode === "local" ? <DesktopPcLogo /> : undefined}
      icon={mode === "local" ? undefined : "cloud"}
    >
      {!IS_WEB && mode !== "mode" && (
        <TabsPrimitive.Root value={mode} onValueChange={(v) => setOpen(true, v as "local" | "cloud")}>
          <div className="dialog-bar">
            <TabsPrimitive.List className="segmented" aria-label="Project environment">
              <TabsPrimitive.Trigger value="local" className="seg-btn" data-active={mode === "local"}>
                <Codicon name="folder" />
                <span>Local</span>
              </TabsPrimitive.Trigger>
              <TabsPrimitive.Trigger value="cloud" className="seg-btn" data-active={mode === "cloud"}>
                <Codicon name="cloud" />
                <span>Cloud</span>
              </TabsPrimitive.Trigger>
            </TabsPrimitive.List>
          </div>
        </TabsPrimitive.Root>
      )}
      {mode === "mode" && <ModeChooser onSelect={(selected) => setOpen(true, selected)} />}
      {mode === "local" && <LocalView onDone={() => setOpen(false)} />}
      {mode === "cloud" && <CloudView onDone={() => setOpen(false)} />}
    </Dialog>
  );
}
