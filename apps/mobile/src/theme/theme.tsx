import React, { createContext, useContext, useMemo } from 'react';
import { useColorScheme, useWindowDimensions } from 'react-native';
import {
  DarkTheme as PaperDarkTheme,
  LightTheme as PaperLightTheme,
  PaperProvider,
  configureFonts,
  type Theme as PaperTheme,
} from 'react-native-paper';
import {
  DarkOrchColors,
  DarkScheme,
  LightOrchColors,
  LightScheme,
  type OrchColorScheme,
  type OrchExtraColors,
} from './colors';
import { OrchTypeScale, type OrchTextStyleName } from './typography';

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
  ListBottom: 12,
  PageGutter: 20,
  RowGutter: 22,
  GroupGutter: 16,
  SheetTopRadius: 32,
  /**
   * Expanded layout threshold matching WindowWidthSizeClass.Expanded
   * (>= 840dp width) with non-compact height (>= 480dp).
   */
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
  sheetTop: 32,
} as const;

const configuredFonts = configureFonts({
  config: OrchTypeScale as unknown as Partial<Record<OrchTextStyleName, any>>,
});

function buildPaperTheme(dark: boolean, scheme: OrchColorScheme): PaperTheme {
  const base = dark ? PaperDarkTheme : PaperLightTheme;
  return {
    ...base,
    dark,
    colors: {
      ...base.colors,
      primary: scheme.primary,
      onPrimary: scheme.onPrimary,
      primaryContainer: scheme.primaryContainer,
      onPrimaryContainer: scheme.onPrimaryContainer,
      inversePrimary: scheme.inversePrimary,
      secondary: scheme.secondary,
      onSecondary: scheme.onSecondary,
      secondaryContainer: scheme.secondaryContainer,
      onSecondaryContainer: scheme.onSecondaryContainer,
      tertiary: scheme.tertiary,
      onTertiary: scheme.onTertiary,
      tertiaryContainer: scheme.tertiaryContainer,
      onTertiaryContainer: scheme.onTertiaryContainer,
      background: scheme.background,
      onBackground: scheme.onBackground,
      surface: scheme.surface,
      onSurface: scheme.onSurface,
      surfaceVariant: scheme.surfaceVariant,
      onSurfaceVariant: scheme.onSurfaceVariant,
      inverseSurface: scheme.inverseSurface,
      inverseOnSurface: scheme.inverseOnSurface,
      error: scheme.error,
      onError: scheme.onError,
      errorContainer: scheme.errorContainer,
      onErrorContainer: scheme.onErrorContainer,
      outline: scheme.outline,
      outlineVariant: scheme.outlineVariant,
      scrim: scheme.scrim,
      surfaceBright: scheme.surfaceBright,
      surfaceContainer: scheme.surfaceContainer,
      surfaceContainerHigh: scheme.surfaceContainerHigh,
      surfaceContainerHighest: scheme.surfaceContainerHighest,
      surfaceContainerLow: scheme.surfaceContainerLow,
      surfaceContainerLowest: scheme.surfaceContainerLowest,
      surfaceDim: scheme.surfaceDim,
      elevation: scheme.elevation,
    },
    fonts: configuredFonts,
    shapes: {
      corner: {
        extraSmall: OrchShapes.extraSmall,
        small: OrchShapes.small,
        medium: OrchShapes.medium,
        large: OrchShapes.large,
        largeIncreased: OrchShapes.largeIncreased,
        extraLarge: OrchShapes.extraLarge,
        extraLargeIncreased: OrchShapes.extraLargeIncreased,
        extraExtraLarge: OrchShapes.extraExtraLarge,
      },
    },
  };
}

export const OrchDarkPaperTheme = buildPaperTheme(true, DarkScheme);
export const OrchLightPaperTheme = buildPaperTheme(false, LightScheme);

export interface OrchThemeContextValue {
  dark: boolean;
  mode: ThemeMode;
  colors: OrchColorScheme;
  extra: OrchExtraColors;
  paperTheme: PaperTheme;
}

const OrchThemeContext = createContext<OrchThemeContextValue>({
  dark: true,
  mode: 'system',
  colors: DarkScheme,
  extra: DarkOrchColors,
  paperTheme: OrchDarkPaperTheme,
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
    const paperTheme = dark ? OrchDarkPaperTheme : OrchLightPaperTheme;
    return { dark, mode, colors, extra, paperTheme };
  }, [dark, mode]);

  return (
    <OrchThemeContext.Provider value={value}>
      <PaperProvider theme={value.paperTheme}>{children}</PaperProvider>
    </OrchThemeContext.Provider>
  );
}

/**
 * Forces dark palette for overlays such as zoomed image viewer / dark sheets.
 */
export function OrchDarkColorsOverlay({ children }: { children: React.ReactNode }) {
  const value = useMemo<OrchThemeContextValue>(
    () => ({
      dark: true,
      mode: 'dark',
      colors: DarkScheme,
      extra: DarkOrchColors,
      paperTheme: OrchDarkPaperTheme,
    }),
    [],
  );

  return (
    <OrchThemeContext.Provider value={value}>
      <PaperProvider theme={OrchDarkPaperTheme}>{children}</PaperProvider>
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
