import { OpenAPIHono } from "@hono/zod-openapi";
import { ALL_OPENAPI_ROUTES } from "./routes.ts";
import {
  DictationClientFrameSchema,
  DictationEventSchema,
  TerminalClientFrameSchema,
  TerminalServerFrameSchema,
} from "./schemas.ts";

export function buildOpenApiDocument() {
  const app = new OpenAPIHono();
  app.openAPIRegistry.register("DictationEvent", DictationEventSchema);
  app.openAPIRegistry.register("DictationClientFrame", DictationClientFrameSchema);
  app.openAPIRegistry.register("TerminalClientFrame", TerminalClientFrameSchema);
  app.openAPIRegistry.register("TerminalServerFrame", TerminalServerFrameSchema);
  for (const route of ALL_OPENAPI_ROUTES) {
    app.openapi(route, (() => new Response(null, { status: 204 })) as never);
  }
  return app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Orch Cloud & Local API",
      version: "2.0.0",
      description:
        "Clean-slate TypeScript protocol built directly on @earendil-works/pi-coding-agent and Hono.",
    },
  });
}
