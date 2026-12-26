import type { TextStyle } from 'react-native';

export const FontFamilies = {
  MonaSans: 'mona_sans',
  HubotSans: 'hubot_sans',
  MonaspaceRegular: 'monaspace_neon_regular',
  MonaspaceSemiBold: 'monaspace_neon_semibold',
  MaterialSymbols: 'material_symbols_rounded',
} as const;

// Variable fonts (hubot_sans.ttf and mona_sans.ttf) default to wght=200 (ExtraLight).
// React Native Android passes fontVariationSettings directly to HarfBuzz/Skia via
// Paint.setFontVariationSettings, so keep fontWeight='400' to prevent faux-bold
// synthesis and drive the exact weight/width axes to match Compose Type.kt.
type OrchFontStyle = TextStyle & {
  fontFamily: string;
  fontWeight: '400';
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
};

function hubot(weight: 600 | 700 | 800, fontSize: number, lineHeight: number, letterSpacing: number): OrchFontStyle {
  return {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '400',
    fontVariationSettings: `'wght' ${weight}, 'wdth' 108`,
    fontSize,
    lineHeight,
    letterSpacing,
  } as OrchFontStyle;
}

function mona(weight: 400 | 500 | 600 | 700, fontSize: number, lineHeight: number, letterSpacing = 0): OrchFontStyle {
  return {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontVariationSettings: `'wght' ${weight}`,
    fontSize,
    lineHeight,
    letterSpacing,
  } as OrchFontStyle;
}

export const OrchTypeScale = {
  displayLarge: hubot(700, 48, 54, -1.4),
  displayMedium: hubot(800, 40, 43, -1.2),
  displaySmall: hubot(700, 30, 36, -0.6),
  headlineLarge: hubot(700, 32, 36, -0.64),
  headlineMedium: hubot(700, 26, 32, -0.4),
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
} satisfies Record<string, TextStyle>;

export type OrchTextStyleName = keyof typeof OrchTypeScale;

export const CodeTextStyle: TextStyle = {
  fontFamily: FontFamilies.MonaspaceRegular,
  fontWeight: '400',
  fontSize: 12.5,
  lineHeight: 20,
  letterSpacing: 0,
};

export const OrchTextStyles = {
  ...OrchTypeScale,
  BoldInline: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontVariationSettings: "'wght' 700",
  } as TextStyle,
  Status: {
    ...mona(500, 15, 22),
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
  StatusPlain: mona(500, 15, 22),
  RowTitle: mona(500, 16.5, 22),
  SectionLabel: mona(600, 13.5, 18),
  MetaTabular: {
    ...OrchTypeScale.labelMedium,
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
  LabelSmallTabular: {
    ...OrchTypeScale.labelSmall,
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
  CodeTabular: {
    ...CodeTextStyle,
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
  CodeSmall: {
    ...CodeTextStyle,
    fontSize: 12,
    lineHeight: 18,
  } satisfies TextStyle,
  KeyLabel: {
    ...CodeTextStyle,
    fontFamily: FontFamilies.MonaspaceSemiBold,
    fontWeight: '400',
    fontSize: 12.5,
  } satisfies TextStyle,
};
