import notifee from "@notifee/react-native";
import {
  getMessaging,
  getToken,
  onMessage,
  onTokenRefresh,
} from "@react-native-firebase/messaging";
import Constants from "expo-constants";
import { useEffect, useRef } from "react";
import { PermissionsAndroid, Platform } from "react-native";
import { api } from "../api/client";
import { useAuthStore } from "../auth/authStore";
import { captureSentryError } from "../telemetry/sentry";
import {
  ensureNotificationChannels,
  handleNotifeeEvent,
  handleRemoteMessage,
} from "./handlers";

async function registerFcmToken(token: string): Promise<void> {
  if (!token) return;
  try {
    await api.POST("/v1/push/register", {
      body: {
        platform: "android_fcm",
        fcmToken: token,
        deviceLabel: Constants.deviceName ?? "Android",
      },
    });
  } catch (err) {
    captureSentryError(err, { area: "notifications", action: "register_push" });
  }
}

export function usePushNotifications(): void {
  const authStatus = useAuthStore((s) => s.status);
  const registeredForUserRef = useRef<string | null>(null);
  const userId = useAuthStore((s) => s.user?.id ?? null);

  useEffect(() => {
    void ensureNotificationChannels();

    const messaging = getMessaging();
    const unsubMessage = onMessage(messaging, handleRemoteMessage);
    const unsubNotifee = notifee.onForegroundEvent(handleNotifeeEvent);

    void notifee.getInitialNotification().then((initial) => {
      if (initial?.notification) {
        void handleNotifeeEvent({
          type: 1,
          detail: {
            notification: initial.notification,
            pressAction: initial.pressAction,
          },
        });
      }
    });

    return () => {
      unsubMessage();
      unsubNotifee();
    };
  }, []);

  useEffect(() => {
    if (authStatus !== "signedIn" || !userId) {
      registeredForUserRef.current = null;
      return;
    }

    const messaging = getMessaging();
    const unsubRefresh = onTokenRefresh(messaging, (token) => {
      void registerFcmToken(token);
    });

    if (registeredForUserRef.current !== userId) {
      registeredForUserRef.current = userId;
      void (async () => {
        try {
          if (Platform.OS === "android" && Number(Platform.Version) >= 33) {
            await PermissionsAndroid.request(
              PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
            );
          }
          const token = await getToken(messaging);
          if (token) await registerFcmToken(token);
        } catch (err) {
          captureSentryError(err, { area: "notifications", action: "fetch_fcm_token" });
        }
      })();
    }

    return () => {
      unsubRefresh();
    };
  }, [authStatus, userId]);
}
