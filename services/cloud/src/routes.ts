import {
  createOrchApp,
  type OrchHost,
  type OrchRepository,
  type OrchUploadStore,
  type UserEventHub,
} from "@orch/core";
import { CLOUD_WORKSPACE_PREFIX } from "@orch/protocol";
import {
  authAbandonRoute,
  authExchangeRoute,
  authHandoffRoute,
  authLogoutRoute,
  authSessionRoute,
  gatewayChatCompletionsRoute,
} from "@orch/protocol/routes";
import * as Sentry from "@sentry/node";
import type { Sandbox } from "e2b";
import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import { buildSessionSetCookie, type CloudAuthService } from "./auth.ts";
import type { BudgetService } from "./budget.ts";
import type { CloudConfig } from "./config.ts";
import type { CloudE2bManager } from "./e2b.ts";
import type { CloudGateways } from "./gateways.ts";

export interface CloudAppDeps {
  config: CloudConfig;
  auth: CloudAuthService;
  repo: OrchRepository;
  budget: BudgetService;
  e2b: CloudE2bManager;
  uploads: OrchUploadStore;
  resolveUserSandbox: (
    userId: string,
    workspaceUri: string,
    knownSandboxId?: string | null,
  ) => Promise<Sandbox>;
  gateways: CloudGateways;
  host: OrchHost;
  events: UserEventHub;
  isDraining: () => boolean;
  logger?: Logger;
}

const PUBLIC_AUTH_PATHS = new Set([
  "/v1/auth/exchange",
  "/v1/auth/logout",
  "/v1/auth/abandon",
]);

export function createCloudApp(deps: CloudAppDeps) {
  return createOrchApp({
    repo: deps.repo,
    host: deps.host,
    events: deps.events,
    uploads: deps.uploads,
    allowedOrigins: ["https://code.orch.live", "https://orch.live", "orch://app"],
    isDraining: deps.isDraining,
    onRequest: (info) => {
      deps.logger?.info(info, "http request");
    },
    onUnhandledError: (err, context) => {
      deps.logger?.error({ err, context }, "request error");
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "http");
        if (context) scope.setTag("orch.context", context);
        Sentry.captureException(err);
      });
    },
    isPublicPath: (path) => PUBLIC_AUTH_PATHS.has(path),
    authenticate: async (c) => {
      const user = await deps.auth.authenticateRequest({
        authorization: c.req.header("authorization"),
        cookie: c.req.header("cookie"),
      });
      if (user) {
        Sentry.setUser({ id: user.id });
      }
      return user;
    },
    getBudget: (userId) => deps.budget.getStatus(userId),
    workspace: {
      async createProject(_userId, body) {
        const id = randomUUID();
        const workspaceUri = body.workspaceUri?.startsWith(CLOUD_WORKSPACE_PREFIX)
          ? body.workspaceUri
          : `${CLOUD_WORKSPACE_PREFIX}${id}`;
        return {
          id,
          name: body.name.trim(),
          workspaceUri,
          repoUrl: body.repoUrl?.trim() || null,
        };
      },
      async warmProject(userId, project) {
        await deps.resolveUserSandbox(userId, project.workspaceUri);
      },
      async listFiles(userId, workspaceUri, dir) {
        const sandbox = await deps.resolveUserSandbox(userId, workspaceUri);
        return deps.e2b.listFiles(sandbox, dir);
      },
      async readFileContent(userId, workspaceUri, filePath) {
        const sandbox = await deps.resolveUserSandbox(userId, workspaceUri);
        return deps.e2b.readFileContent(sandbox, filePath);
      },
      async readFileBytes(userId, workspaceUri, filePath) {
        const sandbox = await deps.resolveUserSandbox(userId, workspaceUri);
        return deps.e2b.readFileBytes(sandbox, filePath);
      },
      async searchFiles(userId, workspaceUri, query) {
        const sandbox = await deps.resolveUserSandbox(userId, workspaceUri);
        return deps.e2b.searchFiles(sandbox, query);
      },
    },
    integrations: {
      webSearch: (args, signal) => deps.gateways.webSearch(args, signal),
      listToolkits: (userId) => deps.gateways.listToolkits(userId),
      searchTools: (userId, query, toolkit, limit, signal) =>
        deps.gateways.searchTools(userId, query, toolkit, limit, signal),
      executeTool: (userId, slug, args, signal) =>
        deps.gateways.executeTool(userId, slug, args ?? {}, signal),
      connectToolkit: (userId, toolkit, callbackUrl) =>
        deps.gateways.connectToolkit(userId, toolkit, callbackUrl),
      disconnectConnection: (userId, id) =>
        deps.gateways.disconnectConnection(userId, id),
      generateTitle: (_userId, prompt) => deps.gateways.generateTitle(prompt),
    },
    mountPublicRoutes: (app) => {
      app.openapi(authExchangeRoute, async (c) => {
        const body = c.req.valid("json");
        const result = await deps.auth.exchangeHandoffCode(
          body.code,
          body.codeVerifier,
        );
        return c.json(result, 200);
      });

      app.openapi(authLogoutRoute, (c) => {
        c.header("Set-Cookie", buildSessionSetCookie("", 0));
        return c.json({ ok: true as const }, 200);
      });

      app.openapi(authAbandonRoute, async (c) => {
        const authHeader = c.req.header("authorization") || "";
        await deps.auth.abandonUnverifiedAccount(authHeader);
        return c.json({ ok: true as const }, 200);
      });
    },
    mountAuthedRoutes: (app) => {
      app.openapi(authSessionRoute, async (c) => {
        const authHeader = c.req.header("authorization") || "";
        const { cookieValue, maxAgeSecs, user } =
          await deps.auth.createWebSessionCookie(authHeader);
        c.header("Set-Cookie", buildSessionSetCookie(cookieValue, maxAgeSecs));
        return c.json({ user }, 200);
      });

      app.openapi(authHandoffRoute, async (c) => {
        const user = c.get("user");
        const body = c.req.valid("json");
        const code = await deps.auth.createHandoffCode(
          user,
          body.codeChallenge,
        );
        return c.json({ code }, 200);
      });

      app.openapi(gatewayChatCompletionsRoute, async (c) => {
        const user = c.get("user");
        const body = c.req.valid("json");
        return (await deps.gateways.proxyNvidiaChatCompletions(
          user.id,
          body,
          c.req.raw.signal,
        )) as never;
      });
    },
  });
}
