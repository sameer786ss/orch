import { Composio } from "@composio/core";
import { contentText, createModels, type Model, type Models } from "@earendil-works/pi-ai";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { OrchError, type UserEventHub } from "@orch/core";
import {
  CLOUD_SCRATCH_WORKSPACE,
  DictationClientFrameSchema,
  NVIDIA_BASE_URL,
  UTILITY_MODEL_ID,
  type ComposioToolDto,
  type ComposioToolkitDto,
  type WebSearchArgsDto,
  type WebSearchResponseDto,
  type WsTicketPurpose,
  type WsTicketResponseDto,
} from "@orch/protocol";
import * as Sentry from "@sentry/node";
import { tavily } from "@tavily/core";
import { createParser } from "eventsource-parser";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import WebSocket from "ws";
import type { BudgetService } from "./budget.ts";
import type { CloudConfig } from "./config.ts";

const WS_TICKET_TTL_MS = 60_000;
const MAX_ACTIVE_TICKETS = 4096;
const MAX_PENDING_AUDIO_CHUNKS = 64;
const WS_HEARTBEAT_MS = 25_000;
const TOOLKIT_CATALOG_TTL_MS = 15 * 60_000;
const TOOLKIT_PAGE_LIMIT = 1000;
const MAX_CATALOG_PAGES = 20;

interface IssuedWsTicket {
  userId: string;
  purpose: WsTicketPurpose;
  workspaceUri?: string;
  exp: number;
}

interface CatalogToolkitEntry {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  categories: string[];
}

export class CloudGateways {
  private readonly tavilyClient: ReturnType<typeof tavily>;
  private readonly composioClient: Composio;
  private readonly utilityModels: Models;
  private readonly titleModel: Model<"google-generative-ai">;
  private readonly ticketSecret: Buffer;
  private readonly issuedTickets = new Map<string, IssuedWsTicket>();
  private geminiCursor = 0;
  private toolkitCatalogCache: { expiresAt: number; items: CatalogToolkitEntry[] } | null = null;
  private toolkitCatalogInflight: Promise<CatalogToolkitEntry[]> | null = null;

  constructor(
    private readonly config: CloudConfig,
    private readonly budget: BudgetService,
    private readonly events: UserEventHub,
  ) {
    this.tavilyClient = tavily({ apiKey: config.tavilyApiKey });
    this.composioClient = new Composio({ apiKey: config.composioApiKey });
    this.ticketSecret = Buffer.from(config.wsTicketSecret, "utf8");

    const models = createModels();
    models.setProvider(googleProvider());
    this.utilityModels = models;
    const resolvedTitleModel = models.getModel("google", UTILITY_MODEL_ID) as
      | Model<"google-generative-ai">
      | undefined;
    if (!resolvedTitleModel) {
      throw new Error(`Utility title model not found in pi-ai registry: ${UTILITY_MODEL_ID}`);
    }
    this.titleModel = resolvedTitleModel;
  }

  // ---- Tavily Web Search ----

  async webSearch(args: WebSearchArgsDto, signal?: AbortSignal): Promise<WebSearchResponseDto> {
    if (signal?.aborted) {
      throw OrchError.badRequest("Search aborted");
    }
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

  private async loadToolkitCatalog(): Promise<CatalogToolkitEntry[]> {
    const now = Date.now();
    if (this.toolkitCatalogCache && this.toolkitCatalogCache.expiresAt > now) {
      return this.toolkitCatalogCache.items;
    }
    if (this.toolkitCatalogInflight) {
      return this.toolkitCatalogInflight;
    }

    this.toolkitCatalogInflight = (async () => {
      const client = this.composioClient.getClient();
      const seen = new Set<string>();
      const entries: CatalogToolkitEntry[] = [];
      let cursor: string | undefined;

      for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
        const response = await client.toolkits.list({
          sort_by: "usage",
          limit: TOOLKIT_PAGE_LIMIT,
          ...(cursor ? { cursor } : {}),
        });
        for (const item of response.items ?? []) {
          const slug = item.slug?.trim();
          if (!slug) continue;
          const key = slug.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);

          const rawCategories = item.meta?.categories ?? [];
          const categories = rawCategories
            .map((cat) => (typeof cat === "string" ? cat : cat?.name ?? cat?.id ?? "").trim())
            .filter((name, idx, arr) => name.length > 0 && arr.indexOf(name) === idx);

          const name = item.name?.trim() || slug;
          const description = item.meta?.description?.trim() || `${name} integration`;
          const logo = item.meta?.logo?.trim() || null;

          entries.push({
            slug,
            name,
            description,
            logo,
            categories,
          });
        }

        const nextCursor = response.next_cursor ?? undefined;
        if (!nextCursor || nextCursor === cursor) break;
        cursor = nextCursor;
      }

      this.toolkitCatalogCache = {
        expiresAt: Date.now() + TOOLKIT_CATALOG_TTL_MS,
        items: entries,
      };
      return entries;
    })();

