import { useState, type FormEvent } from "react";
import { DEFAULT_WORKSPACE_LABEL } from "@orch/protocol";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { errorMessage } from "../../lib/transport";
import {
  createCloudWorkspace,
  isDefaultWorkspace,
  pickAndOpenLocalWorkspace,
  selectWorkspace,
  useCurrentWorkspace,
} from "../../lib/workspaces";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Dialog } from "../ui/Dialog";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../ui/Menu";

export function WorkspacePicker() {
  const { workspaces, workspacePath, label, isDefault } = useCurrentWorkspace();
  const [cloudOpen, setCloudOpen] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [initGit, setInitGit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const nonDefaultWorkspaces = workspaces.filter(
    (w) => w.workspaceUri && !isDefaultWorkspace(w.workspaceUri),
  );

  const resetDialog = () => {
    setNewLabel("");
    setRepoUrl("");
    setInitGit(false);
    setErr(null);
  };

  const handlePickLocal = async () => {
    setBusy(true);
    setErr(null);
    try {
      await pickAndOpenLocalWorkspace();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCloud = async (e: FormEvent) => {
    e.preventDefault();
    if (!newLabel.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await createCloudWorkspace({
        label: newLabel.trim(),
        repoUrl: repoUrl.trim() || undefined,
        initGit,
      });
      setCloudOpen(false);
      setNewLabel("");
      setRepoUrl("");
      setInitGit(false);
    } catch (error) {
      setErr(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button size="sm" variant="subtle" className="ws-picker-btn" disabled={busy}>
            <Codicon name={isDefault ? "folder" : "folder-opened"} />
            <span className="truncate">{isDefault ? DEFAULT_WORKSPACE_LABEL : label}</span>
            <Codicon name="chevron-down" className="chevron" />
          </Button>
        </MenuTrigger>
        <MenuContent align="center" side="bottom">
          <MenuLabel>Active workspace</MenuLabel>
          <MenuItem selected={isDefault} onSelect={() => void selectWorkspace(null)}>
            <Codicon name="folder" />
            <span className="row-label">
              {DEFAULT_WORKSPACE_LABEL}
              <span className="menu-hint">
                {__ORCH_IS_WEB__ ? "/home/user/workspace" : "App default workspace"}
              </span>
            </span>
          </MenuItem>
          {nonDefaultWorkspaces.map((ws) => (
            <MenuItem
              key={ws.workspaceUri}
              selected={ws.workspaceUri === workspacePath}
              onSelect={() => void selectWorkspace(ws)}
            >
              <Codicon name="folder-opened" />
              <span className="row-label">
                {ws.label}
                <span className="menu-hint truncate">{ws.repoUrl || ws.workspaceUri}</span>
              </span>
            </MenuItem>
          ))}
          <MenuSeparator />
          {!__ORCH_IS_WEB__ ? (
            <MenuItem onSelect={() => void handlePickLocal()}>
              <Codicon name="folder-opened" />
              <span className="row-label">Choose local folder…</span>
            </MenuItem>
          ) : (
            <MenuItem onSelect={() => setCloudOpen(true)}>
              <Codicon name="add" />
              <span className="row-label">New cloud workspace…</span>
            </MenuItem>
          )}
        </MenuContent>
      </Menu>

      <Dialog
        open={cloudOpen}
        onOpenChange={(next) => {
          setCloudOpen(next);
          if (!next) resetDialog();
        }}
        title="New cloud workspace"
      >
        <form onSubmit={(e) => void handleCreateCloud(e)}>
          <div className="form-stack">
            <label className="form-field">
              <span className="form-label">Workspace name</span>
              <input
                type="text"
                className="field"
                placeholder="e.g. backend-api"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                autoFocus
                required
              />
            </label>
            <label className="form-field">
              <span className="form-label">Git repository URL (optional)</span>
              <input
                type="url"
                className="field"
                placeholder="https://github.com/org/repo"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
            </label>
            {!repoUrl.trim() && (
              <label className="form-check">
                <CheckboxPrimitive.Root
                  className="checkbox"
                  checked={initGit}
                  onCheckedChange={(v) => setInitGit(v === true)}
                >
                  <CheckboxPrimitive.Indicator className="checkbox-indicator">
                    <Codicon name="check" />
                  </CheckboxPrimitive.Indicator>
                </CheckboxPrimitive.Root>
                <span>Initialize empty Git repository</span>
              </label>
            )}
            {err && <Alert message={err} />}
          </div>
          <div className="dialog-foot">
            <Button type="button" variant="subtle" onClick={() => setCloudOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !newLabel.trim()}>
              {busy ? "Creating…" : "Create workspace"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
