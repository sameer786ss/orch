import { Composio } from "@composio/core";
import { contentText, createModels, type Model, type Models } from "@earendil-works/pi-ai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { OrchError, type UserEventHub } from "@orch/core";
import {
  COMPOSIO_FEATURED_TOOLKITS,
  NVIDIA_BASE_URL,
  UTILITY_MODEL_ID,
  type ComposioToolDto,
  type ComposioToolkitDto,
  type WebSearchArgsDto,
  type WebSearchResponseDto,
} from "@orch/protocol";
import { tavily } from "@tavily/core";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import WebSocket from "ws";
import type { BudgetService } from "./budget.ts";
import type { CloudConfig } from "./config.ts";

export class CloudGateways {
  private readonly tavilyClient: ReturnType<typeof tavily>;
  private readonly composioClient: Composio;
  private readonly utilityModels: Models;
  private readonly titleModel: Model<"google-generative-ai"> | undefined;
  private readonly ticketSecret: Buffer;
  private geminiCursor = 0;

  constructor(
    private readonly config: CloudConfig,
    private readonly budget: BudgetService,
    private readonly events: UserEventHub,
  ) {
    this.tavilyClient = tavily({ apiKey: config.tavilyApiKey });
    this.composioClient = new Composio({ apiKey: config.composioApiKey });
    this.ticketSecret = createHash("sha256")
      .update(`orch-transcribe-v1:${config.assemblyAiApiKey}:${config.vertexProjectId}`)
      .digest();

    const models = createModels();
    models.setProvider(googleProvider());
    this.utilityModels = models;
    this.titleModel = models.getModel("google", UTILITY_MODEL_ID) as
      | Model<"google-generative-ai">
      | undefined;
  }

  // ---- Tavily Web Search ----

  async webSearch(args: WebSearchArgsDto): Promise<WebSearchResponseDto> {
    const query = args.query.trim();
    if (!query) {
      throw OrchError.badRequest("Search query must not be empty");
    }
    const resp = await this.tavilyClient.search(query, {
      searchDepth: "basic",
      maxResults: 5,
      topic: args.topic ?? "general",
      includeDomains: args.includeDomains,
      excludeDomains: args.excludeDomains,
      includeAnswer: true,
    });
    return {
      query: resp.query || query,
      answer: resp.answer ?? null,
      results: (resp.results ?? []).map((r) => ({
        title: r.title,
        url: r.url,
        content: r.content,
        score: r.score,
        publishedDate: r.publishedDate ?? null,
      })),
    };
  }

  // ---- Composio SaaS Connectors ----

  async listToolkits(userId: string): Promise<ComposioToolkitDto[]> {
    const session = await this.composioClient.sessions.create(userId, {
      manageConnections: false,
    });
    const result = await session.toolkits({
      toolkits: [...COMPOSIO_FEATURED_TOOLKITS],
      limit: 50,
    });
    return result.items.map((item) => ({
      slug: item.slug,
      name: item.name,
      description: `${item.name} integration via Composio`,
      logo: item.logo ?? null,
      connected: Boolean(item.connection?.isActive),
      connectionId: item.connection?.connectedAccount?.id ?? null,
    }));
  }

  async searchTools(
    _userId: string,
    query: string,
    toolkit?: string,
    limit = 10,
  ): Promise<ComposioToolDto[]> {
    const rawList = await this.composioClient.tools.getRawComposioTools(
      toolkit
        ? { search: query, toolkits: [toolkit], limit }
        : { search: query, toolkits: [...COMPOSIO_FEATURED_TOOLKITS], limit },
    );
    return rawList.map((tool) => ({
      slug: tool.slug,
      name: tool.name || tool.slug,
      description: tool.description || "",
      toolkit: tool.toolkit?.slug || toolkit || "unknown",
      parameters: (tool.inputParameters as Record<string, unknown> | undefined) ?? undefined,
    }));
  }

  async executeTool(
    userId: string,
    slug: string,
    args: Record<string, unknown>,
  ): Promise<{ successful: boolean; data: unknown; error?: string | null }> {
    const res = await this.composioClient.tools.execute(slug, {
      userId,
      arguments: args,
    });
    return {
      successful: Boolean(res.successful),
      data: res.data ?? null,
      error: res.error ?? null,
    };
  }

