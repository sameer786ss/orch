import type { ThinkingLevel } from "@orch/api-client";
import { useChatStore } from "../../lib/store";
import { useBootstrapQuery } from "../../lib/workspaces";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "../ui/Menu";

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const EFFORT_HINTS: Record<ThinkingLevel, string> = {
  low: "Fast responses for quick edits",
  medium: "Balanced speed and reasoning",
  high: "Deep multi-step planning",
};

export function ThinkingMenu() {
  const { data: bootstrap } = useBootstrapQuery();
  const models = bootstrap?.models ?? [];
  const selectedId = useChatStore((s) => s.selectedModelId);
  const selectedModel = models.find((m) => m.id === selectedId) ?? models[0] ?? null;
  const efforts = selectedModel?.thinkingLevels;
  const effort = useChatStore((s) => s.thinkingLevel);
  const setEffort = useChatStore((s) => s.setThinkingLevel);

  if (!efforts || efforts.length === 0) return null;

  const selected: ThinkingLevel = efforts.includes(effort) ? effort : efforts[0]!;

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="composer-control thinking-btn" aria-label="Thinking effort">
          <span>{titleCase(selected)}</span>
          <Codicon name="chevron-down" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        <MenuLabel>Thinking effort</MenuLabel>
        {efforts.map((value) => {
          const hint = EFFORT_HINTS[value];
          return (
            <MenuItem key={value} selected={value === selected} onSelect={() => setEffort(value)}>
              <span className="row-label">
                {titleCase(value)}
                <span className="menu-hint">{hint}</span>
              </span>
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
