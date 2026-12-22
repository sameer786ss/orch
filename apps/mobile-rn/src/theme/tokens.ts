export const OrchColors = {
  background: "#0A0A0A",
  obsidianDeep: "#060606",
  obsidianGlow: "#21100A",
  surface: "#141313",
  surfaceElevated: "#1C1A19",
  surfaceRaised: "#242120",
  border: "#2C2928",
  borderSubtle: "#1F1D1C",

  textPrimary: "#F5F4F2",
  textSecondary: "#A39E9A",

  accent: "#FC461A",
  accentGlow: "#FF6D42",
  glassHighlight: "#F7F5F2",

  success: "#4ADE80",
  warning: "#FF9F43",
  error: "#EF4444",
  errorContainer: "#331414",
  onErrorContainer: "#FCA5A5",

  syntaxComment: "#8B949E",
  syntaxKeyword: "#FF7B72",
  syntaxString: "#A5D6FF",
  syntaxFunction: "#D2A8FF",
  syntaxConstant: "#79C0FF",
  syntaxType: "#FFA657",
  syntaxTag: "#7EE787",
  syntaxPunctuation: "#C9D1D9",

  officeWord: "#2F6FD1",
  officeExcel: "#1D8A4F",
  officePowerPoint: "#D0532F",
} as const;

export const OrchGlass = {
  cardBorder: "rgba(247, 245, 242, 0.10)",
  cardBorderHighlighted: "rgba(247, 245, 242, 0.22)",
  chipSelectedBorder: "rgba(247, 245, 242, 0.32)",
  buttonBorder: "rgba(247, 245, 242, 0.14)",
  glassBorderRegular: "rgba(247, 245, 242, 0.22)",
  glassBorderStrong: "rgba(247, 245, 242, 0.30)",
  divider: "rgba(247, 245, 242, 0.09)",
  connectedBorder: "rgba(74, 222, 128, 0.36)",
} as const;

export const OrchDimens = {
  screenPadding: 16,
  sectionGap: 16,
  itemGap: 8,
  tightGap: 4,
  cardPaddingH: 16,
  cardPaddingV: 12,
  buttonHeight: 48,
  compactButtonHeight: 40,
  touchTarget: 48,
  topBarHeight: 60,
  brandLogoSize: 72,
  composerActionSize: 40,
  composerCapsuleRadius: 28,
  drawerCornerRadius: 24,
  avatarSmall: 34,
  avatarLarge: 44,
  contentMaxWidth: 720,
  supportingPaneWidth: 380,
  permanentDrawerWidth: 292,
  modalDrawerMaxWidth: 324,
} as const;

export const OrchRadii = {
  xs: 8,
  sm: 10,
  md: 14,
  lg: 20,
  xl: 26,
  full: 999,
} as const;

export const OrchFonts = {
  display: "hubot_sans",
  body: "mona_sans",
  codicon: "codicon",
  mono: "monospace",
} as const;
