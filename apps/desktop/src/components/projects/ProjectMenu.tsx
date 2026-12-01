import { LuChevronDown, LuCloud, LuFolder, LuFolderOpen, LuMessageSquare } from "react-icons/lu";
import { IS_WEB } from "../../lib/platform";
import { useChatStore } from "../../lib/store";
import { useWorkspaceStore, workspaceMode, type WorkspaceMeta } from "../../lib/workspace";
import { Button } from "../ui/Button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../ui/Menu";
import { useNewProjectDialog } from "./NewProjectDialog";

export function ProjectIcon({ project, open }: { project: WorkspaceMeta; open?: boolean }) {
  if (workspaceMode(project) === "cloud") return <LuCloud />;
  return open ? <LuFolderOpen /> : <LuFolder />;
}

export function OpenProjectItems() {
  const busy = useWorkspaceStore((s) => s.busy);
  const streaming = useChatStore((s) => s.streaming);
  const locked = busy || streaming;
  const openProjectDialog = useNewProjectDialog((s) => s.setOpen);
  return (
    <>
      {!IS_WEB && (
        <MenuItem disabled={locked} onSelect={() => openProjectDialog(true, "local")}>
          <LuFolderOpen />
          <span className="row-label">
            Local project
            <span className="menu-hint">Open or create a folder on this computer</span>
          </span>
        </MenuItem>
      )}
      <MenuItem disabled={locked} onSelect={() => openProjectDialog(true, "cloud")}>
        <LuCloud />
        <span className="row-label">
          Cloud project
          <span className="menu-hint">Create a project workspace in E2B cloud</span>
        </span>
      </MenuItem>
    </>
  );
}

export function ProjectMenu() {
  const current = useWorkspaceStore((s) => s.current);
  const all = useWorkspaceStore((s) => s.all);
  const switchTo = useWorkspaceStore((s) => s.switchTo);
  const selectGeneral = useWorkspaceStore((s) => s.selectGeneral);
  const busy = useWorkspaceStore((s) => s.busy);
  const streaming = useChatStore((s) => s.streaming);
  const locked = busy || streaming;

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button aria-label="Switch workspace or project" title={current?.path ?? "General conversations"}>
          {current ? <ProjectIcon project={current} /> : <LuMessageSquare />}
          <span>{current?.name ?? "General conversations"}</span>
          <LuChevronDown className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        <MenuItem
          disabled={locked}
          selected={current === null}
          onSelect={() => current !== null && void selectGeneral()}
        >
          <LuMessageSquare />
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

