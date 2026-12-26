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
  tertiary: string;
  background: string;
  onBackground: string;
  surface: string;
  onSurface: string;
  onSurfaceVariant: string;
  inverseSurface: string;
  inverseOnSurface: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  outline: string;
  outlineVariant: string;
  scrim: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  surfaceContainerLow: string;
  surfaceContainerLowest: string;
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
  tertiary: '#46D486',
  background: '#0E0D0C',
  onBackground: '#F6F3F0',
  surface: '#0E0D0C',
  onSurface: '#F6F3F0',
  onSurfaceVariant: '#ADA6A1',
  inverseSurface: '#F6F3F0',
  inverseOnSurface: '#0E0D0C',
  error: '#FF5C78',
  onError: '#2B0A11',
  errorContainer: '#331519',
  onErrorContainer: '#FF5C78',
  outline: '#3E3936',
  outlineVariant: '#24211F',
  scrim: 'rgba(0, 0, 0, 0.62)',
  surfaceContainer: '#191715',
  surfaceContainerHigh: '#24211F',
  surfaceContainerHighest: '#2F2B29',
  surfaceContainerLow: '#171513',
  surfaceContainerLowest: '#0E0D0C',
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
  tertiary: '#096D3E',
  background: '#FBF9F7',
  onBackground: '#1C1715',
  surface: '#FBF9F7',
  onSurface: '#1C1715',
  onSurfaceVariant: '#6B625C',
  inverseSurface: '#1C1715',
  inverseOnSurface: '#FBF9F7',
  error: '#D3264E',
  onError: '#FFFFFF',
  errorContainer: '#FBE3E8',
  onErrorContainer: '#B3163D',
  outline: '#C7BFB8',
  outlineVariant: '#E6E1DC',
  scrim: 'rgba(28, 23, 21, 0.36)',
  surfaceContainer: '#F0ECE8',
  surfaceContainerHigh: '#E6E1DC',
  surfaceContainerHighest: '#DBD4CE',
  surfaceContainerLow: '#FFFFFF',
  surfaceContainerLowest: '#FBF9F7',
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