    try {
      return await this.toolkitCatalogInflight;
    } finally {
      this.toolkitCatalogInflight = null;
    }
  }

  private async loadActiveConnections(userId: string): Promise<Map<string, string>> {
    const bySlug = new Map<string, string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
      const accounts = await this.composioClient.connectedAccounts.list({
        userIds: [userId],
        statuses: ["ACTIVE"],
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      for (const account of accounts.items ?? []) {
        const slug = account.toolkit?.slug?.trim().toLowerCase();
        if (slug && !bySlug.has(slug)) {
          bySlug.set(slug, account.id);
        }
      }
      const nextCursor = accounts.nextCursor ?? undefined;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }

    return bySlug;
  }

  async listToolkits(userId: string): Promise<ComposioToolkitDto[]> {
    const [catalog, activeBySlug] = await Promise.all([
      this.loadToolkitCatalog(),
      this.loadActiveConnections(userId),
    ]);

    const connected: ComposioToolkitDto[] = [];
    const available: ComposioToolkitDto[] = [];
    const matchedSlugs = new Set<string>();

    for (const item of catalog) {
      const key = item.slug.toLowerCase();
      const connectionId = activeBySlug.get(key) ?? null;
      const dto: ComposioToolkitDto = {
        slug: item.slug,
        name: item.name,
        description: item.description,
        logo: item.logo,
        categories: item.categories.length > 0 ? item.categories : undefined,
        connected: connectionId !== null,
        connectionId,
      };
      if (connectionId !== null) {
        matchedSlugs.add(key);
        connected.push(dto);
      } else {
        available.push(dto);
      }
    }

    // Preserve any active user connection whose toolkit is not in the public catalog listing.
    for (const [slug, connectionId] of activeBySlug) {
      if (matchedSlugs.has(slug)) continue;
      connected.push({
        slug,
        name: slug.charAt(0).toUpperCase() + slug.slice(1),
        description: `${slug} integration`,
        logo: null,
        connected: true,
        connectionId,
      });
    }

    return [...connected, ...available];
  }

  async searchTools(
    _userId: string,
    query: string,
    toolkit?: string,
    limit = 10,
    signal?: AbortSignal,
  ): Promise<ComposioToolDto[]> {
    if (signal?.aborted) {
      throw OrchError.badRequest("Tool search aborted");
    }
    const rawList = await this.composioClient.tools.getRawComposioTools(
      toolkit ? { search: query, toolkits: [toolkit], limit } : { search: query, limit },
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
    signal?: AbortSignal,
  ): Promise<{ successful: boolean; data: unknown; error?: string | null }> {
    if (signal?.aborted) {
      throw OrchError.badRequest("Tool execution aborted");
    }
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
    let cursor: string | undefined;
    let owned = false;
    for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
      const accounts = await this.composioClient.connectedAccounts.list({
        userIds: [userId],
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      if ((accounts.items ?? []).some((a) => a.id === connectionId)) {
        owned = true;
        break;
      }
      const nextCursor = accounts.nextCursor ?? undefined;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }
    if (!owned) {
      throw OrchError.notFound("Connected account not found");
    }
    await this.composioClient.connectedAccounts.delete(connectionId);
  }

  // ---- Gemini Utility Titles via @earendil-works/pi-ai ----

  async generateTitle(promptText: string): Promise<string> {
    const cleanPrompt = promptText.trim().slice(0, 600);
    if (!cleanPrompt) {
      throw OrchError.badRequest("Prompt must not be empty");
    }

    const key =
      this.config.geminiApiKeys[
        this.geminiCursor++ % this.config.geminiApiKeys.length
      ]!;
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
        reasoning: "low",
        signal: AbortSignal.timeout(8_000),
      },
    );
    const raw = contentText(result.content).trim().replace(/^["']|["']$/g, "");
    if (!raw) {
      throw OrchError.internal("Utility title model returned empty response");
    }
    return raw.slice(0, 80);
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
        .catch((err) => {
          Sentry.withScope((scope) => {
            scope.setUser({ id: userId });
            scope.setTag("orch.area", "budget");
            scope.setTag("orch.action", "record_proxy_stream_usage");
            if (modelId) scope.setTag("orch.model", modelId);
            Sentry.captureException(err);
          });
        });
    } catch {
      // Non-JSON SSE comment/heartbeat frame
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
          .catch((err) => {
            Sentry.withScope((scope) => {
              scope.setUser({ id: userId });
              scope.setTag("orch.area", "budget");
              scope.setTag("orch.action", "record_proxy_usage");
              if (modelId) scope.setTag("orch.model", modelId);
              Sentry.captureException(err);
            });
          });
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
        },
      });
    }

    // Single pass-through inspector so client abort cancels upstream immediately without tee buffering
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const parser = createParser({
      onEvent: (ev) => {
        if (ev.data) {
          this.recordProxyUsage(userId, modelId, ev.data);
        }
      },
    });
    const inspectStream = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        parser.feed(decoder.decode(chunk, { stream: true }));
      },
      flush() {
        const tail = decoder.decode();
        if (tail) parser.feed(tail);
      },
    });

    return new Response(upstream.body.pipeThrough(inspectStream), {
      status: upstream.status,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
      },
    });
  }

  // ---- Unified Single-Use Signed WebSocket Tickets (Terminal + Dictation) ----

  private pruneExpiredTickets(now: number): void {
    for (const [nonce, meta] of this.issuedTickets) {
      if (meta.exp <= now) {
        this.issuedTickets.delete(nonce);
      }
    }
    while (this.issuedTickets.size >= MAX_ACTIVE_TICKETS) {
      const oldestKey = this.issuedTickets.keys().next().value;
      if (!oldestKey) break;
      this.issuedTickets.delete(oldestKey);
    }
  }

  issueWsTicket(
    userId: string,
    purpose: WsTicketPurpose,
    workspaceUri?: string,
  ): WsTicketResponseDto {
    const now = Date.now();
    this.pruneExpiredTickets(now);
    const nonce = randomBytes(16).toString("base64url");
    const exp = now + WS_TICKET_TTL_MS;
    const normalizedWorkspace =
      purpose === "terminal" ? (workspaceUri || CLOUD_SCRATCH_WORKSPACE) : undefined;

    this.issuedTickets.set(nonce, {
      userId,
      purpose,
      workspaceUri: normalizedWorkspace,
      exp,
    });

    const payload = Buffer.from(
      JSON.stringify({ n: nonce, p: purpose, exp }),
      "utf8",
    ).toString("base64url");
    const sig = createHmac("sha256", this.ticketSecret)
      .update(payload)
      .digest("base64url");
    const ticket = `${payload}.${sig}`;

    if (purpose === "transcribe") {
      return {
        ticket,
        wsPath: `/v1/transcribe/ws?ticket=${encodeURIComponent(ticket)}`,
        expiresInSecs: Math.floor(WS_TICKET_TTL_MS / 1000),
        sampleRate: 16_000,
      };
    }

    return {
      ticket,
      wsPath: `/v1/terminal/ws?ticket=${encodeURIComponent(ticket)}`,
      expiresInSecs: Math.floor(WS_TICKET_TTL_MS / 1000),
    };
  }

  consumeWsTicket(
    ticket: string,
    expectedPurpose: WsTicketPurpose,
  ): { userId: string; workspaceUri?: string } | null {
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

    let decoded: { n?: unknown; p?: unknown; exp?: unknown };
    try {
      decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        n?: unknown;
        p?: unknown;
        exp?: unknown;
      };
    } catch {
      return null;
    }

    if (
      typeof decoded.n !== "string" ||
      decoded.p !== expectedPurpose ||
      typeof decoded.exp !== "number" ||
      decoded.exp <= Date.now()
    ) {
      return null;
    }

    const stored = this.issuedTickets.get(decoded.n);
    if (!stored) return null;
    // Atomic single-use deletion
    this.issuedTickets.delete(decoded.n);
    if (stored.purpose !== expectedPurpose || stored.exp <= Date.now()) {
      return null;
    }
    return {
      userId: stored.userId,
      workspaceUri: stored.workspaceUri,
    };
  }

  // ---- AssemblyAI Live Dictation WS ----

  connectAssemblyAiBridge(clientWs: WebSocket): void {
    const url =
      "wss://streaming.assemblyai.com/v3/ws?speech_model=universal-streaming-english&sample_rate=16000&encoding=pcm_s16le&format_turns=true&inactivity_timeout=20&end_of_turn_confidence_threshold=0.6&min_end_of_turn_silence_when_confident=400&max_turn_silence=1200";
    const upstream = new WebSocket(url, {
      headers: { Authorization: this.config.assemblyAiApiKey },
    });

    const pendingChunks: Array<Buffer | string> = [];
    let upstreamReady = false;
    let alive = true;

    const heartbeat = setInterval(() => {
      if (!alive) {
        clientWs.terminate();
        return;
      }
      alive = false;
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.ping();
      }
    }, WS_HEARTBEAT_MS);
    heartbeat.unref();

    clientWs.on("pong", () => {
      alive = true;
    });

    const cleanup = () => {
      clearInterval(heartbeat);
      pendingChunks.length = 0;
    };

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
          Sentry.captureMessage(`AssemblyAI upstream error: ${String(msg.error)}`, {
            level: "error",
            tags: { "orch.area": "dictation", "orch.action": "assemblyai_message_error" },
          });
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
      cleanup();
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(code === 1005 ? 1000 : code, reason.toString());
      }
    });

    upstream.on("error", (err) => {
      cleanup();
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "dictation");
        scope.setTag("orch.action", "assemblyai_ws_error");
        Sentry.captureException(err);
      });
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1011, "Transcription upstream error");
      }
    });

    clientWs.on("message", (data, isBinary) => {
      let payload: Buffer | string;
      if (isBinary) {
        payload = data as Buffer;
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(data.toString());
        } catch {
          clientWs.close(1003, "Invalid dictation control frame");
          return;
        }
        const valid = DictationClientFrameSchema.safeParse(parsed);
        if (!valid.success) {
          clientWs.close(1003, "Invalid dictation control frame");
          return;
        }
        payload = JSON.stringify(valid.data);
      }

      if (upstreamReady && upstream.readyState === WebSocket.OPEN) {
        upstream.send(payload);
      } else {
        if (pendingChunks.length >= MAX_PENDING_AUDIO_CHUNKS) {
          cleanup();
          upstream.close();
          clientWs.close(1008, "Transcription upstream connect timeout");
          return;
        }
        pendingChunks.push(payload);
      }
    });

    clientWs.on("close", () => {
      cleanup();
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(JSON.stringify({ type: "Terminate" }));
        upstream.close();
      } else if (upstream.readyState === WebSocket.CONNECTING) {
        upstream.terminate();
      }
    });
  }
}
