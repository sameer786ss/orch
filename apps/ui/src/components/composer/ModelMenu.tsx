import { useBootstrapQuery } from "../../lib/projects";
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
  const { data: bootstrap } = useBootstrapQuery();
  const models = bootstrap?.models ?? [];
  const selectedId = useChatStore((s) => s.selectedModelId);
  const selected = models.find((m) => m.id === selectedId) ?? models[0] ?? null;
  const setModel = useChatStore((s) => s.setSelectedModel);

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="composer-control model-btn" aria-label="Choose model">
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
