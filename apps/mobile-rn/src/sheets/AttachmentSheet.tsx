import { Pressable, StyleSheet, Text, View } from "react-native";
import { Codicon, Codicons } from "../components/Codicon";
import { OrchBottomSheetModal, OrchSheetHeader } from "../components/OrchPrimitives";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

export function AttachmentSheet({
  visible,
  onPickImages,
  onPickFiles,
  onDismiss,
}: {
  visible: boolean;
  onPickImages: () => void;
  onPickFiles: () => void;
  onDismiss: () => void;
}) {
  return (
    <OrchBottomSheetModal
      visible={visible}
      onDismiss={onDismiss}
      snapPoints={["32%"]}
    >
      <OrchSheetHeader title="Add to chat" onClose={onDismiss} />
      <View style={styles.row}>
        <Pressable
          onPress={onPickImages}
          style={({ pressed }) => [styles.tile, pressed && { opacity: 0.8 }]}
        >
          <Codicon glyph={Codicons.FileMedia} size={20} color={OrchColors.glassHighlight} />
          <View style={styles.tileText}>
            <Text style={styles.tileTitle}>Photos</Text>
            <Text style={styles.tileSubtitle}>Images & screenshots</Text>
          </View>
        </Pressable>

        <Pressable
          onPress={onPickFiles}
          style={({ pressed }) => [styles.tile, pressed && { opacity: 0.8 }]}
        >
          <Codicon glyph={Codicons.FileText} size={20} color={OrchColors.glassHighlight} />
          <View style={styles.tileText}>
            <Text style={styles.tileTitle}>Files</Text>
            <Text style={styles.tileSubtitle}>Docs & code</Text>
          </View>
        </Pressable>
      </View>
    </OrchBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: OrchDimens.itemGap,
    padding: OrchDimens.screenPadding,
  },
  tile: {
    flex: 1,
    borderRadius: OrchRadii.lg,
    backgroundColor: "rgba(28, 26, 25, 0.76)",
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    paddingHorizontal: OrchDimens.cardPaddingH,
    paddingVertical: 14,
    gap: 10,
  },
  tileText: {
    gap: 2,
  },
  tileTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  tileSubtitle: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
});
