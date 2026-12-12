import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { NVIDIA_MODELS } from "@earendil-works/pi-ai/providers/nvidia.models";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { MODEL_CATALOG } from "@orch/protocol";

export interface NvidiaRuntimeOptions {
  baseUrl: string;
  apiKey: string;
}

const THINKING_LEVEL_MAP = {
  off: null,
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
} as const;

export async function createOrchModelRuntime(
  options: NvidiaRuntimeOptions,
): Promise<ModelRuntime> {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });

  const catalogById = new Map<
    string,
    (typeof NVIDIA_MODELS)[keyof typeof NVIDIA_MODELS]
  >(Object.values(NVIDIA_MODELS).map((model) => [model.id, model]));

  const baseUrl = options.baseUrl.replace(/\/+$/, "");

  runtime.registerProvider("nvidia", {
    name: "NVIDIA NIM",
    api: "openai-completions",
    baseUrl,
    apiKey: options.apiKey,
    authHeader: true,
    models: MODEL_CATALOG.map((m) => {
      const upstream = catalogById.get(m.id);
      return {
        ...(upstream ?? {}),
        id: m.id,
        name: m.name,
        api: "openai-completions" as const,
        provider: "nvidia",
        baseUrl,
        reasoning: m.reasoning,
        input: m.vision ? (["text", "image"] as const) : (["text"] as const),
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        cost: {
          input: m.costInputPerM,
          output: m.costOutputPerM,
          cacheRead: 0,
          cacheWrite: 0,
        },
        thinkingLevelMap: THINKING_LEVEL_MAP,
      };
    }) as never,
  });

  if (options.apiKey) {
    await runtime.setRuntimeApiKey("nvidia", options.apiKey);
  }

  return runtime;
}

export function resolveModelSelection(
  runtime: ModelRuntime,
  requestedModelId?: string,
) {
  const fallbackId = MODEL_CATALOG[0]!.id;
  const targetId =
    requestedModelId && MODEL_CATALOG.some((m) => m.id === requestedModelId)
      ? requestedModelId
      : fallbackId;
  const model = runtime.getModel("nvidia", targetId);
  if (!model) {
    throw new Error(`Model not registered in ModelRuntime: ${targetId}`);
  }
  return model;
}
