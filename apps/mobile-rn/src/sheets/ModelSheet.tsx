import type { ModelOptionDto, ThinkingLevel } from "@orch/api-client";
import { StyleSheet, Text, View } from "react-native";
import {
  OrchActionChip,
  OrchBottomSheetModal,
  OrchDivider,
  OrchEmptyMessage,
  OrchSelectableRow,
  OrchSheetHeader,
} from "../components/OrchPrimitives";
import { OrchColors, OrchDimens, OrchFonts } from "../theme/tokens";

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    const rounded = Math.round(m);
    return Math.abs(m - rounded) < 0.05 ? `${rounded}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) return `${Math.floor(tokens / 1_000)}K`;
  return String(tokens);
}

export function ModelSheet({
  visible,
  models,
  selectedId,
  thinkingEffort,
  onSelectModel,
  onSelectThinkingEffort,
  onDismiss,
}: {
  visible: boolean;
  models: ModelOptionDto[];
  selectedId: string;
  thinkingEffort: ThinkingLevel;
  onSelectModel: (id: string) => void;
  onSelectThinkingEffort: (level: ThinkingLevel) => void;
  onDismiss: () => void;
}) {
  const selectedModel = models.find((m) => m.id === selectedId) ?? models[0] ?? null;

  return (
    <OrchBottomSheetModal
      visible={visible}
      onDismiss={onDismiss}
      snapPoints={["52%", "78%"]}
      scrollable
    >
      <OrchSheetHeader title="Select model" onClose={onDismiss} />
      <View style={styles.content}>
        {models.length === 0 ? (
          <OrchEmptyMessage text="No models available" />
        ) : (
          <View style={styles.list}>
            {models.map((model) => (
              <OrchSelectableRow
                key={model.id}
                title={model.name}
                subtitle={
                  model.contextWindow > 0 ? `${formatContext(model.contextWindow)} context` : null
                }
                selected={model.id === selectedId}
                onPress={() => onSelectModel(model.id)}
              />
            ))}
          </View>
        )}

        {selectedModel && selectedModel.thinkingLevels.length > 0 ? (
          <>
            <OrchDivider style={styles.divider} />
            <Text style={styles.sectionLabel}>Thinking effort</Text>
            <View style={styles.chipsWrap}>
              {selectedModel.thinkingLevels.map((effort) => (
                <OrchActionChip
                  key={effort}
                  label={effort.charAt(0).toUpperCase() + effort.slice(1)}
                  selected={effort === thinkingEffort}
                  onPress={() => onSelectThinkingEffort(effort)}
                />
              ))}
            </View>
          </>
        ) : null}
      </View>
    </OrchBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: OrchDimens.screenPadding,
  },
  list: {
    gap: 8,
  },
  divider: {
    marginVertical: 14,
  },
  sectionLabel: {
    fontFamily: OrchFonts.display,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.textPrimary,
    marginBottom: 10,
  },
  chipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: OrchDimens.itemGap,
  },
});
