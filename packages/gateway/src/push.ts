import type { InteractionDto, PushRegisterRequestDto, RunInfoDto } from "@orch/protocol";
import type { CloudGatewayStorage, StoredThreadRecord } from "@orch/storage";
import { getMessaging } from "firebase-admin/messaging";
import { createHash } from "node:crypto";
import webpush from "web-push";
import type { CloudAuthService } from "./auth.ts";

export interface PushServiceConfig {
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}

export class CloudPushService {
  constructor(
    private readonly config: PushServiceConfig,
    private readonly storage: CloudGatewayStorage,
    private readonly auth: CloudAuthService,
  ) {
    webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
  }

  get vapidPublicKey(): string {
    return this.config.vapidPublicKey;
  }

  async register(userId: string, body: PushRegisterRequestDto): Promise<void> {
    const keySource =
      body.platform === "android_fcm"
        ? `fcm:${body.fcmToken ?? ""}`
        : `web:${body.webSubscription?.endpoint ?? ""}`;
    const id = createHash("sha256").update(`${userId}:${keySource}`).digest("hex").slice(0, 32);

    await this.storage.upsertPushEndpoint({
      id,
      userId,
      platform: body.platform,
      fcmToken: body.fcmToken ?? null,
      webSubscriptionJson: body.webSubscription ?? null,
      deviceLabel: body.deviceLabel ?? null,
    });
  }

  async notifyInteractionRequired(
    userId: string,
    thread: StoredThreadRecord,
    interaction: InteractionDto,
  ): Promise<void> {
    const endpoints = await this.storage.listPushEndpoints(userId);
    if (endpoints.length === 0) return;

    const actionToken = this.auth.signInteractionActionToken(interaction.id, userId);
    const title =
      interaction.kind === "approval"
        ? `Orch · Approve command (${thread.workspaceLabel})`
        : `Orch · Question (${thread.workspaceLabel})`;
    const body =
      interaction.kind === "approval" ? interaction.command : interaction.question;

    await Promise.allSettled(
      endpoints.map(async (ep) => {
        if (ep.platform === "android_fcm" && ep.fcmToken) {
          await getMessaging()
            .send({
              token: ep.fcmToken,
              android: { priority: "high" },
              data: {
                type: "interaction_required",
                interactionId: interaction.id,
                threadId: thread.id,
                threadTitle: thread.title,
                workspaceLabel: thread.workspaceLabel,
                kind: interaction.kind,
                title,
                body: body.slice(0, 240),
                optionsJson:
                  interaction.kind === "question"
                    ? JSON.stringify(interaction.options)
                    : "[]",
                allowFreeText:
                  interaction.kind === "question"
                    ? String(interaction.allowFreeText)
                    : "false",
                actionToken,
              },
            })
            .catch(async (err: { code?: string }) => {
              if (err?.code === "messaging/registration-token-not-registered") {
                await this.storage.deletePushEndpoint(ep.id);
              }
            });
        } else if (ep.platform === "web_push" && ep.webSubscriptionJson) {
          const actions =
            interaction.kind === "approval"
              ? [
                  { action: "allow_once", title: "Approve" },
                  { action: "deny", title: "Deny" },
                ]
              : interaction.options.slice(0, 2).map((opt, idx) => ({
                  action: `option_${idx}`,
                  title: opt.slice(0, 28),
                }));

          await webpush
            .sendNotification(
              ep.webSubscriptionJson as webpush.PushSubscription,
              JSON.stringify({
                type: "interaction_required",
                tag: `orch-int-${interaction.id}`,
                title,
                body: body.slice(0, 240),
                icon: "/icon.png",
                badge: "/badge.png",
                interactionId: interaction.id,
                threadId: thread.id,
                kind: interaction.kind,
                options: interaction.kind === "question" ? interaction.options : [],
                actionToken,
                actions,
              }),
            )
            .catch(async (err: { statusCode?: number }) => {
              if (err?.statusCode === 404 || err?.statusCode === 410) {
                await this.storage.deletePushEndpoint(ep.id);
              }
            });
        }
      }),
    );
  }

  async notifyInteractionResolved(userId: string, interaction: InteractionDto): Promise<void> {
    const endpoints = await this.storage.listPushEndpoints(userId);
    if (endpoints.length === 0) return;

    await Promise.allSettled(
      endpoints.map(async (ep) => {
        if (ep.platform === "android_fcm" && ep.fcmToken) {
          await getMessaging()
            .send({
              token: ep.fcmToken,
              android: { priority: "high" },
              data: {
                type: "interaction_resolved",
                interactionId: interaction.id,
                threadId: interaction.threadId,
              },
            })
            .catch(() => undefined);
        } else if (ep.platform === "web_push" && ep.webSubscriptionJson) {
          await webpush
            .sendNotification(
              ep.webSubscriptionJson as webpush.PushSubscription,
              JSON.stringify({
                type: "interaction_resolved",
                tag: `orch-int-${interaction.id}`,
                interactionId: interaction.id,
                threadId: interaction.threadId,
              }),
            )
            .catch(() => undefined);
        }
      }),
    );
  }

  async notifyRunFinished(
    userId: string,
    thread: StoredThreadRecord,
    run: RunInfoDto,
  ): Promise<void> {
    if (run.status !== "completed" && run.status !== "failed") return;
    const endpoints = await this.storage.listPushEndpoints(userId);
    if (endpoints.length === 0) return;

    const title =
      run.status === "failed"
        ? `Orch · Run failed (${thread.workspaceLabel})`
        : `Orch · ${thread.title}`;
    const body =
      run.status === "failed"
        ? run.errorMessage || "Agent run failed."
        : "Finished working on your request.";

    await Promise.allSettled(
      endpoints.map(async (ep) => {
        if (ep.platform === "android_fcm" && ep.fcmToken) {
          await getMessaging()
            .send({
              token: ep.fcmToken,
              data: {
                type: "run_finished",
                threadId: thread.id,
                runId: run.id,
                status: run.status,
                title,
                body,
              },
            })
            .catch(() => undefined);
        } else if (ep.platform === "web_push" && ep.webSubscriptionJson) {
          await webpush
            .sendNotification(
              ep.webSubscriptionJson as webpush.PushSubscription,
              JSON.stringify({
                type: "run_finished",
                tag: `orch-run-${thread.id}`,
                title,
                body,
                icon: "/icon.png",
                badge: "/badge.png",
                threadId: thread.id,
              }),
            )
            .catch(() => undefined);
        }
      }),
    );
  }
}
