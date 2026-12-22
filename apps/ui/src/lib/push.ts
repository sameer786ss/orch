import { captureSentryError } from "./sentry";
import { api, errorMessage } from "./transport";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export async function registerWebPush(
  vapidPublicKey: string | null | undefined,
  opts?: { prompt?: boolean },
): Promise<NotificationPermission | null> {
  if (!vapidPublicKey || typeof window === "undefined") return null;
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  if (typeof Notification === "undefined") return null;

  try {
    const registration = await navigator.serviceWorker.register("/sw.js");
    let permission = Notification.permission;
    if (permission === "default" && opts?.prompt) {
      permission = await Notification.requestPermission();
    }
    if (permission !== "granted") return permission;

    let sub = await registration.pushManager.getSubscription();
    if (!sub) {
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
    }
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return permission;

    const { error } = await api.POST("/v1/push/register", {
      body: {
        platform: "web_push",
        webSubscription: {
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
        },
        deviceLabel: navigator.userAgent.slice(0, 80),
      },
    });
    if (error) {
      captureSentryError(new Error(errorMessage(error), { cause: error }), {
        area: "push",
        action: "register",
        level: "warning",
      });
    }
    return permission;
  } catch (err) {
    captureSentryError(err, { area: "push", action: "register", level: "warning" });
    return typeof Notification !== "undefined" ? Notification.permission : null;
  }
}
