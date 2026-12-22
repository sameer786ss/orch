import { useChatStore, useSelectedModel } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";

export function ModelMenu() {
  const { models, selectedModel: selected } = useSelectedModel();
  const setModel = useChatStore((s) => s.setModel);

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="composer-control model-btn" aria-label="Choose model">
          <span>{selected?.name ?? "Select model"}</span>
          <Codicon name="chevron-down" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        {models.length === 0 && <MenuItem disabled>No models available</MenuItem>}
        {models.map((model) => (
          <MenuItem key={model.id} selected={model.id === selected?.id} onSelect={() => setModel(model.id)}>
            <span className="row-label">{model.name}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
