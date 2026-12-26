import type { TextStyle } from 'react-native';

export const FontFamilies = {
  MonaSans: 'mona_sans',
  HubotSans: 'hubot_sans',
  MonaspaceRegular: 'monaspace_neon_regular',
  MonaspaceSemiBold: 'monaspace_neon_semibold',
  MaterialSymbols: 'material_symbols_rounded',
} as const;

export const OrchTypeScale = {
  displayLarge: {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '700',
    fontSize: 48,
    lineHeight: 54,
    letterSpacing: -1.4,
  },
  displayMedium: {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '800',
    fontSize: 40,
    lineHeight: 43,
    letterSpacing: -1.2,
  },
  displaySmall: {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '700',
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.6,
  },
  headlineLarge: {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '700',
    fontSize: 32,
    lineHeight: 36,
    letterSpacing: -0.64,
  },
  headlineMedium: {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '700',
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  headlineSmall: {
    fontFamily: FontFamilies.HubotSans,
    fontWeight: '700',
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.22,
  },
  titleLarge: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '600',
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: 0,
  },
  titleMedium: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '600',
    fontSize: 16.5,
    lineHeight: 22,
    letterSpacing: 0,
  },
  titleSmall: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '600',
    fontSize: 15,
    lineHeight: 21,
    letterSpacing: 0,
  },
  bodyLarge: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontSize: 16,
    lineHeight: 24,
    letterSpacing: 0,
  },
  bodyMedium: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontSize: 15,
    lineHeight: 22,
    letterSpacing: 0,
  },
  bodySmall: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '400',
    fontSize: 13.5,
    lineHeight: 18,
    letterSpacing: 0,
  },
  labelLarge: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '600',
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: 0,
  },
  labelMedium: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '500',
    fontSize: 13.5,
    lineHeight: 18,
    letterSpacing: 0,
  },
  labelSmall: {
    fontFamily: FontFamilies.MonaSans,
    fontWeight: '500',
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0,
  },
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
  Status: {
    ...OrchTypeScale.bodyMedium,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
  StatusPlain: {
    ...OrchTypeScale.bodyMedium,
    fontWeight: '500',
  } satisfies TextStyle,
  RowTitle: {
    ...OrchTypeScale.titleMedium,
    fontWeight: '500',
  } satisfies TextStyle,
  SectionLabel: {
    ...OrchTypeScale.labelMedium,
    fontWeight: '600',
  } satisfies TextStyle,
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
    fontWeight: '600',
    fontSize: 12.5,
  } satisfies TextStyle,
};
