import { fileExt } from '@orch/api-client/pure';
import { Image } from 'expo-image';
import React, { useMemo } from 'react';
import type { ImageStyle, StyleProp } from 'react-native';
import symbolIndex from '../../assets/symbols/index.json';
import { OfficeExcel, OfficePowerPoint, OfficeWord } from '../theme/colors';
import { Symbol, Symbols } from './Symbols';

interface SymbolIconIndex {
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  defaultFile: string;
  defaultFolder: string;
  defaultFolderOpened: string;
}

const INDEX = symbolIndex as SymbolIconIndex;

const OFFICE_EXTENSIONS: Record<string, { glyph: string; tint: string }> = {
  doc: { glyph: Symbols.Description, tint: OfficeWord },
  docx: { glyph: Symbols.Description, tint: OfficeWord },
  xls: { glyph: Symbols.Table, tint: OfficeExcel },
  xlsx: { glyph: Symbols.Table, tint: OfficeExcel },
  xlsm: { glyph: Symbols.Table, tint: OfficeExcel },
  ods: { glyph: Symbols.Table, tint: OfficeExcel },
  ppt: { glyph: Symbols.Slideshow, tint: OfficePowerPoint },
  pptx: { glyph: Symbols.Slideshow, tint: OfficePowerPoint },
};

function extractBaseName(rawName: string): string {
  const trimmed = rawName.trim().replace(/[/\\]+$/, '');
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function resolveSymbolSlug(rawName: string, isDir: boolean, opened: boolean): string {
  const base = extractBaseName(rawName);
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
  if (!isDir) {
    const ext = fileExt(extractBaseName(name));
    const office = OFFICE_EXTENSIONS[ext];
    if (office) {
      return (
        <Symbol
          glyph={office.glyph}
          color={office.tint}
          size={size}
          accessibilityLabel={accessibilityLabel}
        />
      );
    }
  }

  const slug = useMemo(() => resolveSymbolSlug(name, isDir, opened), [name, isDir, opened]);

  return (
    <Image
      source={{ uri: `file:///android_asset/symbols/${slug}.svg` }}
      contentFit="contain"
      accessibilityLabel={accessibilityLabel}
      style={[{ width: size, height: size }, style]}
    />
  );
}
