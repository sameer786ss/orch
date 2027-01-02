import { useState, useTransition, type FormEvent } from "react";
import { getClientConstants } from "@orch/api-client/core";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { runtime } from "../../lib/runtime";
import { errorMessage, isCloudWorkspaceUri } from "../../lib/transport";
import {
  createCloudWorkspace,
  defaultWorkspaceLabelFor,
  isDefaultWorkspace,
  openLocalFolder,
  selectWorkspace,
  useCurrentWorkspace,
} from "../../lib/workspaces";
import { useCloudDialog } from "../shell/shellStore";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../ui/Menu";

export function CloudWorkspaceDialog() {
  const open = useCloudDialog((s) => s.open);
  const setOpen = useCloudDialog((s) => s.setOpen);
  const [label, setLabel] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [initGit, setInitGit] = useState(false);
  const [busy, startCreate] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const close = (next: boolean) => {
    setOpen(next);
    if (next) return;
    setLabel("");
    setRepoUrl("");
    setInitGit(false);
    setErr(null);
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel || busy) return;
    setErr(null);
    startCreate(async () => {
      try {
        await createCloudWorkspace({ label: trimmedLabel, repoUrl: repoUrl.trim() || undefined, initGit });
        close(false);
      } catch (error) {
        setErr(errorMessage(error));
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={close} title="New cloud workspace" subtitle="Each cloud workspace runs in its own sandbox.">
      <form onSubmit={create}>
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
  const { workspaces, workspacePath, label } = useCurrentWorkspace();
  const openCloud = useCloudDialog((s) => s.setOpen);
  const [err, setErr] = useState<string | null>(null);
  const c = getClientConstants();
  const supportsLocal = runtime.supportsLocal;
  const others = workspaces.filter((w) => w.workspaceUri && !isDefaultWorkspace(w.workspaceUri));
  const localOthers = others.filter((w) => !isCloudWorkspaceUri(w.workspaceUri));
  const cloudOthers = others.filter((w) => isCloudWorkspaceUri(w.workspaceUri));
  const activeIsCloud = isCloudWorkspaceUri(workspacePath);

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button size="sm" className="composer-control ws-picker-btn">
            <Icon name={activeIsCloud ? "cloud" : "folder"} />
            <span className="truncate">{label}</span>
            <Icon name="chev-d" className="chevron" />
          </Button>
        </MenuTrigger>
        <MenuContent align="start" side="bottom">
          {supportsLocal && (
            <>
              <div className="menu-label">Local workspaces</div>
              <MenuItem
                selected={workspacePath === c.localDefaultWorkspace}
                onSelect={() => void selectWorkspace({ workspaceUri: c.localDefaultWorkspace })}
              >
                <Icon name="folder" />
                <span className="row-label">{defaultWorkspaceLabelFor(c.localDefaultWorkspace)}</span>
              </MenuItem>
              {localOthers.map((ws) => (
                <MenuItem
                  key={ws.workspaceUri}
                  title={ws.workspaceUri}
                  selected={ws.workspaceUri === workspacePath}
                  onSelect={() => void selectWorkspace(ws)}
                >
                  <Icon name="folder" />
                  <span className="row-label">{ws.label}</span>
                </MenuItem>
              ))}
              <MenuItem onSelect={() => void openLocalFolder(setErr)}>
                <Icon name="folder-open" />
                <span className="row-label">Open local folder…</span>
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          <div className="menu-label">Cloud workspaces</div>
          <MenuItem
            selected={workspacePath === c.cloudDefaultWorkspace}
            onSelect={() => void selectWorkspace({ workspaceUri: c.cloudDefaultWorkspace })}
          >
            <Icon name="cloud" />
            <span className="row-label">{defaultWorkspaceLabelFor(c.cloudDefaultWorkspace)}</span>
          </MenuItem>
          {cloudOthers.map((ws) => (
            <MenuItem
              key={ws.workspaceUri}
              title={ws.repoUrl || ws.workspaceUri}
              selected={ws.workspaceUri === workspacePath}
              onSelect={() => void selectWorkspace(ws)}
            >
              <Icon name="cloud" />
              <span className="row-label">{ws.label}</span>
            </MenuItem>
          ))}
          <MenuItem onSelect={() => openCloud(true)}>
            <Icon name="plus" />
            <span className="row-label">New cloud workspace…</span>
          </MenuItem>
        </MenuContent>
      </Menu>
      {err && <Alert message={err} onDismiss={() => setErr(null)} />}
    </>
  );
}
