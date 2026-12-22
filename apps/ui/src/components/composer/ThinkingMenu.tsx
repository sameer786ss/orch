import type { ThinkingLevel } from "@orch/api-client";
import { useChatStore, useSelectedModel } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ThinkingMenu() {
  const { selectedModel } = useSelectedModel();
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
        {efforts.map((value) => (
          <MenuItem key={value} selected={value === selected} onSelect={() => setEffort(value)}>
            <span className="row-label">{titleCase(value)}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
