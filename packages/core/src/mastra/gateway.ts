import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { DEFAULT_MODEL_ID, UTILITY_MODEL_ID } from "@orch/protocol";

export interface NvidiaApiConfig {
  baseUrl: string;
  apiKey: string;
}

export function createNvidiaLanguageModel(
  modelId: string,
  creds: NvidiaApiConfig,
) {
  const provider = createOpenAICompatible({
    name: "nvidia",
    baseURL: creds.baseUrl,
    apiKey: creds.apiKey,
    includeUsage: true,
  });
  return provider.chatModel(modelId || DEFAULT_MODEL_ID);
}

export function createGeminiOmLanguageModel(apiKey: string, modelId = UTILITY_MODEL_ID) {
  const provider = createOpenAICompatible({
    name: "google",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKey,
    includeUsage: true,
  });
  return provider.chatModel(modelId);
}
