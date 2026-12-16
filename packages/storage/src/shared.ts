import type {
  ApprovalDecision,
  BudgetStatusDto,
  InteractionDto,
  RunInfoDto,
  RunStatus,
  ThinkingLevel,
  TimelineBlockDto,
  ToolPolicyDto,
} from "@orch/protocol";
import type { StoredLlmMessage, StoredThreadRecord, StoredWorkspaceRecord } from "./types.ts";

export function nowIso(): string {
  return new Date().toISOString();
}

/** Check whether a saved run_command policy permits `command` in `workspaceUri`. */
export function matchesCommandPolicy(
  policies: readonly {
    scope: string;
    workspaceUri: string | null;
    pattern: string;
    decision: string;
  }[],
  workspaceUri: string,
  command: string,
): boolean {
  const normalizedCmd = command.trim();
  if (!normalizedCmd) return false;
  for (const p of policies) {
    if (p.decision !== "allow") continue;
    if (p.scope === "workspace" && p.workspaceUri !== workspaceUri) continue;
    const pat = p.pattern.trim();
    if (!pat) continue;
    if (pat === "*" || pat === normalizedCmd) return true;
    if (pat.endsWith("*") && normalizedCmd.startsWith(pat.slice(0, -1))) return true;
  }
  return false;
}

export function computeBudgetStatus(
  monthStart: string,
  spentUsd: number,
  limitUsd: number,
): BudgetStatusDto {
  const remainingUsd = Math.max(0, limitUsd - spentUsd);
  return {
    monthStart,
    spentUsd: Number(spentUsd.toFixed(6)),
    limitUsd,
    remainingUsd: Number(remainingUsd.toFixed(6)),
    exceeded: spentUsd >= limitUsd,
  };
}

export function buildInteractionRowData(
  userId: string,
  interaction: InteractionDto,
): {
  id: string;
  runId: string;
  threadId: string;
  userId: string;
  kind: string;
  toolCallId: string;
  payloadJson: string;
  status: string;
  resolutionJson: string | null;
  createdAt: string;
  resolvedAt: string | null;
} {
  return {
    id: interaction.id,
    runId: interaction.runId,
    threadId: interaction.threadId,
    userId,
    kind: interaction.kind,
    toolCallId: interaction.toolCallId,
    payloadJson: JSON.stringify(interaction),
    status: interaction.status,
    resolutionJson: null,
    createdAt: interaction.createdAt,
    resolvedAt: interaction.resolvedAt ?? null,
  };
}

export function applyInteractionResolution(
  base: InteractionDto,
  resolution: { decision?: ApprovalDecision; answer?: string },
  resolvedAt: string,
): InteractionDto {
  if (base.kind === "approval") {
    return {
      ...base,
      status: "resolved",
      decision: resolution.decision ?? "deny",
      resolvedAt,
    };
  }
  return {
    ...base,
    status: "resolved",
    answer: resolution.answer ?? "",
    resolvedAt,
  };
}

export function toThreadRecord(row: {
  id: string;
  userId: string;
  title: string;
  workspaceUri: string;
  workspaceLabel: string;
  modelId: string;
  thinkingLevel: string;
  lastPromptTokens: number;
  summary: string | null;
  summaryUpToSeq: number;
  createdAt: string;
  updatedAt: string;
}, activeRun?: RunInfoDto | null): StoredThreadRecord {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    workspaceUri: row.workspaceUri,
    workspaceLabel: row.workspaceLabel,
    modelId: row.modelId,
    thinkingLevel: row.thinkingLevel as ThinkingLevel,
    activeRunId: activeRun?.id ?? null,
    activeRunStatus: activeRun?.status ?? null,
    lastPromptTokens: row.lastPromptTokens,
    summary: row.summary,
    summaryUpToSeq: row.summaryUpToSeq,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toWorkspaceRecord(row: {
  userId: string;
  workspaceUri: string;
  label: string;
  repoUrl: string | null;
  sandboxId: string | null;
  lastUsedAt: string;
}): StoredWorkspaceRecord {
  return {
    userId: row.userId,
    workspaceUri: row.workspaceUri,
    label: row.label,
    repoUrl: row.repoUrl,
    sandboxId: row.sandboxId,
    lastUsedAt: row.lastUsedAt,
  };
}

export function toToolPolicyDto(row: {
  id: string;
  scope: string;
  workspaceUri: string | null;
  toolName: string;
  pattern: string;
  decision: string;
  createdAt: string;
}): ToolPolicyDto {
  return {
    id: row.id,
    scope: row.scope as "global" | "workspace",
    workspaceUri: row.workspaceUri,
    toolName: "run_command",
    pattern: row.pattern,
    decision: "allow",
    createdAt: row.createdAt,
  };
}

export function parseBlockJson(raw: string): TimelineBlockDto {
  return JSON.parse(raw) as TimelineBlockDto;
}

export function toRunInfo(row: {
  id: string;
  threadId: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}): RunInfoDto {
  return {
    id: row.id,
    threadId: row.threadId,
    status: row.status as RunStatus,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    errorMessage: row.errorMessage,
  };
}

export function toLlmMessage(row: {
  id: string;
  threadId: string;
  seq: number;
  role: string;
  messageJson: string;
  createdAt: string;
}): StoredLlmMessage {
  return {
    id: row.id,
    threadId: row.threadId,
    seq: row.seq,
    role: row.role,
    messageJson: JSON.parse(row.messageJson),
    createdAt: row.createdAt,
  };
}

export function buildBlockRowData(block: TimelineBlockDto): {
  id: string;
  threadId: string;
  runId: string;
  seq: number;
  kind: string;
  payloadJson: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
} {
  return {
    id: block.id,
    threadId: block.threadId,
    runId: block.runId,
    seq: block.seq,
    kind: block.kind,
    payloadJson: JSON.stringify(block),
    startedAt: String(block.startedAt),
    finishedAt: block.finishedAt != null ? String(block.finishedAt) : null,
    durationMs: block.durationMs ?? null,
  };
}
