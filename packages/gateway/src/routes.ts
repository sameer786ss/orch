import type { OpenAPIHono } from "@hono/zod-openapi";
import type { OrchHttpBindings } from "@orch/http";
import {
  authAbandonRoute,
  authExchangeRoute,
  authHandoffRoute,
  authLogoutRoute,
  authSessionRoute,
  composioConnectRoute,
  composioDisconnectRoute,
  composioMetaExecuteRoute,
  composioMetaToolsRoute,
  composioToolkitsRoute,
  gatewayChatCompletionsRoute,
  pushRegisterRoute,
  transcribeTokenRoute,
  webSearchRoute,
} from "@orch/protocol/routes";
import { deleteCookie, setCookie } from "hono/cookie";
import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_OPTIONS,
  type CloudAuthService,
} from "./auth.ts";
import type { CloudGateways } from "./gateways.ts";
import type { CloudPushService } from "./push.ts";

export const GATEWAY_PUBLIC_PATHS = new Set([
  "/v1/auth/exchange",
  "/v1/auth/logout",
  "/v1/auth/abandon",
]);

export interface GatewayModuleDeps {
  auth: CloudAuthService;
  gateways: CloudGateways;
  push: CloudPushService;
}

export function mountGatewayPublicRoutes(
  app: OpenAPIHono<OrchHttpBindings>,
  deps: GatewayModuleDeps,
): void {
  app.openapi(authExchangeRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await deps.auth.exchangeHandoffCode(body.code, body.codeVerifier);
    return c.json(result, 200);
  });

  app.openapi(authLogoutRoute, (c) => {
    deleteCookie(c, SESSION_COOKIE_NAME, {
      domain: SESSION_COOKIE_OPTIONS.domain,
      path: SESSION_COOKIE_OPTIONS.path,
    });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(authAbandonRoute, async (c) => {
    const authHeader = c.req.header("authorization") || "";
    await deps.auth.abandonUnverifiedAccount(authHeader);
    return c.json({ ok: true as const }, 200);
  });
}

export function mountGatewayAuthedRoutes(
  app: OpenAPIHono<OrchHttpBindings>,
  deps: GatewayModuleDeps,
): void {
  app.openapi(authSessionRoute, async (c) => {
    const authHeader = c.req.header("authorization") || "";
    const { cookieValue, maxAgeSecs, user } = await deps.auth.createWebSessionCookie(authHeader);
    setCookie(c, SESSION_COOKIE_NAME, cookieValue, {
      ...SESSION_COOKIE_OPTIONS,
      maxAge: maxAgeSecs,
    });
    return c.json({ user }, 200);
  });

  app.openapi(authHandoffRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const code = await deps.auth.createHandoffCode(user, body.codeChallenge);
    return c.json({ code }, 200);
  });

  app.openapi(pushRegisterRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    await deps.push.register(user.id, body);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(transcribeTokenRoute, async (c) => {
    const token = await deps.gateways.createTranscribeToken();
    return c.json(token, 200);
  });

  app.openapi(webSearchRoute, async (c) => {
    const body = c.req.valid("json");
    const res = await deps.gateways.webSearch(body, c.req.raw.signal);
    return c.json(res, 200);
  });

  app.openapi(composioToolkitsRoute, async (c) => {
    const user = c.get("user");
    const toolkits = await deps.gateways.listToolkits(user.id);
    return c.json({ toolkits }, 200);
  });

  app.openapi(composioMetaToolsRoute, async (c) => {
    const user = c.get("user");
    const res = await deps.gateways.getComposioMetaTools(user.id, c.req.raw.signal);
    return c.json(res, 200);
  });

  app.openapi(composioMetaExecuteRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.gateways.executeComposioMetaTool(
      user.id,
      {
        sessionId: body.sessionId,
        toolName: body.toolName,
        arguments: body.arguments ?? {},
      },
      c.req.raw.signal,
    );
    return c.json(res, 200);
  });

  app.openapi(composioConnectRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.gateways.connectToolkit(user.id, body.toolkit, body.callbackUrl);
    return c.json(res, 200);
  });

  app.openapi(composioDisconnectRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    await deps.gateways.disconnectConnection(user.id, id);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(gatewayChatCompletionsRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    return (await deps.gateways.proxyChatCompletions(user.id, body, c.req.raw.signal)) as never;
  });
}
