import { OrchError, pgBudgetUsage } from "@orch/core";
import { ERROR_CODES, getModelPricing, type BudgetStatusDto, type Usage } from "@orch/protocol";
import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { CloudConfig } from "./config.ts";

export function currentMonthStartUtc(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}-01`;
}

export class BudgetService {
  constructor(
    private readonly config: CloudConfig,
    private readonly db: PostgresJsDatabase<Record<string, never>>,
  ) {}

  async getStatus(userId: string): Promise<BudgetStatusDto> {
    const monthStart = currentMonthStartUtc();
    const rows = await this.db
      .select()
      .from(pgBudgetUsage)
      .where(
        and(
          eq(pgBudgetUsage.userId, userId),
          eq(pgBudgetUsage.monthStart, monthStart),
        ),
      )
      .limit(1);

    const spentUsd = rows[0]?.spentUsd ?? 0;
    const limitUsd = this.config.monthlyBudgetUsd;
    const remainingUsd = Math.max(0, limitUsd - spentUsd);
    return {
      monthStart,
      spentUsd: Number(spentUsd.toFixed(6)),
      limitUsd,
      remainingUsd: Number(remainingUsd.toFixed(6)),
      exceeded: spentUsd >= limitUsd,
    };
  }

  async assertAvailable(userId: string): Promise<BudgetStatusDto> {
    const status = await this.getStatus(userId);
    if (status.exceeded) {
      throw OrchError.rateLimited(
        `Monthly free compute credit of $${status.limitUsd.toFixed(2)} reached. Resets on the 1st of next month.`,
        ERROR_CODES.BUDGET_EXCEEDED,
      );
    }
    return status;
  }

  computeCostUsd(usage: Partial<Usage>, modelId?: string): number {
    if (usage.cost?.total && usage.cost.total > 0) {
      return usage.cost.total;
    }
    const { costInputPerM, costOutputPerM } = getModelPricing(modelId);
    const input = usage.input ?? 0;
    const output = usage.output ?? 0;
    return (input / 1_000_000) * costInputPerM + (output / 1_000_000) * costOutputPerM;
  }

  async recordUsage(
    userId: string,
    usage: { input?: number; output?: number; costTotal?: number; modelId?: string },
  ): Promise<BudgetStatusDto> {
    const monthStart = currentMonthStartUtc();
    const input = Math.max(0, Math.floor(usage.input ?? 0));
    const output = Math.max(0, Math.floor(usage.output ?? 0));
    const deltaUsd =
      usage.costTotal !== undefined && usage.costTotal > 0
        ? usage.costTotal
        : this.computeCostUsd({ input, output }, usage.modelId);
    const now = new Date().toISOString();

    await this.db
      .insert(pgBudgetUsage)
      .values({
        userId,
        monthStart,
        spentUsd: deltaUsd,
        inputTokens: input,
        outputTokens: output,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [pgBudgetUsage.userId, pgBudgetUsage.monthStart],
        set: {
          spentUsd: sql`${pgBudgetUsage.spentUsd} + ${deltaUsd}`,
          inputTokens: sql`${pgBudgetUsage.inputTokens} + ${input}`,
          outputTokens: sql`${pgBudgetUsage.outputTokens} + ${output}`,
          updatedAt: now,
        },
      });

    return this.getStatus(userId);
  }
}
