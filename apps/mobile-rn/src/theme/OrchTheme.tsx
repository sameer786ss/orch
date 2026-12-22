import { useFonts } from "expo-font";
import React, { createContext, useContext, useMemo } from "react";
import { useWindowDimensions } from "react-native";

export interface OrchAdaptiveInfo {
  width: number;
  height: number;
  isMediumOrWider: boolean;
  isExpandedLayout: boolean;
  horizontalMargin: number;
}

const AdaptiveContext = createContext<OrchAdaptiveInfo>({
  width: 390,
  height: 844,
  isMediumOrWider: false,
  isExpandedLayout: false,
  horizontalMargin: 16,
});

export function useOrchAdaptive(): OrchAdaptiveInfo {
  return useContext(AdaptiveContext);
}

export function OrchThemeProvider({ children }: { children: React.ReactNode }) {
  const { width, height } = useWindowDimensions();
  useFonts({
    mona_sans: require("../../assets/fonts/mona_sans.ttf"),
    hubot_sans: require("../../assets/fonts/hubot_sans.ttf"),
    codicon: require("../../assets/fonts/codicon.ttf"),
  });

  const adaptive = useMemo<OrchAdaptiveInfo>(() => {
    const isMediumOrWider = width >= 600;
    const isExpandedLayout = width >= 840 && height >= 480;
    return {
      width,
      height,
      isMediumOrWider,
      isExpandedLayout,
      horizontalMargin: isMediumOrWider ? 24 : 16,
    };
  }, [width, height]);

  return <AdaptiveContext.Provider value={adaptive}>{children}</AdaptiveContext.Provider>;
}
