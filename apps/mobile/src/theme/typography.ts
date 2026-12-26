import type { TextStyle } from 'react-native';

export const FontFamilies = {
  MonaSans: 'mona_sans',
  HubotSans: 'hubot_sans',
  MonaspaceRegular: 'monaspace_neon_regular',
  MaterialSymbols: 'material_symbols_rounded',
} as const;

type OrchFontStyle = TextStyle & {
  fontFamily: string;
  fontWeight: '400';
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
};

function hubot(
  weight: 600 | 700 | 800,
  fontSize: number,
  lineHeight: number,
  letterSpacing: number,
): OrchFontStyle {
  return {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '400',
    fontVariationSettings: `'wght' ${weight}, 'wdth' 108`,
    fontSize,
    lineHeight,
    letterSpacing,
  } as OrchFontStyle;
}

function mona(
  weight: 400 | 500 | 600 | 700,
  fontSize: number,
  lineHeight: number,
  letterSpacing = 0,
): OrchFontStyle {
  return {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontVariationSettings: `'wght' ${weight}`,
    fontSize,
    lineHeight,
    letterSpacing,
  } as OrchFontStyle;
}

export const CodeTextStyle: TextStyle = {
  fontFamily: FontFamilies.MonaspaceRegular,
  fontWeight: '400',
  fontSize: 12.5,
  lineHeight: 20,
  letterSpacing: 0,
};

export const OrchTextStyles = {
  displayMedium: hubot(800, 40, 43, -1.2),
  displaySmall: hubot(700, 30, 36, -0.6),
  headlineSmall: hubot(700, 22, 28, -0.22),
  titleLarge: mona(600, 18, 24),
  titleMedium: mona(600, 16.5, 22),
  titleSmall: mona(600, 15, 21),
  bodyLarge: mona(400, 16, 24),
  bodyMedium: mona(400, 15, 22),
  bodySmall: mona(400, 13.5, 18),
  labelLarge: mona(600, 15, 20),
  labelMedium: mona(500, 13.5, 18),
  labelSmall: mona(500, 12, 16),
  BoldInline: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontVariationSettings: "'wght' 700",
  } as TextStyle,
  LabelSmallTabular: {
    ...mona(500, 12, 16),
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
};
