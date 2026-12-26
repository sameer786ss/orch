import React from 'react';
import { I18nManager, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { FontFamilies } from '../theme/typography';

export const Symbols = {
  Add: '\uE145',
  AlternateEmail: '\uE0E6',
  ArrowBack: '\uE5C4',
  ArrowDownward: '\uE5DB',
  ArrowUpward: '\uE5D8',
  BarChart: '\uE26B',
  BrightnessAuto: '\uE1AB',
  Check: '\uE668',
  CheckCircle: '\uF0BE',
  Checklist: '\uE6B1',
  ChevronRight: '\uE5CC',
  Circle: '\uEF4A',
  Close: '\uE5CD',
  Cloud: '\uF15C',
  Compress: '\uE94D',
  ContentCopy: '\uE14D',
  Contrast: '\uEB37',
  DarkMode: '\uE51C',
  Delete: '\uE92E',
  DeployedCode: '\uF720',
  Description: '\uE873',
  Download: '\uF090',
  Downloading: '\uF001',
  Edit: '\uF097',
  Error: '\uF8B6',
  ExpandLess: '\uE5CE',
  ExpandMore: '\uE5CF',
  Extension: '\uE87B',
  Folder: '\uE2C7',
  FolderOpen: '\uE2C8',
  Forum: '\uE0BF',
  Help: '\uE8FD',
  Home: '\uE88A',
  Image: '\uE3F4',
  Info: '\uE88E',
  InkEraser: '\uE6D0',
  Language: '\uEA07',
  LightMode: '\uE518',
  Lightbulb: '\uE90F',
  Link: '\uE250',
  Logout: '\uE9BA',
  Memory: '\uE322',
  MenuBook: '\uEA19',
  Mic: '\uE31D',
  MoreHoriz: '\uE5D3',
  MoreVert: '\uE5D4',
  Notifications: '\uE7F5',
  OpenInNew: '\uE89E',
  Palette: '\uE40A',
  PhotoCamera: '\uE412',
  PhotoLibrary: '\uE413',
  PowerSettingsNew: '\uF8C7',
  Psychology: '\uEA4A',
  Public: '\uE80B',
  RadioButtonUnchecked: '\uE836',
  Refresh: '\uE5D5',
  Search: '\uEF7A',
  Shield: '\uE9E0',
  Slideshow: '\uE41B',
  Stacks: '\uF500',
  Stop: '\uE047',
  Table: '\uF191',
  Terminal: '\uEB8E',
  Visibility: '\uE8F4',
  Warning: '\uF083',
} as const;

export interface SymbolProps {
  glyph: string;
  size?: number;
  color?: string;
  filled?: boolean;
  autoMirror?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function Symbol({
  glyph,
  size = 22,
  color = '#FFFFFF',
  filled = false,
  autoMirror = false,
  accessibilityLabel,
  style,
}: SymbolProps) {
  const mirror = autoMirror && I18nManager.isRTL;
  const textStyle: TextStyle = {
    fontFamily: FontFamilies.MaterialSymbols,
    fontSize: size,
    lineHeight: size,
    color,
    textAlign: 'center',
    includeFontPadding: false,
    fontVariationSettings: filled ? "'FILL' 1" : "'FILL' 0",
  } as TextStyle;

  return (
    <View
      accessible={Boolean(accessibilityLabel)}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.box,
        { width: size, height: size },
        mirror && styles.mirrored,
        style,
      ]}
    >
      <Text allowFontScaling={false} maxFontSizeMultiplier={1} style={textStyle}>
        {glyph}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  mirrored: {
    transform: [{ scaleX: -1 }],
  },
});
