import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as WebBrowser from "expo-web-browser";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { AmbientBackdrop } from "../components/AmbientBackdrop";
import { CodiconLoading } from "../components/Codicon";
import { OrchBanner } from "../components/OrchPrimitives";
import { ENV } from "../config/env";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

function GoogleLogo({ size = 20 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 118 120">
      <Path
        fill="#4285F4"
        d="M117.6,61.3636364 C117.6,57.1090909 117.218182,53.0181818 116.509091,49.0909091 L60,49.0909091 L60,72.3 L92.2909091,72.3 C90.9,79.8 86.6727273,86.1545455 80.3181818,90.4090909 L80.3181818,105.463636 L99.7090909,105.463636 C111.054545,95.0181818 117.6,79.6363636 117.6,61.3636364 L117.6,61.3636364 Z"
      />
      <Path
        fill="#34A853"
        d="M60,120 C76.2,120 89.7818182,114.627273 99.7090909,105.463636 L80.3181818,90.4090909 C74.9454545,94.0090909 68.0727273,96.1363636 60,96.1363636 C44.3727273,96.1363636 31.1454545,85.5818182 26.4272727,71.4 L6.38181818,71.4 L6.38181818,86.9454545 C16.2545455,106.554545 36.5454545,120 60,120 L60,120 Z"
      />
      <Path
        fill="#FBBC05"
        d="M26.4272727,71.4 C25.2272727,67.8 24.5454545,63.9545455 24.5454545,60 C24.5454545,56.0454545 25.2272727,52.2 26.4272727,48.6 L26.4272727,33.0545455 L6.38181818,33.0545455 C2.31818182,41.1545455 0,50.3181818 0,60 C0,69.6818182 2.31818182,78.8454545 6.38181818,86.9454545 L26.4272727,71.4 L26.4272727,71.4 Z"
      />
      <Path
        fill="#EA4335"
        d="M60,23.8636364 C68.8090909,23.8636364 76.7181818,26.8909091 82.9363636,32.8363636 L100.145455,15.6272727 C89.7545455,5.94545455 76.1727273,0 60,0 C36.5454545,0 16.2545455,13.4454545 6.38181818,33.0545455 L26.4272727,48.6 C31.1454545,34.4181818 44.3727273,23.8636364 60,23.8636364 L60,23.8636364 Z"
      />
    </Svg>
  );
}

export function AuthScreen({
  isLoading,
  errorMessage,
  onSignIn,
}: {
  isLoading: boolean;
  errorMessage: string | null;
  onSignIn: () => void;
}) {
  const insets = useSafeAreaInsets();

  const openLink = (url: string) => {
    void WebBrowser.openBrowserAsync(url).catch(() => undefined);
  };

  return (
    <View style={styles.root}>
      <AmbientBackdrop intensity={0.75} showDotGrid />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 24 },
        ]}
      >
        <View style={styles.centerBlock}>
          <Image
            source={require("../../assets/images/orch-logo.png")}
            style={styles.logo}
            contentFit="contain"
          />
          <Text style={styles.title}>Orch</Text>
          <Text style={styles.subtitle}>
            Your AI software engineer in the cloud. Sign in to plan, build, and ship.
          </Text>
        </View>

        <View style={styles.bottomBlock}>
          {errorMessage ? <OrchBanner text={errorMessage} isError /> : null}

          <Pressable
            disabled={isLoading}
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              onSignIn();
            }}
            style={({ pressed }) => [
              styles.googleBtn,
              isLoading && { opacity: 0.7 },
              pressed && !isLoading && { transform: [{ scale: 0.985 }] },
            ]}
          >
            {isLoading ? (
              <CodiconLoading size={20} color={OrchColors.textPrimary} />
            ) : (
              <GoogleLogo size={20} />
            )}
            <Text style={styles.googleBtnText}>
              {isLoading ? "Signing in..." : "Continue with Google"}
            </Text>
          </Pressable>

          <Text style={styles.legal}>
            By continuing, you agree to our{" "}
            <Text style={styles.legalLink} onPress={() => openLink(ENV.termsUrl)}>
              Terms
            </Text>{" "}
            and{" "}
            <Text style={styles.legalLink} onPress={() => openLink(ENV.privacyUrl)}>
              Privacy Policy
            </Text>
            .
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: OrchColors.background,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 24,
    justifyContent: "space-between",
    alignItems: "center",
  },
  centerBlock: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    maxWidth: 360,
    gap: 14,
  },
  logo: {
    width: OrchDimens.brandLogoSize,
    height: OrchDimens.brandLogoSize,
  },
  title: {
    fontFamily: OrchFonts.display,
    fontSize: 34,
    fontWeight: "700",
    color: OrchColors.textPrimary,
    letterSpacing: -0.5,
  },
  subtitle: {
    fontFamily: OrchFonts.body,
    fontSize: 15,
    lineHeight: 22,
    color: OrchColors.textSecondary,
    textAlign: "center",
  },
  bottomBlock: {
    width: "100%",
    maxWidth: 380,
    gap: 14,
  },
  googleBtn: {
    height: 52,
    borderRadius: OrchRadii.full,
    backgroundColor: OrchColors.surfaceElevated,
    borderWidth: 1,
    borderColor: OrchGlass.glassBorderRegular,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 20,
  },
  googleBtnText: {
    fontFamily: OrchFonts.body,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  legal: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    lineHeight: 18,
    color: OrchColors.textSecondary,
    textAlign: "center",
  },
  legalLink: {
    color: OrchColors.textPrimary,
    textDecorationLine: "underline",
  },
});
