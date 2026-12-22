import { registerRootComponent } from "expo";
import * as SplashScreen from "expo-splash-screen";
import { registerBackgroundNotificationHandlers } from "./src/notifications/handlers";
import { initSentry } from "./src/telemetry/sentry";
import AppRoot from "./src/AppRoot";

initSentry();
void SplashScreen.preventAutoHideAsync().catch(() => undefined);
registerBackgroundNotificationHandlers();

registerRootComponent(AppRoot);
