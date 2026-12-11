import { IS_WEB } from "../../lib/env";
import { useWorkspaceStore, workspaceMode, type WorkspaceRef } from "../../lib/workspaces";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../ui/Menu";
import { useNewProjectDialog } from "./NewProjectDialog";

export function ProjectIcon({ project, open }: { project: WorkspaceRef; open?: boolean }) {
  if (workspaceMode(project) === "cloud") return <Codicon name="cloud" />;
  return open ? <Codicon name="folder-opened" /> : <Codicon name="folder" />;
}

export function OpenProjectItems() {
  const locked = useWorkspaceStore((s) => s.busy);
  const openProjectDialog = useNewProjectDialog((s) => s.setOpen);
  return (
    <>
      {!IS_WEB && (
        <MenuItem disabled={locked} onSelect={() => openProjectDialog(true, "local")}>
          <Codicon name="folder-opened" />
          <span className="row-label">
            Local project
            <span className="menu-hint">Open or create a folder on this computer</span>
          </span>
        </MenuItem>
      )}
      <MenuItem disabled={locked} onSelect={() => openProjectDialog(true, "cloud")}>
        <Codicon name="cloud" />
        <span className="row-label">
          Cloud project
          <span className="menu-hint">Create a cloud project workspace</span>
        </span>
      </MenuItem>
    </>
  );
}

export function ProjectMenu() {
  const current = useWorkspaceStore((s) => s.current);
  const all = useWorkspaceStore((s) => s.projects);
  const switchTo = useWorkspaceStore((s) => s.select);
  const selectGeneral = useWorkspaceStore((s) => s.selectGeneral);
  const locked = useWorkspaceStore((s) => s.busy);

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="composer-control" aria-label="Switch workspace or project" title={current?.path ?? "General conversations"}>
          {current ? <ProjectIcon project={current} /> : <Codicon name="comment" />}
          <span>{current?.name ?? "General conversations"}</span>
          <Codicon name="chevron-down" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        <MenuItem
          disabled={locked}
          selected={current === null}
          onSelect={() => current !== null && void selectGeneral()}
        >
          <Codicon name="comment" />
          <span className="row-label">
            General conversations
            <span className="menu-hint">Shared scratch workspace</span>
          </span>
        </MenuItem>
        {all.length > 0 && <MenuSeparator />}
        {all.length > 0 && <MenuLabel>Projects</MenuLabel>}
        {all.map((project) => (
          <MenuItem
            key={project.id}
            disabled={locked}
            selected={project.id === current?.id}
            onSelect={() => project.id !== current?.id && void switchTo(project.id)}
          >
            <ProjectIcon project={project} />
            <span className="row-label">{project.name}</span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <OpenProjectItems />
      </MenuContent>
    </Menu>
  );
}

