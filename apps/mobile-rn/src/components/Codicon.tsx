import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { OrchColors, OrchFonts } from "../theme/tokens";

export const Codicons = {
  Add: "\uEA60",
  ArrowDown: "\uEA9A",
  ArrowLeft: "\uEA9B",
  ArrowUp: "\uEAA1",
  Book: "\uEAA4",
  Check: "\uEAB2",
  ChevronDown: "\uEAB4",
  ChevronRight: "\uEAB6",
  Chip: "\uEC19",
  ClearAll: "\uEABF",
  Close: "\uEA76",
  Copy: "\uEBCC",
  Download: "\uEC74",
  Extensions: "\uEAE6",
  File: "\uEA7B",
  FileMedia: "\uEAEA",
  FileText: "\uEC5E",
  Folder: "\uEA83",
  FolderOpened: "\uEAF7",
  Globe: "\uEB01",
  Graph: "\uEB03",
  Loading: "\uEB19",
  Menu: "\uEB94",
  Mic: "\uEC12",
  NewFolder: "\uEA80",
  PrimitiveSquare: "\uEA72",
  Refresh: "\uEB37",
  Search: "\uEA6D",
  SignOut: "\uEA6E",
  Table: "\uEBB7",
  Terminal: "\uEA85",
  Warning: "\uEA6C",
} as const;

export function Codicon({
  glyph,
  size = 20,
  color = OrchColors.textPrimary,
  style,
}: {
  glyph: string;
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.box, { width: size, height: size }, style]}>
      <Text
        allowFontScaling={false}
        style={{
          fontFamily: OrchFonts.codicon,
          fontSize: size,
          lineHeight: size,
          color,
          textAlign: "center",
        }}
      >
        {glyph}
      </Text>
    </View>
  );
}

export function CodiconLoading({
  size = 20,
  color = OrchColors.textPrimary,
  style,
}: {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.box, { width: size, height: size }, style]}>
      <ActivityIndicator size={size >= 24 ? "large" : "small"} color={color} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: "center",
    justifyContent: "center",
  },
});
