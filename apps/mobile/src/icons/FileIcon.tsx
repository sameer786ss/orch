import { basenameOfPath, fileExt } from '@orch/api-client/pure';
import { Image } from 'expo-image';
import { FileText, Presentation, Table2, type LucideIcon } from 'lucide-react-native';
import React, { useMemo } from 'react';
import type { ImageStyle, StyleProp } from 'react-native';
import symbolIndex from '../../assets/symbols/index.json';
import { Icon } from '@/components/ui/icon';
import { useAppTheme } from '@/lib/theme';

interface SymbolIconIndex {
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  defaultFile: string;
  defaultFolder: string;
  defaultFolderOpened: string;
}

const INDEX = symbolIndex as SymbolIconIndex;

const OFFICE_EXTENSIONS: Record<string, { icon: LucideIcon; key: 'officeWord' | 'officeExcel' | 'officePowerPoint' }> = {
  doc: { icon: FileText, key: 'officeWord' },
  docx: { icon: FileText, key: 'officeWord' },
  xls: { icon: Table2, key: 'officeExcel' },
  xlsx: { icon: Table2, key: 'officeExcel' },
  xlsm: { icon: Table2, key: 'officeExcel' },
  ods: { icon: Table2, key: 'officeExcel' },
  ppt: { icon: Presentation, key: 'officePowerPoint' },
  pptx: { icon: Presentation, key: 'officePowerPoint' },
};

export function resolveSymbolSlug(rawName: string, isDir: boolean, opened: boolean): string {
  const base = basenameOfPath(rawName);
  const lower = base.toLowerCase();
  if (isDir) {
    return INDEX.folderNames[lower] ?? (opened ? INDEX.defaultFolderOpened : INDEX.defaultFolder);
  }
  if (!lower) return INDEX.defaultFile;
  if (INDEX.fileNames[lower]) return INDEX.fileNames[lower];

  const parts = lower.split('.');
  let extKey = '';
  if (parts.length > 1 && !(parts.length === 2 && parts[0] === '')) {
    let matched: string | undefined;
    for (let i = parts.length - 2; i >= 0; i--) {
      const candidate = parts.slice(i).join('.');
      if (Object.prototype.hasOwnProperty.call(INDEX.fileExtensions, candidate)) {
        matched = candidate;
        break;
      }
    }
    extKey = matched ?? parts[parts.length - 1] ?? '';
  }
  return INDEX.fileExtensions[extKey] ?? INDEX.defaultFile;
}

export interface FileIconProps {
  name: string;
  isDir?: boolean;
  opened?: boolean;
  size?: number;
  accessibilityLabel?: string;
  style?: StyleProp<ImageStyle>;
}

export function FileIcon({
  name,
  isDir = false,
  opened = false,
  size = 16,
  accessibilityLabel,
  style,
}: FileIconProps) {
  const { colors } = useAppTheme();
  const slug = useMemo(() => resolveSymbolSlug(name, isDir, opened), [name, isDir, opened]);

  if (!isDir) {
    const ext = fileExt(basenameOfPath(name));
    const office = OFFICE_EXTENSIONS[ext];
    if (office) {
      return (
        <Icon
          as={office.icon}
          size={size}
          color={colors[office.key]}
          accessibilityLabel={accessibilityLabel}
        />
      );
    }
  }

  return (
    <Image
      source={{ uri: `file:///android_asset/symbols/${slug}.svg` }}
      contentFit="contain"
      accessibilityLabel={accessibilityLabel}
      style={[{ width: size, height: size }, style]}
    />
  );
}
