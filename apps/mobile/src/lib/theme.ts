import { DarkTheme, DefaultTheme, type Theme } from '@react-navigation/native';
import { useWindowDimensions } from 'react-native';
import { Uniwind, useUniwind } from 'uniwind';

export type ThemeMode = 'system' | 'light' | 'dark';

export const LAYOUT = {
  CONTENT_MAX_WIDTH: 720,
  SUPPORTING_PANE_WIDTH: 400,
  DOCK_MAX_WIDTH: 740,
  LIST_BOTTOM_PAD: 88,
  SHEET_TOP_RADIUS: 28,
  isExpandedLayout(width: number, height: number): boolean {
    return width >= 840 && height >= 480;
  },
} as const;

export interface SyntaxPalette {
  comment: string;
  keyword: string;
  string: string;
  function: string;
  constant: string;
  type: string;
  tag: string;
  punctuation: string;
}

const THEME = {
  light: {
    background: '#FBF9F7',
    foreground: '#1C1715',
    popover: '#FFFFFF',
    primary: '#BF350B',
    destructive: '#D3264E',
    border: '#E6E1DC',
    input: '#C7BFB8',
    mutedForeground: '#6B625C',
    surfaceLow: '#FFFFFF',
    surfaceHigh: '#E6E1DC',
    warning: '#CC3A0E',
    inlineCode: '#B33D14',
    scrim: 'rgba(28, 23, 21, 0.36)',
    terminal: '#0B0A09',
    terminalForeground: '#EDE8E4',
    syntax: {
      comment: '#6B625C',
      keyword: '#C2410C',
      string: '#167A3E',
      function: '#1F55C9',
      constant: '#7442D6',
      type: '#9A5A00',
      tag: '#0F7B6C',
      punctuation: '#6B625C',
    } satisfies SyntaxPalette,
  },
  dark: {
    background: '#0E0D0C',
    foreground: '#F6F3F0',
    popover: '#171513',
    primary: '#FC461A',
    destructive: '#FF5C78',
    border: '#24211F',
    input: '#3E3936',
    mutedForeground: '#ADA6A1',
    surfaceLow: '#171513',
    surfaceHigh: '#24211F',
    warning: '#FF8462',
    inlineCode: '#FFB59B',
    scrim: 'rgba(0, 0, 0, 0.62)',
    terminal: '#0B0A09',
    terminalForeground: '#EDE8E4',
    syntax: {
      comment: '#ADA6A1',
      keyword: '#FF9F80',
      string: '#A9DDB0',
      function: '#93C8FF',
      constant: '#CDB2FF',
      type: '#F2C56B',
      tag: '#7EE7B8',
      punctuation: '#B5ADA7',
    } satisfies SyntaxPalette,
  },
} as const;

export const NAV_THEME: Record<'light' | 'dark', Theme> = {
  light: {
    ...DefaultTheme,
    colors: {
      background: THEME.light.background,
      border: THEME.light.border,
      card: THEME.light.background,
      notification: THEME.light.destructive,
      primary: THEME.light.primary,
      text: THEME.light.foreground,
    },
  },
  dark: {
    ...DarkTheme,
    colors: {
      background: THEME.dark.background,
      border: THEME.dark.border,
      card: THEME.dark.background,
      notification: THEME.dark.destructive,
      primary: THEME.dark.primary,
      text: THEME.dark.foreground,
    },
  },
};

export const FONT_MONO = 'monaspace_neon_regular';

export function useAppTheme() {
  const { theme } = useUniwind();
  const isDark = theme === 'dark';
  return {
    isDark,
    scheme: (isDark ? 'dark' : 'light') as 'dark' | 'light',
    colors: isDark ? THEME.dark : THEME.light,
  };
}

export function applyUniwindTheme(mode: ThemeMode): void {
  Uniwind.setTheme(mode);
}

export function useAdaptiveLayout() {
  const { width, height } = useWindowDimensions();
  return {
    width,
    height,
    expanded: LAYOUT.isExpandedLayout(width, height),
  };
}
