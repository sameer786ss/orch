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

export const THEME = {
  light: {
    background: '#FBF9F7',
    foreground: '#1C1715',
    card: '#F0ECE8',
    cardForeground: '#1C1715',
    popover: '#FFFFFF',
    popoverForeground: '#1C1715',
    primary: '#BF350B',
    primaryForeground: '#FFFFFF',
    primaryContainer: '#FCE6DD',
    primaryContainerForeground: '#A52A06',
    secondary: '#E6E1DC',
    secondaryForeground: '#1C1715',
    muted: '#E6E1DC',
    mutedForeground: '#6B625C',
    accent: '#DBD4CE',
    accentForeground: '#1C1715',
    destructive: '#D3264E',
    destructiveForeground: '#FFFFFF',
    destructiveContainer: '#FBE3E8',
    destructiveContainerForeground: '#B3163D',
    border: '#E6E1DC',
    input: '#C7BFB8',
    ring: '#BF350B',
    surface: '#F0ECE8',
    surfaceLow: '#FFFFFF',
    surfaceHigh: '#E6E1DC',
    surfaceHighest: '#DBD4CE',
    inverse: '#1C1715',
    inverseForeground: '#FBF9F7',
    success: '#096D3E',
    warning: '#CC3A0E',
    inlineCode: '#B33D14',
    avatar: '#3E6E68',
    terminal: '#0B0A09',
    terminalForeground: '#EDE8E4',
    terminalMuted: '#A9A29C',
    officeWord: '#2F6FD1',
    officeExcel: '#1D8A4F',
    officePowerPoint: '#D0532F',
    radius: '0.875rem',
    chart1: '#BF350B',
    chart2: '#096D3E',
    chart3: '#1F55C9',
    chart4: '#9A5A00',
    chart5: '#7442D6',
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
    card: '#191715',
    cardForeground: '#F6F3F0',
    popover: '#171513',
    popoverForeground: '#F6F3F0',
    primary: '#FC461A',
    primaryForeground: '#190A04',
    primaryContainer: '#2E1810',
    primaryContainerForeground: '#FF8462',
    secondary: '#24211F',
    secondaryForeground: '#F6F3F0',
    muted: '#24211F',
    mutedForeground: '#ADA6A1',
    accent: '#2F2B29',
    accentForeground: '#F6F3F0',
    destructive: '#FF5C78',
    destructiveForeground: '#2B0A11',
    destructiveContainer: '#331519',
    destructiveContainerForeground: '#FF5C78',
    border: '#24211F',
    input: '#3E3936',
    ring: '#FC461A',
    surface: '#191715',
    surfaceLow: '#171513',
    surfaceHigh: '#24211F',
    surfaceHighest: '#2F2B29',
    inverse: '#F6F3F0',
    inverseForeground: '#0E0D0C',
    success: '#46D486',
    warning: '#FF8462',
    inlineCode: '#FFB59B',
    avatar: '#3E6E68',
    terminal: '#0B0A09',
    terminalForeground: '#EDE8E4',
    terminalMuted: '#A9A29C',
    officeWord: '#2F6FD1',
    officeExcel: '#1D8A4F',
    officePowerPoint: '#D0532F',
    radius: '0.875rem',
    chart1: '#FC461A',
    chart2: '#46D486',
    chart3: '#93C8FF',
    chart4: '#F2C56B',
    chart5: '#CDB2FF',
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
