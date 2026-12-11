import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "../ui/Menu";

function formatContext(tokens?: number | null): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M context`;
  return `${Math.round(tokens / 1_000)}K context`;
}

export function ModelMenu() {
  const models = useChatStore((s) => s.models);
  const selected = useChatStore((s) => s.selectedModel);
  const setModel = useChatStore((s) => s.setSelectedModel);

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="composer-control model-btn" aria-label="Choose model">
          {selected?.iconUrl && (
            <img src={selected.iconUrl} alt="" className="file-icon" referrerPolicy="no-referrer" />
          )}
          <span>{selected?.name ?? "Select model"}</span>
          <Codicon name="chevron-down" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        <MenuLabel>Model</MenuLabel>
        {models.length === 0 && <MenuItem disabled>No models available</MenuItem>}
        {models.map((model) => {
          const ctx = formatContext(model.contextWindow);
          return (
            <MenuItem key={model.id} selected={model.id === selected?.id} onSelect={() => setModel(model.id)}>
              {model.iconUrl && (
                <img src={model.iconUrl} alt="" className="file-icon" referrerPolicy="no-referrer" />
              )}
              <span className="row-label">
                {model.name}
                {ctx && <span className="menu-hint">{ctx}</span>}
              </span>
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
