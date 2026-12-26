import type { ModelModalitiesDto, ThinkingLevel } from "@orch/api-client";
import { useChatStore, useSelectedModel } from "../../lib/store";
import { formatTokens, titleCase } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "../ui/Menu";

function formatModalities(m: ModelModalitiesDto): string {
  const parts: string[] = [];
  if (m.image) parts.push("images");
  if (m.file) parts.push("files");
  return parts.length > 0 ? ` · ${parts.join(", ")}` : "";
}

export function ModelMenu() {
  const { models, selectedModel: selected } = useSelectedModel();
  const setModel = useChatStore((s) => s.setModel);
  const effort = useChatStore((s) => s.thinkingLevel);
  const setEffort = useChatStore((s) => s.setThinkingLevel);
  const levels = selected?.thinkingLevels ?? [];
  const current: ThinkingLevel | null = levels.length ? (levels.includes(effort) ? effort : levels[0]!) : null;

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" className="composer-control model-btn" aria-label="Model and thinking effort">
          <Icon name="spark" className="spark" />
          <span className="truncate">{selected?.name ?? "Select model"}</span>
          {current && <span className="model-effort">{titleCase(current)}</span>}
          <Icon name="chev-d" className="chevron" />
        </Button>
      </MenuTrigger>
      <MenuContent align="start" side="top" className="model-menu">
        <div className="menu-label">Model</div>
        {models.length === 0 && <MenuItem disabled>No models available</MenuItem>}
        {models.map((model) => (
          <MenuItem key={model.id} selected={model.id === selected?.id} onSelect={() => setModel(model.id)}>
            <Icon name="spark" />
            <span className="row-label">{model.name}</span>
            <span className="row-meta">
              {model.contextWindow ? formatTokens(model.contextWindow) : ""}
              {formatModalities(model.modalities)}
            </span>
          </MenuItem>
        ))}
        {current && (
          <>
            <MenuSeparator />
            <div className="menu-label">Thinking effort</div>
            <MenuRadioGroup
              className="effort"
              aria-label="Thinking effort"
              value={current}
              onValueChange={(value) => setEffort(value as ThinkingLevel)}
            >
              {levels.map((level) => (
                <MenuRadioItem
                  key={level}
                  value={level}
                  selected={level === current}
                  onSelect={(e) => e.preventDefault()}
                >
                  {titleCase(level)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
