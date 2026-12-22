import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetScrollView,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from "@gorhom/bottom-sheet";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type ReturnKeyTypeOptions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";
import { Codicon, CodiconLoading, Codicons } from "./Codicon";

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export function OrchDivider({ style }: { style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.divider, style]} />;
}

export function OrchCard({
  children,
  highlighted = false,
  backgroundColor = "rgba(28, 26, 25, 0.76)",
  style,
}: {
  children: React.ReactNode;
  highlighted?: boolean;
  backgroundColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor,
          borderColor: highlighted ? OrchGlass.cardBorderHighlighted : OrchGlass.cardBorder,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function OrchBanner({
  text,
  isError = false,
  actionLabel,
  onAction,
  style,
}: {
  text: string;
  isError?: boolean;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: isError ? OrchColors.errorContainer : OrchColors.surfaceElevated,
          borderColor: isError ? "rgba(239, 68, 68, 0.35)" : OrchGlass.cardBorder,
        },
        style,
      ]}
    >
      <Codicon
        glyph={isError ? Codicons.Warning : Codicons.Chip}
        size={16}
        color={isError ? OrchColors.onErrorContainer : OrchColors.textSecondary}
      />
      <Text
        style={[
          styles.bannerText,
          { color: isError ? OrchColors.onErrorContainer : OrchColors.textPrimary },
        ]}
      >
        {text}
      </Text>
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          hitSlop={8}
          style={({ pressed }) => [styles.bannerAction, pressed && { opacity: 0.7 }]}
        >
          <Text
            style={[
              styles.bannerActionLabel,
              { color: isError ? OrchColors.onErrorContainer : OrchColors.accent },
            ]}
          >
            {actionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function OrchCopyButton({
  text,
  size = 15,
}: {
  text: string;
  size?: number;
}) {
  const [copied, setCopied] = useState(false);

  const onPress = useCallback(async () => {
    await Clipboard.setStringAsync(text);
    void Haptics.selectionAsync();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }, [text]);

  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => [styles.iconBtnSmall, pressed && { opacity: 0.6 }]}
    >
      <Codicon
        glyph={copied ? Codicons.Check : Codicons.Copy}
        size={size}
        color={copied ? OrchColors.success : OrchColors.textSecondary}
      />
    </Pressable>
  );
}

export function OrchPrimaryButton({
  text,
  onPress,
  enabled = true,
  loading = false,
  icon,
  style,
}: {
  text: string;
  onPress: () => void;
  enabled?: boolean;
  loading?: boolean;
  icon?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const disabled = !enabled || loading;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.primaryButton,
        disabled && styles.buttonDisabled,
        pressed && !disabled && { opacity: 0.88 },
        style,
      ]}
    >
      {loading ? (
        <CodiconLoading size={18} color={OrchColors.background} />
      ) : icon ? (
        <Codicon glyph={icon} size={18} color={OrchColors.background} />
      ) : null}
      <Text style={styles.primaryButtonText} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

export function OrchSecondaryButton({
  text,
  onPress,
  enabled = true,
  loading = false,
  icon,
  textColor = OrchColors.textPrimary,
  style,
}: {
  text: string;
  onPress: () => void;
  enabled?: boolean;
  loading?: boolean;
  icon?: string;
  textColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const disabled = !enabled || loading;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.secondaryButton,
        disabled && styles.buttonDisabled,
        pressed && !disabled && { opacity: 0.8 },
        style,
      ]}
    >
      {loading ? (
        <CodiconLoading size={16} color={textColor} />
      ) : icon ? (
        <Codicon glyph={icon} size={16} color={textColor} />
      ) : null}
      <Text style={[styles.secondaryButtonText, { color: textColor }]} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

export function OrchHeaderIconButton({
  glyph,
  onPress,
  disabled = false,
  size = 20,
  color = OrchColors.textPrimary,
}: {
  glyph: string;
  onPress: () => void;
  disabled?: boolean;
  size?: number;
  color?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.headerIconBtn,
        disabled && { opacity: 0.4 },
        pressed && !disabled && { backgroundColor: "rgba(255,255,255,0.08)" },
      ]}
    >
      <Codicon glyph={glyph} size={size} color={color} />
    </Pressable>
  );
}

