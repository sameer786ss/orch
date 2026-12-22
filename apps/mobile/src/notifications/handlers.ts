import { fetch as expoFetch } from "expo/fetch";
import notifee, {
  AndroidImportance,
  AndroidStyle,
  EventType,
  type AndroidAction,
  type Event as NotifeeEvent,
} from "@notifee/react-native";
import {
  getMessaging,
  setBackgroundMessageHandler,
  type RemoteMessage,
} from "@react-native-firebase/messaging";
import { ENV } from "../config/env";
import { captureSentryError, captureSentryMessage } from "../telemetry/sentry";
import { OrchColors } from "../theme/tokens";

const CHANNEL_INTERACTIONS = "orch_interactions";
const CHANNEL_RUNS = "orch_runs";

const openThreadListeners = new Set<(threadId: string) => void>();
let pendingThreadId: string | null = null;
const inFlightInteractions = new Set<string>();

export function subscribeOpenThread(cb: (threadId: string) => void): () => void {
  openThreadListeners.add(cb);
  if (pendingThreadId) {
    const id = pendingThreadId;
    pendingThreadId = null;
    cb(id);
  }
  return () => {
    openThreadListeners.delete(cb);
  };
}

function emitOpenThread(threadId: string): void {
  const clean = threadId.trim();
  if (!clean) return;
  if (openThreadListeners.size === 0) {
    pendingThreadId = clean;
    return;
  }
  for (const listener of openThreadListeners) {
    listener(clean);
  }
}

export async function ensureNotificationChannels(): Promise<void> {
  await notifee.createChannel({
    id: CHANNEL_INTERACTIONS,
    name: "Approvals & Questions",
    description: "Command approvals and agent questions requiring your input",
    importance: AndroidImportance.HIGH,
    vibration: true,
  });
  await notifee.createChannel({
    id: CHANNEL_RUNS,
    name: "Task Updates",
    description: "Completed and failed background tasks",
    importance: AndroidImportance.DEFAULT,
  });
}

function interactionNotifId(interactionId: string): string {
  return `int:${interactionId}`;
}

export async function handleRemoteMessage(
  message: RemoteMessage,
): Promise<void> {
  const data = message.data ?? {};
  const type = typeof data.type === "string" ? data.type : "";
  const threadId = typeof data.threadId === "string" ? data.threadId : "";
  const interactionId = typeof data.interactionId === "string" ? data.interactionId : "";

  await ensureNotificationChannels();

  if (type === "interaction_resolved") {
    if (interactionId) {
      const id = interactionNotifId(interactionId);
      await notifee.cancelNotification(id);
      await notifee.cancelNotification(`err:${id}`);
    }
    return;
  }

  if (type === "interaction_required" && interactionId) {
    const kind = typeof data.kind === "string" ? data.kind : "";
    const actionToken =
      typeof data.actionToken === "string" && data.actionToken.trim()
        ? data.actionToken
        : "";
    const notifId = interactionNotifId(interactionId);

    if (kind === "approval") {
      const title =
        (typeof data.title === "string" && data.title) || "Orch · Command approval";
      const command = (typeof data.body === "string" && data.body) || "Run command";

      const actions: AndroidAction[] = actionToken
        ? [
            {
              title: "Allow once",
              pressAction: { id: "decision:allow_once" },
            },
            {
              title: "Always allow",
              pressAction: { id: "decision:always_allow_command" },
            },
            {
              title: "Deny",
              pressAction: { id: "decision:deny" },
            },
          ]
        : [];

      await notifee.displayNotification({
        id: notifId,
        title,
        body: command,
        data: {
          type,
          interactionId,
          actionToken,
          threadId,
          notifId,
        },
        android: {
          channelId: CHANNEL_INTERACTIONS,
          smallIcon: "notification_icon",
          color: OrchColors.accent,
          importance: AndroidImportance.HIGH,
          style: { type: AndroidStyle.BIGTEXT, text: command },
          pressAction: { id: "open_thread", launchActivity: "default" },
          actions,
        },
      });
      return;
    }

    if (kind === "question") {
      const title = (typeof data.title === "string" && data.title) || "Orch · Question";
      const question = (typeof data.body === "string" && data.body) || "Input needed";
      const allowFreeText = data.allowFreeText !== "false";
      let options: string[] = [];
      if (typeof data.optionsJson === "string" && data.optionsJson.trim()) {
        try {
          const parsed = JSON.parse(data.optionsJson) as unknown;
          if (Array.isArray(parsed)) {
            options = parsed
              .filter((x): x is string => typeof x === "string")
              .map((x) => x.trim())
              .filter(Boolean);
          }
        } catch (err) {
          captureSentryError(err, { area: "notifications", action: "decode_options" });
        }
      }

      const actions: AndroidAction[] = [];
      if (actionToken && allowFreeText) {
        actions.push({
          title: "Reply",
          pressAction: { id: "reply" },
          input: {
            allowFreeFormInput: true,
            placeholder: "Type your reply...",
          },
        });
      }
      if (actionToken) {
        const maxOpts = allowFreeText ? 2 : 3;
        options.slice(0, maxOpts).forEach((opt, idx) => {
          actions.push({
            title: opt.slice(0, 28),
            pressAction: { id: `option:${idx}` },
          });
        });
      }

      await notifee.displayNotification({
        id: notifId,
        title,
        body: question,
        data: {
          type,
          interactionId,
          actionToken,
          threadId,
          notifId,
          optionsJson: JSON.stringify(options),
        },
        android: {
          channelId: CHANNEL_INTERACTIONS,
          smallIcon: "notification_icon",
          color: OrchColors.accent,
          importance: AndroidImportance.HIGH,
          style: { type: AndroidStyle.BIGTEXT, text: question },
          pressAction: { id: "open_thread", launchActivity: "default" },
          actions,
        },
      });
      return;
    }
  }

  if (type === "run_finished") {
    const status = typeof data.status === "string" ? data.status : "completed";
    const title =
      (typeof data.title === "string" && data.title) ||
      (status === "failed" ? "Orch · Run failed" : "Orch · Completed");
    const body =
      (typeof data.body === "string" && data.body) ||
      (status === "failed" ? "Tap to view details" : "Task finished");
    const id = threadId ? `run:${threadId}` : `run:${Date.now()}`;

    await notifee.displayNotification({
      id,
      title,
      body,
      data: { type, threadId },
      android: {
        channelId: CHANNEL_RUNS,
        smallIcon: "notification_icon",
        color: OrchColors.accent,
        importance: AndroidImportance.DEFAULT,
        style: { type: AndroidStyle.BIGTEXT, text: body },
        pressAction: { id: "open_thread", launchActivity: "default" },
      },
    });
  }
}

