import {
  OrchError,
  type InteractionDto,
  type PushRegisterRequestDto,
  type RunInfoDto,
  type ThreadStatusDto,
} from "@orch/protocol";
import type { CloudGatewayStorage, StoredPushEndpoint, StoredThreadRecord } from "@orch/storage";
import { getMessaging, type Message as FcmMessage } from "firebase-admin/messaging";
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
    private readonly onError?: (err: unknown, context: string) => void,
  ) {
    webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
  }

  get vapidPublicKey(): string {
    return this.config.vapidPublicKey;
  }

  async register(userId: string, body: PushRegisterRequestDto): Promise<void> {
    if (body.platform === "android_fcm" && !body.fcmToken?.trim()) {
      throw OrchError.badRequest("fcmToken is required for android_fcm");
    }
    if (body.platform === "web_push" && !body.webSubscription?.endpoint) {
      throw OrchError.badRequest("webSubscription is required for web_push");
    }
    const keySource =
      body.platform === "android_fcm"
        ? `fcm:${body.fcmToken!.trim()}`
        : `web:${body.webSubscription!.endpoint}`;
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

  private async dispatchToEndpoints(
    userId: string,
    buildFcm: (token: string) => FcmMessage,
    buildWebPush: (() => Record<string, unknown>) | null,
  ): Promise<void> {
    const endpoints = await this.storage.listPushEndpoints(userId);
    if (endpoints.length === 0) return;

    const webPayload = buildWebPush ? JSON.stringify(buildWebPush()) : null;

    await Promise.allSettled(
      endpoints.map(async (ep: StoredPushEndpoint) => {
        if (ep.platform === "android_fcm" && ep.fcmToken) {
          await getMessaging()
            .send(buildFcm(ep.fcmToken))
            .catch(async (err: { code?: string }) => {
              if (err?.code === "messaging/registration-token-not-registered") {
                await this.storage.deletePushEndpoint(ep.id);
              } else {
                this.onError?.(err, "push:fcm_send");
              }
            });
        } else if (ep.platform === "web_push" && ep.webSubscriptionJson && webPayload) {
          await webpush
            .sendNotification(
              ep.webSubscriptionJson as webpush.PushSubscription,
              webPayload,
            )
            .catch(async (err: { statusCode?: number }) => {
              if (err?.statusCode === 404 || err?.statusCode === 410) {
                await this.storage.deletePushEndpoint(ep.id);
              } else {
                this.onError?.(err, "push:web_send");
              }
            });
        }
      }),
    );
  }

  async notifyInteractionRequired(
    userId: string,
    thread: StoredThreadRecord,
    interaction: InteractionDto,
  ): Promise<void> {
    const actionToken = this.auth.signInteractionActionToken(interaction.id, userId);
    const title =
      interaction.kind === "approval"
        ? `Orch · Approve command (${thread.workspaceLabel})`
        : `Orch · Question (${thread.workspaceLabel})`;
    const body =
      interaction.kind === "approval" ? interaction.command : interaction.question;

    await this.dispatchToEndpoints(
      userId,
      (token) => ({
        token,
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
          commandTruncated: String(body.length > 240),
          optionsJson:
            interaction.kind === "question" ? JSON.stringify(interaction.options) : "[]",
          allowFreeText:
            interaction.kind === "question" ? String(interaction.allowFreeText) : "false",
          actionToken,
        },
      }),
      () => {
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
        return {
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
        };
      },
    );
  }

  async notifyInteractionResolved(userId: string, interaction: InteractionDto): Promise<void> {
    await this.dispatchToEndpoints(
      userId,
      (token) => ({
        token,
        android: { priority: "high" },
        data: {
          type: "interaction_resolved",
          interactionId: interaction.id,
          threadId: interaction.threadId,
        },
      }),
      () => ({
        type: "interaction_resolved",
        tag: `orch-int-${interaction.id}`,
        interactionId: interaction.id,
        threadId: interaction.threadId,
      }),
    );
  }

  async notifyRunProgress(
    userId: string,
    thread: StoredThreadRecord,
    status: ThreadStatusDto | null,
  ): Promise<void> {
    await this.dispatchToEndpoints(
      userId,
      (token) => ({
        token,
        android: { priority: "high" },
        data: {
          type: "run_progress",
          threadId: thread.id,
          title: thread.title,
          workspaceLabel: thread.workspaceLabel,
          statusTitle: status?.title ?? "",
          stepsJson: JSON.stringify(
            (status?.steps ?? []).map((step) => ({ title: step.title, status: step.status })),
          ),
        },
      }),
      null,
    );
  }

  async notifyRunFinished(
    userId: string,
    thread: StoredThreadRecord,
    run: RunInfoDto,
  ): Promise<void> {
    if (run.status === "cancelled") {
      await this.dispatchToEndpoints(
        userId,
        (token) => ({
          token,
          data: {
            type: "run_finished",
            threadId: thread.id,
            runId: run.id,
            status: run.status,
          },
        }),
        null,
      );
      return;
    }
    if (run.status !== "completed" && run.status !== "failed") return;

    const title =
      run.status === "failed"
        ? `Orch · Run failed (${thread.workspaceLabel})`
        : `Orch · ${thread.title}`;
    const body =
      run.status === "failed"
        ? run.errorMessage || "Agent run failed."
        : "Finished working on your request.";

    await this.dispatchToEndpoints(
      userId,
      (token) => ({
        token,
        data: {
          type: "run_finished",
          threadId: thread.id,
          runId: run.id,
          status: run.status,
          title,
          body,
        },
      }),
      () => ({
        type: "run_finished",
        tag: `orch-run-${thread.id}`,
        title,
        body,
        icon: "/icon.png",
        badge: "/badge.png",
        threadId: thread.id,
      }),
    );
  }
}
