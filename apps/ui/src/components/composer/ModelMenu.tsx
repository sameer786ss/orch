import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";

export function ModelMenu() {
  const models = useChatStore((s) => s.models);
  const selected = useChatStore((s) => s.selectedModel);
  const setModel = useChatStore((s) => s.setSelectedModel);

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="model-btn" aria-label="Choose model">
          {selected?.iconUrl && (
            <img src={selected.iconUrl} alt="" className="file-icon" referrerPolicy="no-referrer" />
          )}
          <span>{selected?.name ?? "Select model"}</span>
          <Codicon name="chevron-down" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top">
        {models.length === 0 && <MenuItem disabled>No models available</MenuItem>}
        {models.map((model) => (
          <MenuItem key={model.id} selected={model.id === selected?.id} onSelect={() => setModel(model.id)}>
            {model.iconUrl && (
              <img src={model.iconUrl} alt="" className="file-icon" referrerPolicy="no-referrer" />
            )}
            <span className="row-label">{model.name}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
