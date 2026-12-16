import {
  ERROR_CODES,
  MONTHLY_BUDGET_USD,
  OrchError,
  computeTurnCostUsd,
  type BudgetStatusDto,
} from "@orch/protocol";
import type { CloudGatewayStorage } from "@orch/storage";

export function currentMonthStartUtc(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}-01`;
}

export class BudgetService {
  constructor(private readonly storage: CloudGatewayStorage) {}

  async getStatus(userId: string): Promise<BudgetStatusDto> {
    return this.storage.getBudgetStatus(userId, currentMonthStartUtc(), MONTHLY_BUDGET_USD);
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

  async recordUsage(
    userId: string,
    usage: { input?: number; output?: number; costTotal?: number; modelId?: string },
  ): Promise<BudgetStatusDto> {
    const input = Math.max(0, Math.floor(usage.input ?? 0));
    const output = Math.max(0, Math.floor(usage.output ?? 0));
    const deltaUsd =
      usage.costTotal !== undefined && usage.costTotal > 0
        ? usage.costTotal
        : computeTurnCostUsd(usage.modelId, input, output);

    if (deltaUsd <= 0) {
      return this.getStatus(userId);
    }

    return this.storage.addBudgetUsage({
      userId,
      monthStart: currentMonthStartUtc(),
      deltaUsd,
      inputTokens: input,
      outputTokens: output,
      limitUsd: MONTHLY_BUDGET_USD,
    });
  }
}
