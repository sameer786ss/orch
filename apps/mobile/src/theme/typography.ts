import type { TextStyle } from 'react-native';

export const FontFamilies = {
  MonaspaceRegular: 'monaspace_neon_regular',
  MaterialSymbols: 'material_symbols_rounded',
} as const;

export const CodeTextStyle: TextStyle = {
  fontFamily: FontFamilies.MonaspaceRegular,
  fontWeight: '400',
  fontSize: 12.5,
  lineHeight: 20,
};

export const OrchTextStyles = {
  displayMedium: {
    fontWeight: '700',
    fontSize: 36,
    lineHeight: 42,
    letterSpacing: -0.5,
  } satisfies TextStyle,
  displaySmall: {
    fontWeight: '700',
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.3,
  } satisfies TextStyle,
  headlineSmall: {
    fontWeight: '600',
    fontSize: 22,
    lineHeight: 28,
  } satisfies TextStyle,
  titleLarge: {
    fontWeight: '600',
    fontSize: 19,
    lineHeight: 24,
  } satisfies TextStyle,
  titleMedium: {
    fontWeight: '600',
    fontSize: 16,
    lineHeight: 22,
  } satisfies TextStyle,
  titleSmall: {
    fontWeight: '600',
    fontSize: 15,
    lineHeight: 20,
  } satisfies TextStyle,
  bodyLarge: {
    fontWeight: '400',
    fontSize: 15.5,
    lineHeight: 22,
  } satisfies TextStyle,
  bodyMedium: {
    fontWeight: '400',
    fontSize: 14.5,
    lineHeight: 20,
  } satisfies TextStyle,
  bodySmall: {
    fontWeight: '400',
    fontSize: 13,
    lineHeight: 18,
  } satisfies TextStyle,
  labelLarge: {
    fontWeight: '600',
    fontSize: 14.5,
    lineHeight: 20,
  } satisfies TextStyle,
  labelMedium: {
    fontWeight: '500',
    fontSize: 13,
    lineHeight: 18,
  } satisfies TextStyle,
  labelSmall: {
    fontWeight: '500',
    fontSize: 12,
    lineHeight: 16,
  } satisfies TextStyle,
  BoldInline: {
    fontWeight: '700',
  } satisfies TextStyle,
  LabelSmallTabular: {
    fontWeight: '500',
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  } satisfies TextStyle,
};
