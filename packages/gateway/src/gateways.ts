import { Composio } from "@composio/core";
import type { UserEventHub } from "@orch/harness";
import {
  DEFAULT_APP_URL,
  GEMINI_OPENAI_BASE_URL,
  MAX_WEB_SEARCH_RESULTS,
  NVIDIA_BASE_URL,
  OrchError,
  UTILITY_MODEL_ID,
  isBilledModel,
  type ComposioMetaToolsResponseDto,
  type ComposioToolkitDto,
  type GatewayChatCompletionsRequestDto,
  type TranscribeTokenResponseDto,
  type WebSearchArgsDto,
  type WebSearchResponseDto,
} from "@orch/protocol";
import { tavily } from "@tavily/core";
import { AssemblyAI } from "assemblyai";
import { createParser } from "eventsource-parser";
import type { BudgetService } from "./budget.ts";

const TOOLKIT_CATALOG_TTL_MS = 15 * 60_000;
const TOOLKIT_PAGE_LIMIT = 1000;
const MAX_CATALOG_PAGES = 20;

export interface GatewayProviderConfig {
  nvidiaApiKey: string;
  geminiApiKeys: string[];
  tavilyApiKey: string;
  composioApiKey: string;
  assemblyAiApiKey: string;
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
  private readonly assemblyAiClient: AssemblyAI;
  private geminiCursor = 0;
  private toolkitCatalogCache: { expiresAt: number; items: CatalogToolkitEntry[] } | null = null;
  private toolkitCatalogInflight: Promise<CatalogToolkitEntry[]> | null = null;

  constructor(
    private readonly config: GatewayProviderConfig,
    private readonly budget: BudgetService,
    private readonly events: UserEventHub,
    private readonly onError?: (err: unknown, context: string) => void,
  ) {
    this.tavilyClient = tavily({ apiKey: config.tavilyApiKey });
    this.composioClient = new Composio({ apiKey: config.composioApiKey });
    this.assemblyAiClient = new AssemblyAI({ apiKey: config.assemblyAiApiKey });
  }

  nextGeminiKey(): string {
    return this.config.geminiApiKeys[this.geminiCursor++ % this.config.geminiApiKeys.length]!;
  }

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
      maxResults: MAX_WEB_SEARCH_RESULTS,
      topic: args.topic ?? "general",
      includeDomains: args.includeDomains,
      excludeDomains: args.excludeDomains,
      includeAnswer: true,
    });
    return {
      query: resp.query || query,
      answer: resp.answer ?? null,
      results: (resp.results ?? []).slice(0, MAX_WEB_SEARCH_RESULTS).map((r) => ({
        title: r.title,
        url: r.url,
        content: r.content,
        score: r.score,
        publishedDate: r.publishedDate ?? null,
      })),
    };
  }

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

          entries.push({ slug, name, description, logo, categories });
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

  async getComposioMetaTools(
    userId: string,
    signal?: AbortSignal,
  ): Promise<ComposioMetaToolsResponseDto> {
    if (signal?.aborted) throw OrchError.badRequest("Aborted");
    const session = await this.composioClient.sessions.create(userId, {
      manageConnections: true,
    });
    const tools = (await session.tools()) as unknown as Record<string, unknown>[];
    return {
      sessionId: session.sessionId,
      tools,
    };
  }

  async executeComposioMetaTool(
    userId: string,
    input: { sessionId: string; toolName: string; arguments: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<{ successful: boolean; data: unknown; error?: string | null }> {
    if (signal?.aborted) throw OrchError.badRequest("Tool execution aborted");
    const session = await this.composioClient.sessions.use(input.sessionId).catch(async () =>
      this.composioClient.sessions.create(userId, { manageConnections: true }),
    );
    const res = await session.execute(input.toolName, input.arguments);
    return {
      successful: res.resultType === "completed",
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
      callbackUrl: callbackUrl || `${DEFAULT_APP_URL}/?oauth=connector`,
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

  private async recordProxyUsage(
    userId: string,
    modelId: string,
    rawData: string,
  ): Promise<void> {
    const jsonStr = rawData.trim();
    if (!jsonStr || jsonStr === "[DONE]") return;
    try {
      const parsed = JSON.parse(jsonStr) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      if (!parsed.usage) return;
      const status = await this.budget.recordUsage(userId, {
        input: parsed.usage.prompt_tokens ?? 0,
        output: parsed.usage.completion_tokens ?? 0,
        modelId,
      });
      this.events.publishUser(userId, { type: "budget_updated", budget: status });
    } catch (err) {
      if (err instanceof SyntaxError) return;
      this.onError?.(err, "recordProxyStreamUsage");
    }
  }

  async proxyChatCompletions(
    userId: string,
    rawBody: GatewayChatCompletionsRequestDto,
    signal?: AbortSignal,
  ): Promise<Response> {
    const modelId = rawBody.model.trim();
    const isUtility = modelId === UTILITY_MODEL_ID;
    const isBilled = !isUtility && isBilledModel(modelId);
    if (!isUtility && !isBilled) {
      throw OrchError.badRequest(`Unsupported model: ${modelId}`);
    }
    if (isBilled) {
      await this.budget.assertAvailable(userId);
    }

    const targetBase = isUtility ? GEMINI_OPENAI_BASE_URL : NVIDIA_BASE_URL;
    const targetKey = isUtility ? this.nextGeminiKey() : this.config.nvidiaApiKey;

    const isStream = rawBody.stream === true;
    const body = {
      ...rawBody,
      ...(isStream && isBilled ? { stream_options: { include_usage: true } } : {}),
    };

    const upstream = await fetch(`${targetBase}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${targetKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });

    const contentType = upstream.headers.get("content-type") || "application/json";
    const upstreamIsSse = contentType.toLowerCase().includes("text/event-stream");

    if (!upstream.ok || !isStream || !upstreamIsSse || !upstream.body) {
      if (upstream.ok && !upstreamIsSse && isBilled) {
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
          .catch((err) => this.onError?.(err, "recordProxyUsage"));
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": contentType },
      });
    }

    if (!isBilled) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no",
        },
      });
    }

    const decoder = new TextDecoder("utf-8", { fatal: false });
    let pendingUsage = Promise.resolve();
    const parser = createParser({
      onEvent: (ev) => {
        if (ev.data) {
          pendingUsage = pendingUsage.then(() =>
            this.recordProxyUsage(userId, modelId, ev.data),
          );
        }
      },
    });
    const drainTail = async () => {
      const tail = decoder.decode();
      if (tail) parser.feed(tail);
      await pendingUsage;
    };
    const inspectStream = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        parser.feed(decoder.decode(chunk, { stream: true }));
      },
      flush: drainTail,
      cancel: drainTail,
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

  async createTranscribeToken(): Promise<TranscribeTokenResponseDto> {
    const expiresInSecs = 60;
    const token = await this.assemblyAiClient.streaming.createTemporaryToken({
      expires_in_seconds: expiresInSecs,
    });
    return { token, expiresInSecs };
  }
}
