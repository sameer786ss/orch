import { OpenAPIHono } from "@hono/zod-openapi";
import { ORCH_VERSION } from "./constants.ts";
import { ALL_OPENAPI_ROUTES } from "./routes.ts";
import {
  ApprovalDecisionSchema,
  InteractionSchema,
  InteractionStatusSchema,
  PushPlatformSchema,
  RunStatusSchema,
  TaskStepSchema,
  TaskStepStatusSchema,
  TerminalClientFrameSchema,
  TerminalServerFrameSchema,
  ThreadStatusSchema,
  TimelineBlockSchema,
  ToolIconSchema,
  WorkedItemSchema,
  WorkedToolCallStatusSchema,
} from "./schemas.ts";

let cachedDocument: ReturnType<OpenAPIHono["getOpenAPIDocument"]> | null = null;

export function buildOpenApiDocument() {
  if (cachedDocument) return cachedDocument;

  const app = new OpenAPIHono();
  app.openAPIRegistry.register("TerminalClientFrame", TerminalClientFrameSchema);
  app.openAPIRegistry.register("TerminalServerFrame", TerminalServerFrameSchema);
  app.openAPIRegistry.register("RunStatus", RunStatusSchema);
  app.openAPIRegistry.register("TaskStepStatus", TaskStepStatusSchema);
  app.openAPIRegistry.register("TaskStep", TaskStepSchema);
  app.openAPIRegistry.register("ThreadStatus", ThreadStatusSchema);
  app.openAPIRegistry.register("ToolIcon", ToolIconSchema);
  app.openAPIRegistry.register("WorkedToolCallStatus", WorkedToolCallStatusSchema);
  app.openAPIRegistry.register("WorkedItem", WorkedItemSchema);
  app.openAPIRegistry.register("TimelineBlock", TimelineBlockSchema);
  app.openAPIRegistry.register("ApprovalDecision", ApprovalDecisionSchema);
  app.openAPIRegistry.register("InteractionStatus", InteractionStatusSchema);
  app.openAPIRegistry.register("Interaction", InteractionSchema);
  app.openAPIRegistry.register("PushPlatform", PushPlatformSchema);

  for (const route of ALL_OPENAPI_ROUTES) {
    app.openapi(route, (() => new Response(null, { status: 204 })) as never);
  }
  const doc = app.getOpenAPIDocument({
    openapi: "3.0.3",
    info: {
      title: "Orch Cloud & Local API",
      version: ORCH_VERSION,
      description:
        "Unified Orch API for Cloud (Neon + E2B) and Local (SQLite + Local OS) built on @hono/zod-openapi and Hono.",
    },
  });
  cachedDocument = doc;
  return cachedDocument;
}
