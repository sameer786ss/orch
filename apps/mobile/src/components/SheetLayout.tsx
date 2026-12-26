import React, { useCallback, useEffect, useRef } from 'react';
import {
  BackHandler,
  Modal,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetScrollView,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { Text } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { OrchButton, type OrchButtonVariant } from './Actions';

export function OrchFullWindow({
  visible = true,
  onDismiss,
  children,
}: {
  visible?: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onDismiss}
    >
      <View style={styles.fullWindow}>{children}</View>
    </Modal>
  );
}

export function OrchSheet({
  visible = true,
  onDismiss,
  snapPoints,
  scrollable = false,
  enableDynamicSizing = true,
  maxDynamicContentSize,
  darkOverlay = false,
  contentStyle,
  children,
}: {
  visible?: boolean;
  onDismiss: () => void;
  snapPoints?: Array<string | number>;
  scrollable?: boolean;
  enableDynamicSizing?: boolean;
  maxDynamicContentSize?: number;
  darkOverlay?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const { colors, height } = (() => {
    const theme = useOrchTheme();
    return { colors: theme.colors, height: 0 };
  })();
  void height;
  const insets = useSafeAreaInsets();
  const sheetRef = useRef<BottomSheetModal>(null);
  const presentedRef = useRef(false);

  const bgColor = darkOverlay ? '#1B1918' : colors.surfaceContainer;
  const handleColor = darkOverlay ? 'rgba(173, 166, 161, 0.35)' : `${colors.onSurfaceVariant}4D`;

  useEffect(() => {
    if (visible && !presentedRef.current) {
      presentedRef.current = true;
      sheetRef.current?.present();
    } else if (!visible && presentedRef.current) {
      presentedRef.current = false;
      sheetRef.current?.dismiss();
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      sheetRef.current?.dismiss();
      return true;
    });
    return () => sub.remove();
  }, [visible]);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        pressBehavior="close"
        opacity={0.55}
      />
    ),
    [],
  );

  const Container = scrollable ? BottomSheetScrollView : BottomSheetView;

  return (
    <BottomSheetModal
      ref={sheetRef}
      snapPoints={snapPoints}
      enableDynamicSizing={snapPoints ? false : enableDynamicSizing}
      maxDynamicContentSize={maxDynamicContentSize}
      enablePanDownToClose
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode="adjustResize"
      backdropComponent={renderBackdrop}
      backgroundStyle={[
        styles.sheetBg,
        { backgroundColor: bgColor },
      ]}
      handleIndicatorStyle={[
        styles.handleIndicator,
        { backgroundColor: handleColor },
      ]}
      onDismiss={() => {
        presentedRef.current = false;
        onDismiss();
      }}
    >
      <Container
        style={[styles.container, contentStyle]}
        contentContainerStyle={
          scrollable
            ? [styles.scrollContent, { paddingBottom: Math.max(20, insets.bottom + 12) }]
            : undefined
        }
      >
        <View
          style={
            scrollable
              ? undefined
              : { paddingBottom: Math.max(16, insets.bottom + 8) }
          }
        >
          {children}
        </View>
      </Container>
    </BottomSheetModal>
  );
}

export function OrchSheetHeader({
  title,
  subtitle,
  trailing,
  style,
}: {
  title: string;
  subtitle?: string;
  trailing?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={[styles.headerRow, style]}>
      <View style={styles.headerText}>
        <Text
          numberOfLines={1}
          style={[OrchTextStyles.headlineSmall, { color: colors.onSurface }]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={2}
            style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

export function ConfirmContent({
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'filled',
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: OrchButtonVariant;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={styles.confirmBox}>
      <Text style={[OrchTextStyles.headlineSmall, { color: colors.onSurface }]}>
        {title}
      </Text>
      {body ? (
        <Text style={[OrchTextStyles.bodyMedium, { color: colors.onSurfaceVariant }]}>
          {body}
        </Text>
      ) : null}
      <View style={styles.confirmActions}>
        <OrchButton
          label={cancelLabel}
          variant="text"
          onPress={onCancel}
          disabled={busy}
        />
        <OrchButton
          label={confirmLabel}
          variant={confirmVariant}
          loading={busy}
          onPress={onConfirm}
        />
      </View>
    </View>
  );
}

export function OrchConfirmSheet({
  visible = true,
  title,
  body,
  confirmLabel,
  cancelLabel,
  confirmVariant = 'danger',
  busy = false,
  onConfirm,
  onDismiss,
}: {
  visible?: boolean;
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: OrchButtonVariant;
  busy?: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  return (
    <OrchSheet visible={visible} onDismiss={onDismiss}>
      <ConfirmContent
        title={title}
        body={body}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        confirmVariant={confirmVariant}
        busy={busy}
        onConfirm={onConfirm}
        onCancel={onDismiss}
      />
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
  fullWindow: {
    flex: 1,
  },
  sheetBg: {
    borderTopLeftRadius: OrchDimens.SheetTopRadius,
    borderTopRightRadius: OrchDimens.SheetTopRadius,
  },
  handleIndicator: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  container: {
    width: '100%',
  },
  scrollContent: {
    paddingBottom: 24,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 4,
    paddingBottom: 12,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  confirmBox: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 6,
    paddingBottom: 8,
    gap: 12,
  },
  confirmActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 6,
  },
});
