import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Surface, Text } from 'react-native-paper';
import { OrchTile } from '../Identity';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useChatStore } from '../../data/chatStore';
import { useSessionStore } from '../../data/sessionStore';
import { CameraIcon } from '../../icons/BrandSvgs';
import { Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function AttachmentSheet({
  visible,
  onDismiss,
  onBrowseWorkspaceFiles,
}: {
  visible: boolean;
  onDismiss: () => void;
  onBrowseWorkspaceFiles?: () => void;
}) {
  const { colors } = useOrchTheme();
  const showSnackbar = useSessionStore((s) => s.showSnackbar);
  const models = useSessionStore((s) => s.models);
  const threads = useSessionStore((s) => s.threads);
  const defaultModelId = useSessionStore((s) => s.defaultModelId);

  const attachFile = useChatStore((s) => s.attachFile);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const draftModelId = useChatStore((s) => s.draftModelId);

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) ?? null
    : null;
  const activeModelId = activeThread?.modelId ?? draftModelId ?? defaultModelId;
  const activeModel = models.find((m) => m.id === activeModelId) ?? null;
  const supportsImages = activeModel?.modalities?.image ?? true;

  const warnUnsupportedImage = () => {
    showSnackbar(`${activeModel?.name ?? 'Current model'} does not support images`);
  };

  const handleCamera = async () => {
    if (!supportsImages) {
      warnUnsupportedImage();
      return;
    }
    onDismiss();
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
      warnUnsupportedImage();
      return;
    }
    onDismiss();
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        quality: 0.92,
      });
      if (res.canceled) return;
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
    onDismiss();
    try {
      const res = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (res.canceled) return;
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

  return (
    <OrchSheet visible={visible} onDismiss={onDismiss}>
      <OrchSheetHeader title="Attach" />
      <View style={styles.grid}>
        <Surface
          elevation={0}
          backgroundColor={colors.surfaceContainerHigh}
          borderRadius={OrchShapes.large}
          style={[styles.tileCard, !supportsImages && styles.tileDisabled]}
        >
          <Pressable onPress={() => void handleCamera()} style={styles.tileTap}>
            <View
              style={[
                styles.cameraTile,
                { backgroundColor: `${colors.primary}1F` },
              ]}
            >
              <CameraIcon size={22} color={colors.primary} />
            </View>
            <Text style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}>
              Camera
            </Text>
          </Pressable>
        </Surface>

        <Surface
          elevation={0}
          backgroundColor={colors.surfaceContainerHigh}
          borderRadius={OrchShapes.large}
          style={[styles.tileCard, !supportsImages && styles.tileDisabled]}
        >
          <Pressable onPress={() => void handlePhotos()} style={styles.tileTap}>
            <OrchTile glyph={Symbols.PhotoLibrary} color={colors.secondary} size={44} />
            <Text style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}>
              Photos
            </Text>
          </Pressable>
        </Surface>

        <Surface
          elevation={0}
          backgroundColor={colors.surfaceContainerHigh}
          borderRadius={OrchShapes.large}
          style={styles.tileCard}
        >
          <Pressable onPress={() => void handleFiles()} style={styles.tileTap}>
            <OrchTile glyph={Symbols.Description} color={colors.tertiary} size={44} />
            <Text style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}>
              Files
            </Text>
          </Pressable>
        </Surface>

        {onBrowseWorkspaceFiles ? (
          <Surface
            elevation={0}
            backgroundColor={colors.surfaceContainerHigh}
            borderRadius={OrchShapes.large}
            style={styles.tileCard}
          >
            <Pressable
              onPress={() => {
                onDismiss();
                onBrowseWorkspaceFiles();
              }}
              style={styles.tileTap}
            >
              <OrchTile
                glyph={Symbols.FolderOpen}
                color={colors.onSurfaceVariant}
                size={44}
              />
              <Text style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}>
                Workspace
              </Text>
            </Pressable>
          </Surface>
        ) : null}
      </View>
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 10,
  },
  tileCard: {
    flex: 1,
    minWidth: '45%',
    borderRadius: OrchShapes.large,
    overflow: 'hidden',
  },
  tileDisabled: {
    opacity: 0.45,
  },
  cameraTile: {
    width: 44,
    height: 44,
    borderRadius: OrchShapes.medium,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileTap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    gap: 8,
  },
});
