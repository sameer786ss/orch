import { OpenAPIHono } from "@hono/zod-openapi";
import { ALL_OPENAPI_ROUTES } from "./routes.ts";
import {
  AgentModeSchema,
  TerminalClientFrameSchema,
  TerminalServerFrameSchema,
} from "./schemas.ts";

export function buildOpenApiDocument() {
  const app = new OpenAPIHono();
  app.openAPIRegistry.register("TerminalClientFrame", TerminalClientFrameSchema);
  app.openAPIRegistry.register("TerminalServerFrame", TerminalServerFrameSchema);
  app.openAPIRegistry.register("AgentMode", AgentModeSchema);
  for (const route of ALL_OPENAPI_ROUTES) {
    app.openapi(route, (() => new Response(null, { status: 204 })) as never);
  }
  return app.getOpenAPIDocument({
    openapi: "3.0.3",
    info: {
      title: "Orch Cloud & Local API",
      version: "1.1.0",
      description:
        "Orch protocol built on Mastra AgentController, @hono/zod-openapi, and Hono.",
    },
  });
}