async function postFailureNotification(
  notifId: string,
  threadId: string,
  message: string,
): Promise<void> {
  await ensureNotificationChannels();
  await notifee.displayNotification({
    id: `err:${notifId}`,
    title: "Orch · Action failed",
    body: message,
    data: { threadId },
    android: {
      channelId: CHANNEL_INTERACTIONS,
      smallIcon: "notification_icon",
      color: OrchColors.accent,
      importance: AndroidImportance.HIGH,
      pressAction: { id: "open_thread", launchActivity: "default" },
    },
  });
}

export async function handleNotifeeEvent({ type, detail }: NotifeeEvent): Promise<void> {
  const data = (detail.notification?.data ?? {}) as Record<string, string | undefined>;
  const threadId = data.threadId ?? "";

  if (type === EventType.PRESS && threadId) {
    emitOpenThread(threadId);
    return;
  }

  if (type !== EventType.ACTION_PRESS) return;
  const actionId = detail.pressAction?.id ?? "";
  const interactionId = data.interactionId ?? "";
  const actionToken = data.actionToken ?? "";
  const notifId = data.notifId || (interactionId ? interactionNotifId(interactionId) : "");

  if (!interactionId || !actionToken || !actionId) return;

  let payload: Record<string, string> | null = null;
  if (actionId.startsWith("decision:")) {
    payload = { decision: actionId.slice("decision:".length), actionToken };
  } else if (actionId === "reply") {
    const reply = detail.input?.trim();
    if (!reply) {
      await postFailureNotification(notifId, threadId, "Reply cannot be empty.");
      return;
    }
    payload = { answer: reply, actionToken };
  } else if (actionId.startsWith("option:")) {
    const idx = Number.parseInt(actionId.slice("option:".length), 10);
    let options: string[] = [];
    try {
      options = JSON.parse(data.optionsJson ?? "[]") as string[];
    } catch {
      options = [];
    }
    const answer = options[idx]?.trim();
    if (!answer) return;
    payload = { answer, actionToken };
  }

  if (!payload || inFlightInteractions.has(interactionId)) return;
  inFlightInteractions.add(interactionId);

  try {
    const doFetch = expoFetch as unknown as typeof globalThis.fetch;
    const url = `${ENV.cloudApiUrl}/v1/interactions/${encodeURIComponent(interactionId)}/respond`;
    const resp = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (resp.ok || resp.status === 404 || resp.status === 409) {
      if (notifId) {
        await notifee.cancelNotification(notifId);
        await notifee.cancelNotification(`err:${notifId}`);
      }
    } else {
      captureSentryMessage(`Notification action failed with HTTP ${resp.status}`, {
        area: "notifications",
        action: "respond_action",
        extra: { statusCode: resp.status },
      });
      await postFailureNotification(
        notifId,
        threadId,
        "Couldn't send response. Please open Orch to retry.",
      );
    }
  } catch (err) {
    captureSentryError(err, { area: "notifications", action: "respond_action" });
    await postFailureNotification(
      notifId,
      threadId,
      "Couldn't send response. Please open Orch to retry.",
    );
  } finally {
    inFlightInteractions.delete(interactionId);
  }
}

export function registerBackgroundNotificationHandlers(): void {
  const messaging = getMessaging();
  setBackgroundMessageHandler(messaging, handleRemoteMessage);
  notifee.onBackgroundEvent(handleNotifeeEvent);
}
