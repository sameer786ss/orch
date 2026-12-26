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

export interface OrchColorScheme {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  inversePrimary: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  background: string;
  onBackground: string;
  surface: string;
  onSurface: string;
  surfaceVariant: string;
  onSurfaceVariant: string;
  surfaceTint: string;
  inverseSurface: string;
  inverseOnSurface: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  outline: string;
  outlineVariant: string;
  scrim: string;
  backdrop: string;
  surfaceBright: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  surfaceContainerLow: string;
  surfaceContainerLowest: string;
  surfaceDim: string;
  surfaceDisabled: string;
  onSurfaceDisabled: string;
  elevation: {
    level0: string;
    level1: string;
    level2: string;
    level3: string;
    level4: string;
    level5: string;
  };
}

export interface OrchExtraColors {
  success: string;
  inlineCode: string;
  avatar: string;
  syntax: SyntaxPalette;
}

export const DarkScheme: OrchColorScheme = {
  primary: '#FC461A',
  onPrimary: '#190A04',
  primaryContainer: '#2E1810',
  onPrimaryContainer: '#FF8462',
  inversePrimary: '#BF350B',
  secondary: '#FF8462',
  onSecondary: '#0E0D0C',
  secondaryContainer: '#24211F',
  onSecondaryContainer: '#F6F3F0',
  tertiary: '#46D486',
  onTertiary: '#0E0D0C',
  tertiaryContainer: '#24211F',
  onTertiaryContainer: '#46D486',
  background: '#0E0D0C',
  onBackground: '#F6F3F0',
  surface: '#0E0D0C',
  onSurface: '#F6F3F0',
  surfaceVariant: '#24211F',
  onSurfaceVariant: '#ADA6A1',
  surfaceTint: '#FC461A',
  inverseSurface: '#F6F3F0',
  inverseOnSurface: '#0E0D0C',
  error: '#FF5C78',
  onError: '#2B0A11',
  errorContainer: '#331519',
  onErrorContainer: '#FF5C78',
  outline: '#3E3936',
  outlineVariant: '#24211F',
  scrim: 'rgba(0, 0, 0, 0.62)',
  backdrop: 'rgba(0, 0, 0, 0.62)',
  surfaceBright: '#24211F',
  surfaceContainer: '#191715',
  surfaceContainerHigh: '#24211F',
  surfaceContainerHighest: '#2F2B29',
  surfaceContainerLow: '#171513',
  surfaceContainerLowest: '#0E0D0C',
  surfaceDim: '#0E0D0C',
  surfaceDisabled: 'rgba(246, 243, 240, 0.12)',
  onSurfaceDisabled: 'rgba(246, 243, 240, 0.38)',
  elevation: {
    level0: 'transparent',
    level1: '#171513',
    level2: '#191715',
    level3: '#24211F',
    level4: '#292523',
    level5: '#2F2B29',
  },
};

export const DarkOrchColors: OrchExtraColors = {
  success: '#46D486',
  inlineCode: '#FFB59B',
  avatar: '#3E6E68',
  syntax: {
    comment: '#ADA6A1',
    keyword: '#FF9F80',
    string: '#A9DDB0',
    function: '#93C8FF',
    constant: '#CDB2FF',
    type: '#F2C56B',
    tag: '#7EE7B8',
    punctuation: '#B5ADA7',
  },
};

export const LightScheme: OrchColorScheme = {
  primary: '#BF350B',
  onPrimary: '#FFFFFF',
  primaryContainer: '#FCE6DD',
  onPrimaryContainer: '#A52A06',
  inversePrimary: '#FF8462',
  secondary: '#CC3A0E',
  onSecondary: '#FBF9F7',
  secondaryContainer: '#E6E1DC',
  onSecondaryContainer: '#1C1715',
  tertiary: '#096D3E',
  onTertiary: '#FBF9F7',
  tertiaryContainer: '#E6E1DC',
  onTertiaryContainer: '#096D3E',
  background: '#FBF9F7',
  onBackground: '#1C1715',
  surface: '#FBF9F7',
  onSurface: '#1C1715',
  surfaceVariant: '#E6E1DC',
  onSurfaceVariant: '#6B625C',
  surfaceTint: '#BF350B',
  inverseSurface: '#1C1715',
  inverseOnSurface: '#FBF9F7',
  error: '#D3264E',
  onError: '#FFFFFF',
  errorContainer: '#FBE3E8',
  onErrorContainer: '#B3163D',
  outline: '#C7BFB8',
  outlineVariant: '#E6E1DC',
  scrim: 'rgba(28, 23, 21, 0.36)',
  backdrop: 'rgba(28, 23, 21, 0.36)',
  surfaceBright: '#FFFFFF',
  surfaceContainer: '#F0ECE8',
  surfaceContainerHigh: '#E6E1DC',
  surfaceContainerHighest: '#DBD4CE',
  surfaceContainerLow: '#FFFFFF',
  surfaceContainerLowest: '#FBF9F7',
  surfaceDim: '#F0ECE8',
  surfaceDisabled: 'rgba(28, 23, 21, 0.12)',
  onSurfaceDisabled: 'rgba(28, 23, 21, 0.38)',
  elevation: {
    level0: 'transparent',
    level1: '#FFFFFF',
    level2: '#F0ECE8',
    level3: '#E6E1DC',
    level4: '#E0DAD4',
    level5: '#DBD4CE',
  },
};

export const LightOrchColors: OrchExtraColors = {
  success: '#096D3E',
  inlineCode: '#B33D14',
  avatar: '#3E6E68',
  syntax: {
    comment: '#6B625C',
    keyword: '#C2410C',
    string: '#167A3E',
    function: '#1F55C9',
    constant: '#7442D6',
    type: '#9A5A00',
    tag: '#0F7B6C',
    punctuation: '#6B625C',
  },
};

export const TerminalBackground = '#0B0A09';
export const TerminalForeground = '#EDE8E4';

export const OfficeWord = '#2F6FD1';
export const OfficeExcel = '#1D8A4F';
export const OfficePowerPoint = '#D0532F';