export function OrchCircleIconButton({
  glyph,
  onPress,
  disabled = false,
  backgroundColor = OrchColors.surfaceRaised,
  color = OrchColors.textPrimary,
  size = 40,
  iconSize = 18,
}: {
  glyph: string;
  onPress: () => void;
  disabled?: boolean;
  backgroundColor?: string;
  color?: string;
  size?: number;
  iconSize?: number;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderColor: OrchGlass.buttonBorder,
        },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.8 },
      ]}
    >
      <Codicon glyph={glyph} size={iconSize} color={color} />
    </Pressable>
  );
}

export function OrchSearchBar({
  value,
  onChangeText,
  placeholder = "Search",
  style,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.searchBar, style]}>
      <Codicon glyph={Codicons.Search} size={16} color={OrchColors.textSecondary} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={OrchColors.textSecondary}
        style={styles.searchInput}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
      />
      {value.length > 0 ? (
        <Pressable onPress={() => onChangeText("")} hitSlop={8}>
          <Codicon glyph={Codicons.Close} size={16} color={OrchColors.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function OrchTextField({
  label,
  value,
  onChangeText,
  placeholder,
  errorText,
  helperText,
  autoCapitalize = "none",
  keyboardType,
  returnKeyType,
  onSubmitEditing,
  multiline = false,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  errorText?: string | null;
  helperText?: string | null;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  keyboardType?: KeyboardTypeOptions;
  returnKeyType?: ReturnKeyTypeOptions;
  onSubmitEditing?: () => void;
  multiline?: boolean;
}) {
  const hasError = Boolean(errorText);
  return (
    <View style={styles.fieldGroup}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={OrchColors.textSecondary}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        keyboardType={keyboardType}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        multiline={multiline}
        style={[
          styles.fieldInput,
          multiline && { minHeight: 84, textAlignVertical: "top" },
          hasError && { borderColor: OrchColors.error },
        ]}
      />
      {hasError ? (
        <Text style={styles.fieldError}>{errorText}</Text>
      ) : helperText ? (
        <Text style={styles.fieldHelper}>{helperText}</Text>
      ) : null}
    </View>
  );
}

export function OrchSelectableRow({
  title,
  subtitle,
  selected,
  enabled = true,
  onPress,
  onLongPress,
  leading,
  trailing,
}: {
  title: string;
  subtitle?: string | null;
  selected: boolean;
  enabled?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      onLongPress={() => {
        if (onLongPress && enabled) {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          onLongPress();
        }
      }}
      disabled={!enabled}
      style={({ pressed }) => [
        styles.selectableRow,
        selected && styles.selectableRowSelected,
        !enabled && { opacity: 0.5 },
        pressed && enabled && { opacity: 0.85 },
      ]}
    >
      {leading ? <View style={styles.selectableLeading}>{leading}</View> : null}
      <View style={styles.selectableText}>
        <Text style={styles.selectableTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.selectableSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing ?? (selected ? <Codicon glyph={Codicons.Check} size={18} color={OrchColors.accent} /> : null)}
    </Pressable>
  );
}

export function OrchActionChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionChip,
        selected && styles.actionChipSelected,
        pressed && { opacity: 0.8 },
      ]}
    >
      <Text
        style={[styles.actionChipText, selected && styles.actionChipTextSelected]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function OrchUserAvatar({
  photoUrl,
  fallbackLabel,
  size = OrchDimens.avatarSmall,
}: {
  photoUrl?: string | null;
  fallbackLabel?: string | null;
  size?: number;
}) {
  const initial = (fallbackLabel?.trim()[0] || "?").toUpperCase();
  if (photoUrl) {
    return (
      <Image
        source={{ uri: photoUrl }}
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: OrchColors.surfaceRaised,
        }}
        contentFit="cover"
      />
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: OrchColors.surfaceRaised,
        borderWidth: 1,
        borderColor: OrchGlass.cardBorderHighlighted,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          fontFamily: OrchFonts.display,
          fontSize: size * 0.44,
          color: OrchColors.textPrimary,
          fontWeight: "600",
        }}
      >
        {initial}
      </Text>
    </View>
  );
}

export function OrchShimmerText({
  text,
  fontSize = 14,
}: {
  text: string;
  fontSize?: number;
}) {
  const opacity = useSharedValue(0.45);
  useEffect(() => {
    opacity.value = withRepeat(
      withTiming(1, { duration: 900, easing: Easing.inOut(Easing.ease) }),
      -1,
      true,
    );
  }, [opacity]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));

  return (
    <Animated.Text
      numberOfLines={1}
      style={[
        {
          fontFamily: OrchFonts.body,
          fontSize,
          fontWeight: "500",
          color: OrchColors.textPrimary,
        },
        animatedStyle,
      ]}
    >
      {text}
    </Animated.Text>
  );
}

