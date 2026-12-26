import React, { createContext, useContext, useEffect, useMemo } from 'react';
import { useColorScheme, useWindowDimensions } from 'react-native';
import * as SystemUI from 'expo-system-ui';
import {
  DarkOrchColors,
  DarkScheme,
  LightOrchColors,
  LightScheme,
  type OrchColorScheme,
  type OrchExtraColors,
} from './colors';

export type ThemeMode = 'system' | 'light' | 'dark';

export const OrchDimens = {
  ContentMaxWidth: 720,
  SupportingPaneWidth: 400,
  DockGutter: 10,
  DockPadding: {
    paddingLeft: 10,
    paddingRight: 10,
    paddingTop: 6,
    paddingBottom: 4,
  },
  DockMaxWidth: 740,
  ListBottom: 88,
  PageGutter: 20,
  SheetTopRadius: 28,
  isExpandedLayout(width: number, height: number): boolean {
    return width >= 840 && height >= 480;
  },
} as const;

export const OrchShapes = {
  extraSmall: 6,
  small: 10,
  medium: 14,
  large: 18,
  largeIncreased: 22,
  extraLarge: 28,
  extraLargeIncreased: 32,
  extraExtraLarge: 48,
  sheetTop: 28,
} as const;

interface OrchThemeContextValue {
  dark: boolean;
  mode: ThemeMode;
  colors: OrchColorScheme;
  extra: OrchExtraColors;
}

const OrchThemeContext = createContext<OrchThemeContextValue>({
  dark: true,
  mode: 'system',
  colors: DarkScheme,
  extra: DarkOrchColors,
});

export function OrchThemeProvider({
  mode,
  children,
}: {
  mode: ThemeMode;
  children: React.ReactNode;
}) {
  const systemScheme = useColorScheme();
  const dark =
    mode === 'dark' ? true : mode === 'light' ? false : systemScheme !== 'light';

  const value = useMemo<OrchThemeContextValue>(() => {
    const colors = dark ? DarkScheme : LightScheme;
    const extra = dark ? DarkOrchColors : LightOrchColors;
    return { dark, mode, colors, extra };
  }, [dark, mode]);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(value.colors.background).catch(() => {});
  }, [value.colors.background]);

  return (
    <OrchThemeContext.Provider value={value}>
      {children}
    </OrchThemeContext.Provider>
  );
}

export function useOrchTheme(): OrchThemeContextValue {
  return useContext(OrchThemeContext);
}

export function useOrchAdaptiveInfo() {
  const { width, height } = useWindowDimensions();
  const expanded = OrchDimens.isExpandedLayout(width, height);
  return {
    width,
    height,
    expanded,
  };
}
