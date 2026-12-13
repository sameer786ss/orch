import {
  OrchError,
  createOrchApp,
  type OrchHost,
  type OrchRepository,
  type OrchUploadStore,
  type UserEventHub,
} from "@orch/core";
import { CLOUD_WORKSPACE_PREFIX, type AndroidReleaseDto } from "@orch/protocol";
import {
  androidReleaseRoute,
  authAbandonRoute,
  authExchangeRoute,
  authHandoffRoute,
  authRefreshRoute,
  gatewayChatCompletionsRoute,
  wsTicketRoute,
} from "@orch/protocol/routes";
import * as Sentry from "@sentry/node";
import type { Sandbox } from "e2b";
import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import type { CloudAuthService } from "./auth.ts";
import type { BudgetService } from "./budget.ts";
import type { CloudConfig } from "./config.ts";
import type { CloudE2bManager } from "./e2b.ts";
import type { CloudGateways } from "./gateways.ts";

let cachedRelease: {
  expiresAt: number;
  etag: string | null;
  value: AndroidReleaseDto | null;
} | null = null;

async function fetchLatestAndroidRelease(
  repo: string,
): Promise<AndroidReleaseDto | null> {
  const now = Date.now();
  if (cachedRelease && cachedRelease.expiresAt > now) {
    return cachedRelease.value;
  }

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Orch-Cloud/2.0",
  };
  if (cachedRelease?.etag) {
    headers["If-None-Match"] = cachedRelease.etag;
  }

  const relResp = await fetch(
    `https://api.github.com/repos/${repo}/releases?per_page=30`,
    { headers, signal: AbortSignal.timeout(4000) },
  );
  if (relResp.status === 304 && cachedRelease) {
    cachedRelease = { ...cachedRelease, expiresAt: now + 600_000 };
    return cachedRelease.value;
  }
  if (!relResp.ok) {
    throw OrchError.unavailable(`GitHub Releases HTTP ${relResp.status}`);
  }
  const etag = relResp.headers.get("etag");
  const releases = (await relResp.json()) as Array<{
    tag_name?: string;
    draft?: boolean;
    prerelease?: boolean;
    body?: string | null;
    assets?: Array<{ name?: string; browser_download_url?: string }>;
  }>;

  for (const rel of releases) {
    if (rel.draft || rel.prerelease || !rel.tag_name) continue;
    const manifestAsset = rel.assets?.find((a) => a.name === "app-latest.json");
    if (!manifestAsset?.browser_download_url) continue;
    const manResp = await fetch(manifestAsset.browser_download_url, {
      headers: {
        Accept: "application/octet-stream",
        "User-Agent": "Orch-Cloud/2.0",
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!manResp.ok) continue;
    const m = (await manResp.json()) as {
      versionCode?: number;
      versionName?: string;
      abi?: string;
      apkUrl?: string;
      sha256?: string;
      sizeBytes?: number;
    };
    if (
      (!m.abi || m.abi === "arm64-v8a") &&
      typeof m.versionCode === "number" &&
      m.versionCode > 0 &&
      typeof m.apkUrl === "string" &&
      m.apkUrl.startsWith("https://") &&
      typeof m.sha256 === "string" &&
      /^[0-9a-fA-F]{64}$/.test(m.sha256)
    ) {
      const value: AndroidReleaseDto = {
        versionCode: m.versionCode,
        versionName: m.versionName?.trim() || rel.tag_name,
        tag: m.versionName?.trim() ? `v${m.versionName.trim()}` : rel.tag_name,
        downloadUrl: m.apkUrl,
        sha256: m.sha256.toLowerCase(),
        sizeBytes: m.sizeBytes ?? 0,
        releaseNotes: rel.body ?? null,
      };
      cachedRelease = { expiresAt: now + 600_000, etag, value };
      return value;
    }
  }

  cachedRelease = { expiresAt: now + 300_000, etag, value: null };
  return null;
}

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
  "/v1/auth/refresh",
  "/v1/auth/abandon",
  "/v1/releases/android",
]);

export function createCloudApp(deps: CloudAppDeps) {
  const getLatestAndroidRelease = () =>
    fetchLatestAndroidRelease(deps.config.androidUpdateRepo);

  return createOrchApp({
    repo: deps.repo,
    host: deps.host,
    events: deps.events,
    uploads: deps.uploads,
    allowedOrigins: deps.config.allowedOrigins,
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
      const user = await deps.auth.verifyBearerToken(c.req.header("authorization") || "");
      if (user) {
        Sentry.setUser({ id: user.id });
      }
      return user;
    },
    getBudget: (userId) => deps.budget.getStatus(userId),
    getLatestAndroidRelease,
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
      app.openapi(androidReleaseRoute, async (c) => {
        const release = await getLatestAndroidRelease();
        if (!release) {
          throw OrchError.notFound("No published Android release found");
        }
        c.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
        return c.json(release, 200);
      });

      app.openapi(authExchangeRoute, async (c) => {
        const body = c.req.valid("json");
        const tokens = await deps.auth.exchangeHandoffCode(
          body.code,
          body.codeVerifier,
        );
        return c.json(tokens, 200);
      });

      app.openapi(authRefreshRoute, async (c) => {
        const body = c.req.valid("json");
        const tokens = await deps.auth.refreshIdToken(body.refreshToken);
        return c.json(tokens, 200);
      });

      app.openapi(authAbandonRoute, async (c) => {
        const authHeader = c.req.header("authorization") || "";
        await deps.auth.abandonUnverifiedAccount(authHeader);
        return c.json({ ok: true as const }, 200);
      });
    },
    mountAuthedRoutes: (app) => {
      app.openapi(authHandoffRoute, async (c) => {
        const user = c.get("user");
        const body = c.req.valid("json");
        const code = await deps.auth.createHandoffCode(
          user,
          body.codeChallenge,
          body.refreshToken,
        );
        return c.json({ code }, 200);
      });

      app.openapi(wsTicketRoute, (c) => {
        const user = c.get("user");
        const body = c.req.valid("json");
        const ticket = deps.gateways.issueWsTicket(
          user.id,
          body.purpose,
          body.workspaceUri,
        );
        return c.json(ticket, 200);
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