  async connectToolkit(
    userId: string,
    toolkit: string,
    callbackUrl?: string,
  ): Promise<{ redirectUrl: string | null; connectionId: string; status: string }> {
    const session = await this.composioClient.sessions.create(userId, {
      manageConnections: true,
    });
    const req = await session.authorize(toolkit, {
      callbackUrl: callbackUrl || this.config.composioCallbackUrl,
    });
    return {
      redirectUrl: req.redirectUrl ?? null,
      connectionId: req.id,
      status: String(req.status || "INITIATED"),
    };
  }

  async disconnectConnection(userId: string, connectionId: string): Promise<void> {
    const accounts = await this.composioClient.connectedAccounts.list({
      userIds: [userId],
    });
    const owned = accounts.items.some((a) => a.id === connectionId);
    if (!owned) {
      throw OrchError.notFound("Connected account not found");
    }
    await this.composioClient.connectedAccounts.delete(connectionId);
  }

  // ---- Gemini Utility Titles via @earendil-works/pi-ai ----

  async generateTitle(promptText: string): Promise<string> {
    const cleanPrompt = promptText.trim().slice(0, 600);
    const fallbackTitle = cleanPrompt.split(/\s+/).slice(0, 5).join(" ") || "New chat";
    if (!cleanPrompt || this.config.geminiApiKeys.length === 0 || !this.titleModel) {
      return fallbackTitle;
    }

    const key =
      this.config.geminiApiKeys[
        this.geminiCursor++ % this.config.geminiApiKeys.length
      ]!;
    try {
      const result = await this.utilityModels.completeSimple(
        this.titleModel,
        {
          messages: [
            {
              role: "user",
              content: `Reply ONLY with a concise 2 to 5 word title (no quotes, no punctuation) summarizing this coding request:\n\n${cleanPrompt}`,
              timestamp: Date.now(),
            },
          ],
        },
        {
          apiKey: key,
          maxTokens: 48,
          temperature: 0.2,
          reasoning: "minimal",
          signal: AbortSignal.timeout(8_000),
        },
      );
      const raw = contentText(result.content).trim();
      return raw ? raw.replace(/^["']|["']$/g, "").slice(0, 80) : fallbackTitle;
    } catch {
      return fallbackTitle;
    }
  }

  // ---- OpenAI-Compatible NVIDIA Proxy for Electron Desktop ----

  private recordProxyUsage(userId: string, modelId: string | undefined, rawData: string): void {
    const jsonStr = rawData.trim();
    if (!jsonStr || jsonStr === "[DONE]") return;
    try {
      const parsed = JSON.parse(jsonStr) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      if (!parsed.usage) return;
      void this.budget
        .recordUsage(userId, {
          input: parsed.usage.prompt_tokens ?? 0,
          output: parsed.usage.completion_tokens ?? 0,
          modelId,
        })
        .then((status) => {
          this.events.publishUser(userId, { type: "budget_updated", budget: status });
        })
        .catch(() => undefined);
    } catch {
      // Ignore non-JSON frames
    }
  }

  async proxyNvidiaChatCompletions(
    userId: string,
    rawBody: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    await this.budget.assertAvailable(userId);
    const modelId = typeof rawBody.model === "string" ? rawBody.model : undefined;
    const isStream = Boolean(rawBody.stream);
    const body = {
      ...rawBody,
      ...(isStream ? { stream_options: { include_usage: true } } : {}),
    };

    const upstream = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.nvidiaApiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!upstream.ok || !isStream || !upstream.body) {
      if (upstream.ok && !isStream) {
        const clone = upstream.clone();
        void clone
          .json()
          .then(async (payload: unknown) => {
            const usage = (
              payload as { usage?: { prompt_tokens?: number; completion_tokens?: number } }
            )?.usage;
            if (usage) {
              const status = await this.budget.recordUsage(userId, {
                input: usage.prompt_tokens ?? 0,
                output: usage.completion_tokens ?? 0,
                modelId,
              });
              this.events.publishUser(userId, { type: "budget_updated", budget: status });
            }
          })
          .catch(() => undefined);
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
        },
      });
    }

