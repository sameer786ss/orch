import { UTILITY_MODEL_ID } from "@orch/protocol";
import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { z } from "zod";

export interface LlmEndpointConfig {
  baseUrl: string;
  apiKey: string;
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
export interface UtilityUsageReport {
  promptTokens: number;
  completionTokens: number;
  modelId: string;
}

export async function generateThreadTitle(opts: {
  endpoint: LlmEndpointConfig;
  userPrompt: string;
  onUsage?: (usage: UtilityUsageReport) => Promise<void>;
}): Promise<string> {
  const client = new OpenAI({
    baseURL: opts.endpoint.baseUrl,
    apiKey: opts.endpoint.apiKey,
  });

  const completion = await client.chat.completions.create({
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
  });

  if (completion.usage && opts.onUsage) {
    await opts.onUsage({
      promptTokens: completion.usage.prompt_tokens ?? 0,
      completionTokens: completion.usage.completion_tokens ?? 0,
      modelId: UTILITY_MODEL_ID,
    }).catch(() => undefined);
  }

  const content = completion.choices[0]?.message?.content?.trim() || "";
  const parsed = parseJsonObject(content, ThreadTitleResultSchema);
  const raw = parsed?.title?.trim() || content;
  return raw.replace(/^["']|["']$/g, "").slice(0, 80) || "New conversation";
}

function serializeMessagesForCompaction(messages: readonly ChatCompletionMessageParam[]): string {
  const lines: string[] = [];
  for (const msg of messages) {
    const role = msg.role.toUpperCase();
    if (typeof msg.content === "string") {
      lines.push(`[${role}] ${msg.content.slice(0, 3000)}`);
    } else if (Array.isArray(msg.content)) {
      const textParts = msg.content
        .map((p) => (p.type === "text" ? p.text : `[${p.type}]`))
        .join(" ");
      lines.push(`[${role}] ${textParts.slice(0, 3000)}`);
    }
    if ("tool_calls" in msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      const names = msg.tool_calls
        .map((tc) => ("function" in tc ? tc.function.name : tc.type))
        .join(", ");
      lines.push(`[ASSISTANT TOOL_CALLS] ${names}`);
    }
  }
  return lines.join("\n\n");
}

export async function compactMessagesWithUtilityModel(opts: {
  endpoint: LlmEndpointConfig;
  previousSummary: string | null;
  messagesToCompact: readonly ChatCompletionMessageParam[];
  onUsage?: (usage: UtilityUsageReport) => Promise<void>;
}): Promise<{ summary: string; estimatedTokensAfter: number }> {
  const client = new OpenAI({
    baseURL: opts.endpoint.baseUrl,
    apiKey: opts.endpoint.apiKey,
  });

  const transcript = serializeMessagesForCompaction(opts.messagesToCompact);
  const inputBlock = [
    opts.previousSummary ? `Previous Summary:\n${opts.previousSummary}\n\n` : "",
    `Conversation History to Compact:\n${transcript}`,
  ].join("");

  const completion = await client.chat.completions.create({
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
  });

  if (completion.usage && opts.onUsage) {
    await opts.onUsage({
      promptTokens: completion.usage.prompt_tokens ?? 0,
      completionTokens: completion.usage.completion_tokens ?? 0,
      modelId: UTILITY_MODEL_ID,
    }).catch(() => undefined);
  }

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

  return {
    summary: formatted,
    estimatedTokensAfter: Math.ceil(formatted.length / 4),
  };
}
