import * as Sentry from "@sentry/react";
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

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function registerWebPush(
  vapidPublicKey: string | null | undefined,
  opts?: { prompt?: boolean },
): Promise<NotificationPermission | null> {
  if (!vapidPublicKey || typeof window === "undefined") return null;
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  if (typeof Notification === "undefined") return null;

  try {
    await navigator.serviceWorker.register("/sw.js");
    const registration = await navigator.serviceWorker.ready;
    let permission = Notification.permission;
    if (permission === "default" && opts?.prompt) {
      permission = await Notification.requestPermission();
    }
    if (permission !== "granted") return permission;

    const expectedKey = urlBase64ToUint8Array(vapidPublicKey);
    let sub = await registration.pushManager.getSubscription();
    if (sub) {
      const existingKey = sub.options?.applicationServerKey;
      if (existingKey && !bytesEqual(new Uint8Array(existingKey), expectedKey)) {
        await sub.unsubscribe().catch(() => false);
        sub = null;
      }
    }
    if (!sub) {
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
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
      Sentry.captureException(new Error(errorMessage(error), { cause: error }), {
        level: "warning",
        tags: { area: "push", action: "register" },
      });
    }
    return permission;
  } catch (err) {
    Sentry.captureException(err, {
      level: "warning",
      tags: { area: "push", action: "register" },
    });
    return typeof Notification !== "undefined" ? Notification.permission : null;
  }
}