    const [clientStream, inspectStream] = upstream.body.tee();
    void (async () => {
      const reader = inspectStream
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream())
        .getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value?.data) {
            this.recordProxyUsage(userId, modelId, value.data);
          }
        }
      } catch {
        // Upstream aborted or closed
      } finally {
        reader.releaseLock();
      }
    })();

    return new Response(clientStream, {
      status: upstream.status,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
      },
    });
  }

  // ---- AssemblyAI Live Dictation WS ----

  issueTranscribeTicket(userId: string): { ticket: string; wsPath: string; sampleRate: number } {
    const payload = Buffer.from(
      JSON.stringify({ u: userId, exp: Date.now() + 60_000 }),
      "utf8",
    ).toString("base64url");
    const sig = createHmac("sha256", this.ticketSecret)
      .update(payload)
      .digest("base64url");
    const ticket = `${payload}.${sig}`;
    return {
      ticket,
      wsPath: `/v1/transcribe/ws?ticket=${encodeURIComponent(ticket)}`,
      sampleRate: 16_000,
    };
  }

  consumeTranscribeTicket(ticket: string): string | null {
    const dot = ticket.indexOf(".");
    if (dot <= 0) return null;
    const payload = ticket.slice(0, dot);
    const sig = ticket.slice(dot + 1);
    const expected = createHmac("sha256", this.ticketSecret)
      .update(payload)
      .digest("base64url");
    const sigBuf = Buffer.from(sig, "utf8");
    const expectedBuf = Buffer.from(expected, "utf8");
    if (
      sigBuf.length !== expectedBuf.length ||
      !timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return null;
    }
    try {
      const decoded = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
      ) as { u?: unknown; exp?: unknown };
      if (
        typeof decoded.u !== "string" ||
        typeof decoded.exp !== "number" ||
        decoded.exp <= Date.now()
      ) {
        return null;
      }
      return decoded.u;
    } catch {
      return null;
    }
  }

  connectAssemblyAiBridge(clientWs: WebSocket): void {
    const url =
      "wss://streaming.assemblyai.com/v3/ws?speech_model=universal-streaming-english&sample_rate=16000&encoding=pcm_s16le&format_turns=true&inactivity_timeout=20&end_of_turn_confidence_threshold=0.6&min_end_of_turn_silence_when_confident=400&max_turn_silence=1200";
    const upstream = new WebSocket(url, {
      headers: { Authorization: this.config.assemblyAiApiKey },
    });

    const pendingChunks: Array<Buffer | string> = [];
    let upstreamReady = false;

    upstream.on("open", () => {
      upstreamReady = true;
      for (const item of pendingChunks.splice(0)) {
        upstream.send(item);
      }
    });

    upstream.on("message", (data, isBinary) => {
      if (clientWs.readyState !== WebSocket.OPEN || isBinary) return;
      try {
        const msg = JSON.parse(data.toString()) as {
          type?: string;
          transcript?: string;
          end_of_turn?: boolean;
          turn_is_formatted?: boolean;
          error?: string;
        };
        if (msg.error) {
          clientWs.send(JSON.stringify({ type: "error", message: String(msg.error) }));
          return;
        }
        if (msg.type === "Termination") {
          clientWs.send(JSON.stringify({ type: "stopped" }));
          return;
        }
        const text = msg.transcript?.trim() ?? "";
        if (!text) return;
        clientWs.send(
          JSON.stringify({
            type: msg.end_of_turn && msg.turn_is_formatted !== false ? "final" : "partial",
            text,
          }),
        );
      } catch {
        // Ignore malformed upstream JSON frames
      }
    });

    upstream.on("close", (code, reason) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(code === 1005 ? 1000 : code, reason.toString());
      }
    });

    upstream.on("error", () => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1011, "Transcription upstream error");
      }
    });

    clientWs.on("message", (data, isBinary) => {
      const payload = isBinary ? (data as Buffer) : data.toString();
      if (upstreamReady && upstream.readyState === WebSocket.OPEN) {
        upstream.send(payload);
      } else {
        pendingChunks.push(payload);
      }
    });

    clientWs.on("close", () => {
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(JSON.stringify({ type: "Terminate" }));
        upstream.close();
      }
    });
  }
}
