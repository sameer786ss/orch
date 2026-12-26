import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchNotice } from '../Feedback';
import { OrchTile } from '../Identity';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import {
  resolveChatWorkspaceUriSnapshot,
  useActiveChatModel,
  useResolvedChatWorkspaceUri,
} from '../../data/selectors';
import { useSessionStore } from '../../data/sessionStore';
import { CameraIcon } from '../../icons/BrandSvgs';
import { Symbol, Symbols } from '../../icons/Symbols';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function AttachmentSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'AttachmentSheet'>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();

  const showSnackbar = useSessionStore((s) => s.showSnackbar);
  const attachFile = useChatStore((s) => s.attachFile);
  const { model } = useActiveChatModel();
  const resolvedWorkspaceUri = useResolvedChatWorkspaceUri();

  const workspaceUri =
    route.params?.workspaceUri ??
    resolvedWorkspaceUri ??
    resolveChatWorkspaceUriSnapshot();
  const supportsImages = model?.modalities?.image ?? true;

  const handleCamera = async () => {
    if (!supportsImages) {
      showSnackbar(`${model?.name ?? 'Current model'} does not support images`);
      return;
    }
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        showSnackbar('Camera permission is required');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (res.canceled || !res.assets[0]) return;
      navigation.goBack();
      const asset = res.assets[0];
      await attachFile({
        uri: asset.uri,
        name: asset.fileName ?? `photo_${Date.now()}.jpg`,
        mime: asset.mimeType ?? 'image/jpeg',
        sizeBytes: asset.fileSize,
      });
    } catch (err) {
      showSnackbar(err instanceof Error ? err.message : 'Camera capture failed');
    }
  };

  const handlePhotos = async () => {
    if (!supportsImages) {
      showSnackbar(`${model?.name ?? 'Current model'} does not support images`);
      return;
    }
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        quality: 0.92,
      });
      if (res.canceled) return;
      navigation.goBack();
      let firstError: string | null = null;
      for (const asset of res.assets) {
        try {
          await attachFile({
            uri: asset.uri,
            name: asset.fileName ?? `image_${Date.now()}.jpg`,
            mime: asset.mimeType ?? 'image/jpeg',
            sizeBytes: asset.fileSize,
          });
        } catch (err) {
          if (!firstError) {
            firstError = err instanceof Error ? err.message : 'Failed to attach image';
          }
        }
      }
      if (firstError) {
        showSnackbar(firstError);
      }
    } catch (err) {
      showSnackbar(err instanceof Error ? err.message : 'Failed to attach image');
    }
  };

  const handleFiles = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (res.canceled) return;
      navigation.goBack();
      let firstError: string | null = null;
      for (const asset of res.assets) {
        try {
          await attachFile({
            uri: asset.uri,
            name: asset.name,
            mime: asset.mimeType,
            sizeBytes: asset.size,
          });
        } catch (err) {
          if (!firstError) {
            firstError = err instanceof Error ? err.message : 'Failed to attach file';
          }
        }
      }
      if (firstError) {
        showSnackbar(firstError);
      }
    } catch (err) {
      showSnackbar(err instanceof Error ? err.message : 'Failed to attach file');
    }
  };

  const handleBrowseWorkspaceFiles = () => {
    if (!workspaceUri) return;
    navigation.replace('Inspector', {
      target: { type: 'files', workspaceUri },
    });
  };

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: colors.surfaceContainerLow,
          paddingBottom: Math.max(20, insets.bottom + 12),
        },
      ]}
    >
      <OrchSheetHeader
        title="Add to prompt"
        subtitle={model?.name ? `Model: ${model.name}` : undefined}
      />

      <View style={styles.body}>
        <View style={styles.heroRow}>
          <Pressable
            onPress={() => void handleCamera()}
            android_ripple={{ color: `${colors.onSurface}1F`, foreground: true }}
            accessibilityRole="button"
            accessibilityLabel="Take photo with camera"
            accessibilityState={{ disabled: !supportsImages }}
            style={({ pressed }) => [
              styles.heroCard,
              { backgroundColor: colors.surfaceContainerHigh },
              !supportsImages && styles.disabledCard,
              pressed && styles.pressed,
            ]}
          >
            <View
              style={[
                styles.iconTile,
                { backgroundColor: `${colors.primary}1F` },
              ]}
            >
              <CameraIcon size={22} color={colors.primary} />
            </View>
            <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}>
              Camera
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handlePhotos()}
            android_ripple={{ color: `${colors.onSurface}1F`, foreground: true }}
            accessibilityRole="button"
            accessibilityLabel="Choose photos from library"
            accessibilityState={{ disabled: !supportsImages }}
            style={({ pressed }) => [
              styles.heroCard,
              { backgroundColor: colors.surfaceContainerHigh },
              !supportsImages && styles.disabledCard,
              pressed && styles.pressed,
            ]}
          >
            <OrchTile glyph={Symbols.PhotoLibrary} color={colors.secondary} size={44} />
            <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}>
              Photos
            </Text>
          </Pressable>
        </View>

        {!supportsImages ? (
          <OrchNotice
            tone="info"
            message={`${model?.name ?? 'Current model'} does not support images. Switch to a vision model for camera or photo uploads.`}
          />
        ) : null}

        <View
          style={[
            styles.actionList,
            { backgroundColor: colors.surfaceContainerHigh },
          ]}
        >
          <Pressable
            onPress={() => void handleFiles()}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
          >
            <OrchTile glyph={Symbols.Description} color={colors.tertiary} size={40} />
            <View style={styles.actionText}>
              <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}>
                Device files
              </Text>
              <Text style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}>
                Documents, code, PDFs, or archives
              </Text>
            </View>
            <Symbol glyph={Symbols.ChevronRight} size={20} color={colors.onSurfaceVariant} />
          </Pressable>

          {workspaceUri ? (
            <>
              <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />
              <Pressable
                onPress={handleBrowseWorkspaceFiles}
                android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                accessibilityRole="button"
                style={({ pressed }) => [styles.actionRow, pressed && styles.pressed]}
              >
                <OrchTile glyph={Symbols.FolderOpen} color={colors.primary} size={40} />
                <View style={styles.actionText}>
                  <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}>
                    Workspace files
                  </Text>
                  <Text
                    style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
                  >
                    Browse and @mention files from this sandbox
                  </Text>
                </View>
                <Symbol
                  glyph={Symbols.ChevronRight}
                  size={20}
                  color={colors.onSurfaceVariant}
                />
              </Pressable>
            </>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingTop: 6,
  },
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 12,
  },
  heroRow: {
    flexDirection: 'row',
    gap: 10,
  },
  heroCard: {
    flex: 1,
    borderRadius: OrchShapes.large,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    gap: 10,
    overflow: 'hidden',
  },
  iconTile: {
    width: 44,
    height: 44,
    borderRadius: OrchShapes.medium,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledCard: {
    opacity: 0.45,
  },
  actionList: {
    borderRadius: OrchShapes.large,
    overflow: 'hidden',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  actionText: {
    flex: 1,
    gap: 2,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 66,
  },
  pressed: {
    opacity: 0.85,
  },
});
