import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Surface, Text } from 'react-native-paper';
import { OrchTile } from '../Identity';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useAppStore } from '../../data/appStore';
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
  const { attachFile, showSnackbar } = useAppStore();

  const handleCamera = async () => {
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
    onDismiss();
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        quality: 0.92,
      });
      if (res.canceled) return;
      for (const asset of res.assets) {
        await attachFile({
          uri: asset.uri,
          name: asset.fileName ?? `image_${Date.now()}.jpg`,
          mime: asset.mimeType ?? 'image/jpeg',
          sizeBytes: asset.fileSize,
        });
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
      for (const asset of res.assets) {
        await attachFile({
          uri: asset.uri,
          name: asset.name,
          mime: asset.mimeType,
          sizeBytes: asset.size,
        });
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
          style={styles.tileCard}
        >
          <Pressable onPress={() => void handleCamera()} style={styles.tileTap}>
            <OrchTile glyph={Symbols.PhotoCamera} color={colors.primary} size={44} />
            <Text style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}>
              Camera
            </Text>
          </Pressable>
        </Surface>

        <Surface
          elevation={0}
          backgroundColor={colors.surfaceContainerHigh}
          borderRadius={OrchShapes.large}
          style={styles.tileCard}
        >
          <Pressable onPress={() => void handlePhotos()} style={styles.tileTap}>
            <OrchTile glyph={Symbols.Image} color={colors.secondary} size={44} />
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
  tileTap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    gap: 8,
  },
});
