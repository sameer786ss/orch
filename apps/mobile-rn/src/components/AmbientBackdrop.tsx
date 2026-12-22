import { StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, Pattern, RadialGradient, Rect, Stop } from "react-native-svg";
import { OrchColors } from "../theme/tokens";

export function AmbientBackdrop({
  intensity = 1,
  showDotGrid = false,
}: {
  intensity?: number;
  showDotGrid?: boolean;
}) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: OrchColors.background }]}>
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="topGlow" cx="50%" cy="8%" r="66%">
            <Stop offset="0%" stopColor={OrchColors.accent} stopOpacity={0.075 * intensity} />
            <Stop offset="45%" stopColor={OrchColors.obsidianGlow} stopOpacity={0.34 * intensity} />
            <Stop offset="100%" stopColor={OrchColors.background} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="lowerGlow" cx="86%" cy="86%" r="56%">
            <Stop offset="0%" stopColor={OrchColors.accentGlow} stopOpacity={0.045 * intensity} />
            <Stop offset="45%" stopColor={OrchColors.obsidianGlow} stopOpacity={0.22 * intensity} />
            <Stop offset="100%" stopColor={OrchColors.background} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="leftGlow" cx="8%" cy="52%" r="44%">
            <Stop offset="0%" stopColor={OrchColors.glassHighlight} stopOpacity={0.03 * intensity} />
            <Stop offset="100%" stopColor={OrchColors.background} stopOpacity={0} />
          </RadialGradient>
          {showDotGrid ? (
            <>
              <Pattern id="dots" width="36" height="36" patternUnits="userSpaceOnUse">
                <Circle cx="18" cy="18" r="1" fill={OrchColors.glassHighlight} fillOpacity={0.14} />
              </Pattern>
              <RadialGradient id="dotMask" cx="50%" cy="34%" r="58%">
                <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.9} />
                <Stop offset="100%" stopColor="#FFFFFF" stopOpacity={0} />
              </RadialGradient>
            </>
          ) : null}
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#topGlow)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#lowerGlow)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#leftGlow)" />
        {showDotGrid ? <Rect x="0" y="0" width="100%" height="100%" fill="url(#dots)" opacity={0.35} /> : null}
      </Svg>
    </View>
  );
}