export function OrchCenteredShimmer() {
  return (
    <View style={styles.centered}>
      <CodiconLoading size={24} color={OrchColors.textSecondary} />
    </View>
  );
}

export function OrchEmptyMessage({
  text,
  subtitle,
}: {
  text: string;
  subtitle?: string;
}) {
  return (
    <View style={styles.emptyBox}>
      <Text style={styles.emptyTitle}>{text}</Text>
      {subtitle ? <Text style={styles.emptySubtitle}>{subtitle}</Text> : null}
    </View>
  );
}

export function OrchSheetHeader({
  title,
  subtitle,
  onClose,
  trailing,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  trailing?: React.ReactNode;
}) {
  return (
    <View style={styles.sheetHeader}>
      <View style={styles.sheetHeaderText}>
        <Text style={styles.sheetTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.sheetSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.sheetHeaderActions}>
        {trailing}
        <OrchHeaderIconButton glyph={Codicons.Close} onPress={onClose} size={18} />
      </View>
    </View>
  );
}

export function OrchBottomSheetModal({
  visible,
  onDismiss,
  snapPoints = ["70%", "92%"],
  scrollable = false,
  children,
}: {
  visible: boolean;
  onDismiss: () => void;
  snapPoints?: Array<string | number>;
  scrollable?: boolean;
  children: React.ReactNode;
}) {
  const modalRef = useRef<BottomSheetModal>(null);
  const insets = useSafeAreaInsets();
  const memoSnaps = useMemo(() => snapPoints, [snapPoints.join(",")]);

  useEffect(() => {
    if (visible) {
      modalRef.current?.present();
    } else {
      modalRef.current?.dismiss();
    }
  }, [visible]);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
        opacity={0.62}
        pressBehavior="close"
      />
    ),
    [],
  );

  return (
    <BottomSheetModal
      ref={modalRef}
      snapPoints={memoSnaps}
      enableDynamicSizing={false}
      enablePanDownToClose
      onDismiss={onDismiss}
      backdropComponent={renderBackdrop}
      backgroundStyle={styles.sheetBackground}
      handleIndicatorStyle={styles.sheetHandle}
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode="adjustResize"
    >
      {scrollable ? (
        <BottomSheetScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
          {children}
        </BottomSheetScrollView>
      ) : (
        <BottomSheetView style={{ flex: 1, paddingBottom: insets.bottom }}>
          {children}
        </BottomSheetView>
      )}
    </BottomSheetModal>
  );
}

