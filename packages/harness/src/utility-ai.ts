import { UTILITY_MODEL_ID } from "@orch/protocol";
import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { z } from "zod";

export interface LlmEndpointConfig {
  baseUrl: string;
  apiKey: string;
}

const MAX_CACHED_CLIENTS = 32;
const clientPool = new Map<string, OpenAI>();

export function authHeaders(endpoint: LlmEndpointConfig): Record<string, string> {
  return { Authorization: `Bearer ${endpoint.apiKey}` };
}

export function getOpenAiClient(endpoint: LlmEndpointConfig): OpenAI {
  const key = endpoint.baseUrl;
  const existing = clientPool.get(key);
  if (existing) {
    clientPool.delete(key);
    clientPool.set(key, existing);
    return existing;
  }
  const client = new OpenAI({
    baseURL: endpoint.baseUrl,
    apiKey: "per-request",
  });
  if (clientPool.size >= MAX_CACHED_CLIENTS) {
    const oldest = clientPool.keys().next().value;
    if (oldest) clientPool.delete(oldest);
  }
  clientPool.set(key, client);
  return client;
}

const ThreadTitleResultSchema = z.object({
  title: z.string().min(1).max(80),
});

const CompactionSummarySchema = z.object({
  goal: z.string(),
  completed: z.string(),
  filesTouched: z.array(z.string()),
  keyDecisions: z.string(),
  nextSteps: z.string(),
});

function parseJsonObject<T>(raw: string, schema: z.ZodType<T>): T | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  if (!cleaned) return null;
  try {
    return schema.parse(JSON.parse(cleaned));
  } catch {
    return null;
  }
}

export async function generateThreadTitle(opts: {
  endpoint: LlmEndpointConfig;
  userPrompt: string;
  signal?: AbortSignal;
}): Promise<string> {
  const client = getOpenAiClient(opts.endpoint);

  const completion = await client.chat.completions.create(
    {
      model: UTILITY_MODEL_ID,
      temperature: 0.2,
      max_tokens: 60,
      messages: [
        {
          role: "system",
          content:
            'Generate a concise 3-6 word chat thread title summarizing the user\'s request. Return JSON matching {"title":"..."} with no quotes or trailing punctuation inside the title.',
        },
        {
          role: "user",
          content: opts.userPrompt.slice(0, 1200),
        },
      ],
      response_format: { type: "json_object" },
    },
    { signal: opts.signal, headers: authHeaders(opts.endpoint) },
  );

  const content = completion.choices[0]?.message?.content?.trim() || "";
  const parsed = parseJsonObject(content, ThreadTitleResultSchema);
  const raw = parsed?.title?.trim() || content;
  return raw.replace(/^["']|["']$/g, "").slice(0, 80) || "New conversation";
}

function serializeMessagesForCompaction(messages: readonly ChatCompletionMessageParam[]): string {
  const lines: string[] = [];
  for (const msg of messages) {
    const role = msg.role.toUpperCase();
    if (msg.role === "tool") {
      const text =
        typeof msg.content === "string"
          ? msg.content
          : JSON.stringify(msg.content);
      lines.push(`[TOOL ${msg.tool_call_id}] ${text.slice(0, 1500)}`);
      continue;
    }
    if (typeof msg.content === "string" && msg.content) {
      lines.push(`[${role}] ${msg.content.slice(0, 3000)}`);
    } else if (Array.isArray(msg.content)) {
      const textParts = msg.content
        .map((p) => (p.type === "text" ? p.text : `[${p.type}]`))
        .join(" ");
      if (textParts) lines.push(`[${role}] ${textParts.slice(0, 3000)}`);
    }
    if ("tool_calls" in msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      const calls = msg.tool_calls
        .map((tc) =>
          "function" in tc
            ? `${tc.id}:${tc.function.name}(${tc.function.arguments.slice(0, 400)})`
            : tc.type,
        )
        .join(", ");
      lines.push(`[ASSISTANT TOOL_CALLS] ${calls}`);
    }
  }
  return lines.join("\n\n");
}

function estimateMessagesChars(messages: readonly ChatCompletionMessageParam[]): {
  chars: number;
  imageCount: number;
} {
  let chars = 0;
  let imageCount = 0;
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      chars += msg.content.length;
    } else if (Array.isArray(msg.content)) {
      for (const p of msg.content) {
        if (p.type === "text") chars += p.text.length;
        else if (p.type === "image_url") imageCount += 1;
      }
    }
    if ("tool_calls" in msg && Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        if ("function" in tc) {
          chars += tc.function.name.length + tc.function.arguments.length;
        }
      }
    }
  }
  return { chars, imageCount };
}

export async function compactMessagesWithUtilityModel(opts: {
  endpoint: LlmEndpointConfig;
  previousSummary: string | null;
  messagesToCompact: readonly ChatCompletionMessageParam[];
  keptMessages?: readonly ChatCompletionMessageParam[];
  signal?: AbortSignal;
}): Promise<{ summary: string; estimatedTokensAfter: number }> {
  const client = getOpenAiClient(opts.endpoint);

  const transcript = serializeMessagesForCompaction(opts.messagesToCompact);
  const inputBlock = [
    opts.previousSummary ? `Previous Summary:\n${opts.previousSummary}\n\n` : "",
    `Conversation History to Compact:\n${transcript}`,
  ].join("");

  const completion = await client.chat.completions.create(
    {
      model: UTILITY_MODEL_ID,
      temperature: 0,
      max_tokens: 4096,
      messages: [
        {
          role: "system",
          content:
            'Compact the coding session history accurately so the assistant can continue seamlessly without losing requirements, file paths, errors, or next steps. Return JSON matching {"goal":string,"completed":string,"filesTouched":string[],"keyDecisions":string,"nextSteps":string}.',
        },
        { role: "user", content: inputBlock },
      ],
      response_format: { type: "json_object" },
    },
    { signal: opts.signal, headers: authHeaders(opts.endpoint) },
  );

  const content = completion.choices[0]?.message?.content?.trim() || "";
  const p = parseJsonObject(content, CompactionSummarySchema);
  const formatted = p
    ? [
        `Goal: ${p.goal}`,
        `Completed: ${p.completed}`,
        `Files Touched: ${p.filesTouched.join(", ") || "none"}`,
        `Key Decisions: ${p.keyDecisions}`,
        `Next Steps: ${p.nextSteps}`,
      ].join("\n")
    : content || opts.previousSummary || "";

  const keptEstimate = estimateMessagesChars(opts.keptMessages ?? []);
  return {
    summary: formatted,
    estimatedTokensAfter:
      Math.ceil((formatted.length + keptEstimate.chars) / 4) + keptEstimate.imageCount * 1000,
  };
}
