import { useEffect, useState } from "react";
import { create } from "zustand";
import { Checkbox as CheckboxPrimitive, Label as LabelPrimitive, Tabs as TabsPrimitive } from "radix-ui";
import { runtime } from "../../lib/runtime";
import { useWorkspaceSelection } from "../../lib/projects";
import { DesktopPcLogo, FinderLogo } from "../common/BrandIcons";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Dialog } from "../ui/Dialog";

export const useNewProjectDialog = create<{
  open: boolean;
  setOpen: (open: boolean) => void;
}>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

function LocalView({ onDone }: { onDone: () => void }) {
  const pickAndOpen = useWorkspaceSelection((s) => s.pickAndOpenLocal);
  const createLocalFolder = useWorkspaceSelection((s) => s.createLocal);
  const busy = useWorkspaceSelection((s) => s.busy);
  const workspaceError = useWorkspaceSelection((s) => s.error);
  const dismissError = useWorkspaceSelection((s) => s.dismissError);
  const [tab, setTab] = useState<"open" | "create">("open");
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState("");
  const [initGit, setInitGit] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);

  const chooseParent = async () => {
    const selected = await runtime.pickDirectory();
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
  const createCloudProject = useWorkspaceSelection((s) => s.createCloud);
  const busy = useWorkspaceSelection((s) => s.busy);
  const workspaceError = useWorkspaceSelection((s) => s.error);
  const dismissError = useWorkspaceSelection((s) => s.dismissError);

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
  const setOpen = useNewProjectDialog((s) => s.setOpen);
  const dismissWorkspaceError = useWorkspaceSelection((s) => s.dismissError);

  useEffect(() => {
    if (open) {
      dismissWorkspaceError();
    }
  }, [open, dismissWorkspaceError]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => setOpen(next)}
      title={__ORCH_IS_WEB__ ? "New cloud workspace" : "Local project"}
      subtitle={
        __ORCH_IS_WEB__
          ? "Provision a workspace synced across sessions and devices."
          : "Connect a local directory from this machine."
      }
      iconNode={__ORCH_IS_WEB__ ? undefined : <DesktopPcLogo />}
      icon={__ORCH_IS_WEB__ ? "cloud" : undefined}
    >
      {__ORCH_IS_WEB__ ? (
        <CloudView onDone={() => setOpen(false)} />
      ) : (
        <LocalView onDone={() => setOpen(false)} />
      )}
    </Dialog>
  );
}