export function OrchAlertDialog({
  visible,
  title,
  message,
  confirmLabel,
  confirmColor = OrchColors.accent,
  onConfirm,
  onDismiss,
}: {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  confirmColor?: string;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDismiss}>
      <Pressable style={styles.dialogOverlay} onPress={onDismiss}>
        <Pressable style={styles.dialogCard} onPress={() => {}}>
          <Text style={styles.dialogTitle}>{title}</Text>
          <Text style={styles.dialogBody}>{message}</Text>
          <View style={styles.dialogActions}>
            <Pressable onPress={onDismiss} style={styles.dialogBtn}>
              <Text style={styles.dialogCancelText}>Cancel</Text>
            </Pressable>
            <Pressable onPress={onConfirm} style={styles.dialogBtn}>
              <Text style={[styles.dialogConfirmText, { color: confirmColor }]}>
                {confirmLabel}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function OrchSnackbar({
  message,
  bottomOffset,
  onDismiss,
}: {
  message: string | null;
  bottomOffset: number;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(onDismiss, 3200);
    return () => clearTimeout(t);
  }, [message, onDismiss]);

  if (!message) return null;
  return (
    <View pointerEvents="box-none" style={[styles.snackbarWrap, { bottom: bottomOffset }]}>
      <Pressable onPress={onDismiss} style={styles.snackbar}>
        <Text style={styles.snackbarText} numberOfLines={3}>
          {message}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  divider: {
    height: 1,
    backgroundColor: OrchGlass.divider,
    width: "100%",
  },
  card: {
    borderRadius: OrchRadii.lg,
    borderWidth: 1,
    paddingHorizontal: OrchDimens.cardPaddingH,
    paddingVertical: OrchDimens.cardPaddingV,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: OrchRadii.md,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerText: {
    flex: 1,
    fontFamily: OrchFonts.body,
    fontSize: 13,
    lineHeight: 18,
  },
  bannerAction: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  bannerActionLabel: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "600",
  },
  iconBtnSmall: {
    padding: 4,
    borderRadius: OrchRadii.xs,
  },
  primaryButton: {
    height: OrchDimens.buttonHeight,
    borderRadius: OrchRadii.full,
    backgroundColor: OrchColors.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 20,
  },
  primaryButtonText: {
    fontFamily: OrchFonts.body,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.background,
  },
  secondaryButton: {
    height: OrchDimens.buttonHeight,
    borderRadius: OrchRadii.full,
    backgroundColor: OrchColors.surfaceElevated,
    borderWidth: 1,
    borderColor: OrchGlass.buttonBorder,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 20,
  },
  secondaryButtonText: {
    fontFamily: OrchFonts.body,
    fontSize: 15,
    fontWeight: "600",
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  headerIconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBar: {
    height: 42,
    borderRadius: OrchRadii.full,
    backgroundColor: OrchColors.surfaceElevated,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontFamily: OrchFonts.body,
    fontSize: 14,
    color: OrchColors.textPrimary,
    paddingVertical: 0,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "500",
    color: OrchColors.textSecondary,
  },
  fieldInput: {
    minHeight: 46,
    borderRadius: OrchRadii.md,
    backgroundColor: OrchColors.surfaceElevated,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontFamily: OrchFonts.body,
    fontSize: 15,
    color: OrchColors.textPrimary,
  },
  fieldError: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.error,
  },
  fieldHelper: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
  selectableRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: OrchRadii.md,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    backgroundColor: "rgba(28, 26, 25, 0.68)",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  selectableRowSelected: {
    borderColor: OrchGlass.cardBorderHighlighted,
    backgroundColor: OrchColors.surfaceRaised,
  },
  selectableLeading: {
    alignItems: "center",
    justifyContent: "center",
  },
  selectableText: {
    flex: 1,
    gap: 2,
  },
  selectableTitle: {
    fontFamily: OrchFonts.body,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  selectableSubtitle: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
  actionChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: OrchRadii.full,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    backgroundColor: OrchColors.surfaceElevated,
  },
  actionChipSelected: {
    borderColor: OrchGlass.chipSelectedBorder,
    backgroundColor: OrchColors.surfaceRaised,
  },
  actionChipText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "500",
    color: OrchColors.textSecondary,
  },
  actionChipTextSelected: {
    color: OrchColors.textPrimary,
    fontWeight: "600",
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 32,
  },
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
    paddingHorizontal: 20,
    gap: 6,
  },
  emptyTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 16,
    fontWeight: "600",
    color: OrchColors.textPrimary,
    textAlign: "center",
  },
  emptySubtitle: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textSecondary,
    textAlign: "center",
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: OrchGlass.divider,
  },
  sheetHeaderText: {
    flex: 1,
    gap: 2,
    paddingRight: 12,
  },
  sheetTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 18,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  sheetSubtitle: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
  sheetHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  sheetBackground: {
    backgroundColor: OrchColors.surface,
    borderTopLeftRadius: OrchRadii.xl,
    borderTopRightRadius: OrchRadii.xl,
    borderTopWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
  },
  sheetHandle: {
    backgroundColor: "rgba(247, 245, 242, 0.28)",
    width: 38,
  },
  dialogOverlay: {
    flex: 1,
    backgroundColor: "rgba(6, 6, 6, 0.72)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  dialogCard: {
    width: "100%",
    maxWidth: 400,
    backgroundColor: OrchColors.surfaceElevated,
    borderRadius: OrchRadii.lg,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
    padding: 20,
    gap: 12,
  },
  dialogTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 18,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  dialogBody: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    lineHeight: 20,
    color: OrchColors.textSecondary,
  },
  dialogActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 12,
    marginTop: 4,
  },
  dialogBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  dialogCancelText: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    fontWeight: "500",
    color: OrchColors.textSecondary,
  },
  dialogConfirmText: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    fontWeight: "600",
  },
  snackbarWrap: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
  },
  snackbar: {
    maxWidth: 520,
    width: "100%",
    backgroundColor: OrchColors.surfaceRaised,
    borderRadius: OrchRadii.md,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  snackbarText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textPrimary,
  },
});
