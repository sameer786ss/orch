import { useState, type FormEvent } from "react";
import { DEFAULT_WORKSPACE_LABEL } from "@orch/protocol";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { create } from "zustand";
import { errorMessage } from "../../lib/transport";
import { createCloudWorkspace, isDefaultWorkspace, pickAndOpenLocalWorkspace, selectWorkspace, useCurrentWorkspace } from "../../lib/workspaces";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../ui/Menu";

export const useCloudDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export async function openLocalFolder(onError: (message: string) => void) {
  try {
    await pickAndOpenLocalWorkspace();
  } catch (e) {
    onError(errorMessage(e));
  }
}

export function CloudWorkspaceDialog() {
  const open = useCloudDialog((s) => s.open);
  const setOpen = useCloudDialog((s) => s.setOpen);
  const [label, setLabel] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [initGit, setInitGit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const close = (next: boolean) => {
    setOpen(next);
    if (next) return;
    setLabel("");
    setRepoUrl("");
    setInitGit(false);
    setErr(null);
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await createCloudWorkspace({ label: label.trim(), repoUrl: repoUrl.trim() || undefined, initGit });
      close(false);
    } catch (error) {
      setErr(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close} title="New cloud workspace" subtitle="Each cloud workspace runs in its own sandbox.">
      <form onSubmit={(e) => void create(e)}>
        <div className="dialog-body">
          <label className="form-field">
            <span className="form-label">Workspace name</span>
            <input type="text" className="field" placeholder="e.g. backend-api" value={label} onChange={(e) => setLabel(e.target.value)} autoFocus required />
          </label>
          <label className="form-field">
            <span className="form-label">Git repository URL (optional)</span>
            <input type="url" className="field" placeholder="https://github.com/org/repo" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} />
          </label>
          {!repoUrl.trim() && (
            <label className="form-check">
              <CheckboxPrimitive.Root className="checkbox" checked={initGit} onCheckedChange={(v) => setInitGit(v === true)}>
                <CheckboxPrimitive.Indicator className="checkbox-indicator">
                  <Icon name="check" />
                </CheckboxPrimitive.Indicator>
              </CheckboxPrimitive.Root>
              <span>Initialize an empty Git repository</span>
            </label>
          )}
          {err && <Alert message={err} />}
        </div>
        <div className="dialog-foot">
          <Button type="button" size="sm" variant="ghost" onClick={() => close(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={busy || !label.trim()}>
            {busy ? "Creating…" : "Create workspace"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function WorkspacePicker() {
  const { workspaces, workspacePath, label, isDefault } = useCurrentWorkspace();
  const openCloud = useCloudDialog((s) => s.setOpen);
  const [err, setErr] = useState<string | null>(null);
  const others = workspaces.filter((w) => w.workspaceUri && !isDefaultWorkspace(w.workspaceUri));
  const icon = __ORCH_IS_WEB__ ? "cloud" : "folder";

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button size="sm" className="composer-control ws-picker-btn">
            <Icon name={icon} />
            <span className="truncate">{isDefault ? DEFAULT_WORKSPACE_LABEL : label}</span>
            <Icon name="chev-d" className="chevron" />
          </Button>
        </MenuTrigger>
        <MenuContent align="start" side="bottom">
          <div className="menu-label">{__ORCH_IS_WEB__ ? "Cloud workspaces" : "Workspaces"}</div>
          <MenuItem selected={isDefault} onSelect={() => void selectWorkspace(null)}>
            <Icon name="folder" />
            <span className="row-label">{DEFAULT_WORKSPACE_LABEL}</span>
          </MenuItem>
          {others.map((ws) => (
            <MenuItem key={ws.workspaceUri} title={ws.repoUrl || ws.workspaceUri} selected={ws.workspaceUri === workspacePath} onSelect={() => void selectWorkspace(ws)}>
              <Icon name={icon} />
              <span className="row-label">{ws.label}</span>
            </MenuItem>
          ))}
          <MenuSeparator />
          {__ORCH_IS_WEB__ ? (
            <MenuItem onSelect={() => openCloud(true)}>
              <Icon name="plus" />
              <span className="row-label">New cloud workspace…</span>
            </MenuItem>
          ) : (
            <MenuItem onSelect={() => void openLocalFolder(setErr)}>
              <Icon name="folder-open" />
              <span className="row-label">Open local folder…</span>
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      {err && <Alert message={err} onDismiss={() => setErr(null)} />}
    </>
  );
}
