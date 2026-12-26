import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import {
  ChevronRight,
  Cpu,
  FileText,
  Image as ImageIcon,
} from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Separator } from '@/components/ui/separator';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { useActiveChatModel } from '@/data/selectors';
import { useSessionStore } from '@/data/sessionStore';
import { CameraIcon } from '@/icons/BrandSvgs';
import { useAppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';

export function AttachmentSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();

  const showSnackbar = useSessionStore((s) => s.showSnackbar);
  const attachFile = useChatStore((s) => s.attachFile);
  const { model, modelId, thinkingLevel } = useActiveChatModel();
  const [error, setError] = useState<string | null>(null);

  const supportsImages = model?.modalities?.image ?? true;
  const modelLabel = model?.name ?? modelId;
  const thinkingLabel =
    thinkingLevel.charAt(0).toUpperCase() + thinkingLevel.slice(1);

  const handleCamera = async () => {
    if (!supportsImages) {
      setError(`${modelLabel} does not support images.`);
      return;
    }
    setError(null);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setError('Camera permission is required.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (res.canceled || !res.assets[0]) return;
      navigation.goBack();
      const asset = res.assets[0];
      try {
        await attachFile({
          uri: asset.uri,
          name: asset.fileName ?? `photo_${Date.now()}.jpg`,
          mime: asset.mimeType ?? 'image/jpeg',
          sizeBytes: asset.fileSize,
        });
      } catch (err) {
        showSnackbar(err instanceof Error ? err.message : 'Failed to attach photo');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Camera capture failed');
    }
  };

  const handlePhotos = async () => {
    if (!supportsImages) {
      setError(`${modelLabel} does not support images.`);
      return;
    }
    setError(null);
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
      setError(err instanceof Error ? err.message : 'Failed to attach image');
    }
  };

  const handleFiles = async () => {
    setError(null);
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
      setError(err instanceof Error ? err.message : 'Failed to attach file');
    }
  };

  return (
    <View
      className="bg-popover pt-1.5"
      style={{ paddingBottom: Math.max(20, insets.bottom + 12) }}
    >
      <SheetHeader title="Add to prompt" />

      <View className="gap-3 px-5">
        {error ? (
          <NoticeBanner
            tone="error"
            message={error}
            actionLabel="Dismiss"
            onAction={() => setError(null)}
          />
        ) : null}

        <View className="flex-row gap-2.5">
          <Pressable
            onPress={() => void handleCamera()}
            accessibilityRole="button"
            accessibilityLabel="Take photo with camera"
            accessibilityState={{ disabled: !supportsImages }}
            className={cn(
              'bg-surface-high flex-1 items-center justify-center gap-2 overflow-hidden rounded-2xl py-4.5 active:opacity-85',
              !supportsImages && 'opacity-45'
            )}
          >
            <CameraIcon size={26} color={colors.primary} />
            <Text className="text-foreground text-[15px] font-semibold">Camera</Text>
          </Pressable>

          <Pressable
            onPress={() => void handlePhotos()}
            accessibilityRole="button"
            accessibilityLabel="Choose photos from library"
            accessibilityState={{ disabled: !supportsImages }}
            className={cn(
              'bg-surface-high flex-1 items-center justify-center gap-2 overflow-hidden rounded-2xl py-4.5 active:opacity-85',
              !supportsImages && 'opacity-45'
            )}
          >
            <Icon as={ImageIcon} className="text-warning size-6.5" />
            <Text className="text-foreground text-[15px] font-semibold">Photos</Text>
          </Pressable>
        </View>

        {!supportsImages ? (
          <NoticeBanner
            tone="info"
            message={`${modelLabel} does not support images. Switch to a vision model for camera or photo uploads.`}
          />
        ) : null}

        <Card padding="none" className="rounded-2xl">
          <Pressable
            onPress={() => void handleFiles()}
            accessibilityRole="button"
            className="flex-row items-center gap-3.5 px-4 py-3.5 active:opacity-85"
          >
            <Icon as={FileText} className="text-success size-5.5" />
            <View className="flex-1 gap-0.5">
              <Text className="text-foreground text-[15px] font-semibold">
                Device files
              </Text>
              <Text className="text-muted-foreground text-xs">
                Documents, code, PDFs, or archives
              </Text>
            </View>
            <Icon as={ChevronRight} className="text-muted-foreground size-5" />
          </Pressable>

          <Separator />

          <Pressable
            onPress={() => navigation.replace('ModelSheet')}
            accessibilityRole="button"
            accessibilityLabel={`Model ${modelLabel}`}
            className="flex-row items-center gap-3.5 px-4 py-3.5 active:opacity-85"
          >
            <Icon as={Cpu} className="text-primary size-5.5" />
            <View className="flex-1 gap-0.5">
              <Text numberOfLines={1} className="text-foreground text-[15px] font-semibold">
                {modelLabel}
              </Text>
              <Text numberOfLines={1} className="text-muted-foreground text-xs">
                {model?.provider ? `${model.provider} · ` : ''}
                {thinkingLabel} reasoning
              </Text>
            </View>
            <Icon as={ChevronRight} className="text-muted-foreground size-5" />
          </Pressable>
        </Card>
      </View>
    </View>
  );
}
