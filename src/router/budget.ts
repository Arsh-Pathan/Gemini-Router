import type { BudgetConfig, BudgetLedger } from "../types.js";

export class RouterBudgetExceededError extends Error {
  readonly code = "BUDGET_EXCEEDED" as const;
  readonly dailyUtilization?: number;
  readonly monthlyUtilization?: number;

  constructor(
    message: string,
    details?: { dailyUtilization?: number; monthlyUtilization?: number }
  ) {
    super(message);
    this.name = "RouterBudgetExceededError";
    this.dailyUtilization = details?.dailyUtilization;
    this.monthlyUtilization = details?.monthlyUtilization;
  }
}

export const DEFAULT_BUDGET_CONFIG: BudgetConfig = {
  enabled: false,
  dailyLimitUsd: 5.0,
  monthlyLimitUsd: 50.0,
  softLimitRatio: 0.8,
  hardAction: "downgrade",
};

function utcDateKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function utcMonthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function safeNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

export function createInitialBudgetLedger(now: Date = new Date()): BudgetLedger {
  return {
    schemaVersion: 1,
    dailyDate: utcDateKey(now),
    dailySpendUsd: 0,
    dailyTokens: 0,
    monthlyKey: utcMonthKey(now),
    monthlySpendUsd: 0,
    monthlyTokens: 0,
    updatedAt: now.toISOString(),
  };
}

export function rolloverBudgetLedger(
  ledger: BudgetLedger,
  now: Date = new Date()
): BudgetLedger {
  const currentDate = utcDateKey(now);
  const currentMonth = utcMonthKey(now);

  const dayRolled = ledger.dailyDate !== currentDate;
  const monthRolled = ledger.monthlyKey !== currentMonth;

  return {
    schemaVersion:
      typeof ledger.schemaVersion === "number" &&
      Number.isFinite(ledger.schemaVersion)
        ? ledger.schemaVersion
        : 1,
    dailyDate: currentDate,
    dailySpendUsd: dayRolled ? 0 : safeNonNegative(ledger.dailySpendUsd),
    dailyTokens: dayRolled ? 0 : Math.round(safeNonNegative(ledger.dailyTokens)),
    monthlyKey: currentMonth,
    monthlySpendUsd: monthRolled ? 0 : safeNonNegative(ledger.monthlySpendUsd),
    monthlyTokens: monthRolled
      ? 0
      : Math.round(safeNonNegative(ledger.monthlyTokens)),
    updatedAt:
      dayRolled || monthRolled
        ? now.toISOString()
        : ledger.updatedAt || now.toISOString(),
  };
}

export function applyBudgetSpend(
  ledger: BudgetLedger,
  deltaUsd: number,
  deltaTokens: number,
  now: Date = new Date()
): BudgetLedger {
  const rolled = rolloverBudgetLedger(ledger, now);
  const addUsd = safeNonNegative(deltaUsd);
  const addTokens = Math.round(safeNonNegative(deltaTokens));

  return {
    ...rolled,
    dailySpendUsd: Number((rolled.dailySpendUsd + addUsd).toFixed(6)),
    dailyTokens: rolled.dailyTokens + addTokens,
    monthlySpendUsd: Number((rolled.monthlySpendUsd + addUsd).toFixed(6)),
    monthlyTokens: rolled.monthlyTokens + addTokens,
    updatedAt: now.toISOString(),
  };
}

export function evaluateBudget(
  config: BudgetConfig | undefined,
  ledger: BudgetLedger,
  estimatedCostUsd = 0,
  now: Date = new Date()
): {
  action: "none" | "soft_downgrade" | "hard_downgrade" | "blocked";
  dailyUtilization: number;
  monthlyUtilization: number;
  reason?: string;
} {
  const rolled = rolloverBudgetLedger(ledger, now);
  const cfg = config ?? DEFAULT_BUDGET_CONFIG;
  const projectedDelta = safeNonNegative(estimatedCostUsd);

  const dailyLimit = safeNonNegative(cfg.dailyLimitUsd);
  const monthlyLimit = safeNonNegative(cfg.monthlyLimitUsd);

  const projectedDaily = rolled.dailySpendUsd + projectedDelta;
  const projectedMonthly = rolled.monthlySpendUsd + projectedDelta;

  const dailyUtilization =
    dailyLimit > 0 ? Number((projectedDaily / dailyLimit).toFixed(4)) : 0;
  const monthlyUtilization =
    monthlyLimit > 0 ? Number((projectedMonthly / monthlyLimit).toFixed(4)) : 0;

  if (!cfg.enabled) {
    return {
      action: "none",
      dailyUtilization,
      monthlyUtilization,
    };
  }

  const maxUtil = Math.max(dailyUtilization, monthlyUtilization);
  const dailyHitHard = dailyLimit > 0 && projectedDaily >= dailyLimit;
  const monthlyHitHard = monthlyLimit > 0 && projectedMonthly >= monthlyLimit;

  if (dailyHitHard || monthlyHitHard) {
    const scope = dailyHitHard
      ? `daily spend ($${projectedDaily.toFixed(4)} / $${dailyLimit.toFixed(2)})`
      : `monthly spend ($${projectedMonthly.toFixed(4)} / $${monthlyLimit.toFixed(2)})`;
    return {
      action: cfg.hardAction === "block" ? "blocked" : "hard_downgrade",
      dailyUtilization,
      monthlyUtilization,
      reason: `Hard budget limit reached on ${scope}`,
    };
  }

  if (maxUtil >= cfg.softLimitRatio) {
    const pct = Math.round(maxUtil * 100);
    return {
      action: "soft_downgrade",
      dailyUtilization,
      monthlyUtilization,
      reason: `Soft budget threshold reached (${pct}% utilization >= ${Math.round(
        cfg.softLimitRatio * 100
      )}%)`,
    };
  }

  return {
    action: "none",
    dailyUtilization,
    monthlyUtilization,
  };
}
