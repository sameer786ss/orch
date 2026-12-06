import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ThinkingMenu() {
  const efforts = useChatStore((s) => s.selectedModel?.thinkingEfforts);
  const effort = useChatStore((s) => s.thinkingEffort);
  const setEffort = useChatStore((s) => s.setThinkingEffort);

  if (!efforts || efforts.length === 0) return null;

  const selected = efforts.includes(effort) ? effort : efforts[0];

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="thinking-btn" aria-label="Thinking effort">
          <span>{titleCase(selected)}</span>
          <Codicon name="chevron-down" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        {efforts.map((value: string) => (
          <MenuItem key={value} selected={value === selected} onSelect={() => setEffort(value)}>
            <span className="row-label">{titleCase(value)}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
