import crypto from "node:crypto";
import { refineWithDecisionApi } from "../classifier/decision-api.js";
import { computeModelCost } from "../classifier/engine.js";
import type {
  BudgetConfig,
  BudgetLedger,
  CircuitStoreData,
  ClassificationResult,
  DeclarativeRule,
  OverrideStoreData,
  PromptAnalysisInput,
  RouteExecutionResult,
  RouterPreferences,
  RoutingAnalyticsSummary,
  SimulatedErrorType,
  TelemetryEntry,
} from "../types.js";
import { sanitizeSessionId } from "../utils/security.js";
import { evaluateBudget, DEFAULT_BUDGET_CONFIG } from "./budget.js";
import {
  createInitialCircuitStore,
  projectEffectiveCircuitStore,
  releaseHalfOpenLease,
  tryAcquireHalfOpenLease,
} from "./circuit-breaker.js";
import {
  createInteractionsExecutor,
  type ModelExecutorFn,
} from "./executor.js";
import { executeWithFallback, FallbackExhaustedError } from "./fallback.js";
import { LightweightGeminiRouter } from "./lightweight.js";
import { validateAndMergePreferences } from "./preferences.js";

export class GeminiRouter extends LightweightGeminiRouter {
  private readonly executor: ModelExecutorFn;

  constructor(options?: { dataDir?: string; executor?: ModelExecutorFn }) {
    super(options);
    this.executor = options?.executor ?? createInteractionsExecutor();
  }

  override updatePreferences(
    patch: Parameters<typeof validateAndMergePreferences>[1]
  ): RouterPreferences {
    return this.store.updatePreferencesAtomic((current) => {
      // If blockedModels is updated explicitly (e.g. from Studio toggle) without allowedModels,
      // keep allowedModels free of newly enabled models / prune blocked models cleanly when needed.
      const nextPatch = { ...patch };
      if (
        patch.blockedModels &&
        patch.allowedModels === undefined &&
        current.allowedModels.length > 0
      ) {
        const nextBlockedSet = new Set(patch.blockedModels);
        const previouslyBlocked = new Set(current.blockedModels);
        const reEnabled = [...previouslyBlocked].filter(
          (m) => !nextBlockedSet.has(m)
        );
        if (reEnabled.length > 0) {
          nextPatch.allowedModels = Array.from(
            new Set([...current.allowedModels, ...reEnabled])
          );
        }
      }
      return validateAndMergePreferences(current, nextPatch);
    });
  }

  override getOverrides(): OverrideStoreData {
    return this.store.getOverrides();
  }

  getCircuitStore(): CircuitStoreData {
    return this.store.getCircuitStore();
  }

  getEffectiveCircuitStore(now: Date = new Date()): CircuitStoreData {
    return projectEffectiveCircuitStore(this.store.getCircuitStore(), now);
  }

  resetCircuits(): CircuitStoreData {
    return this.store.saveCircuitStore(createInitialCircuitStore());
  }

  updateBudget(patch: Partial<BudgetConfig>): BudgetConfig {
    const current = this.store.getPreferences();
    const mergedBudget: BudgetConfig = {
      ...(current.budget ?? DEFAULT_BUDGET_CONFIG),
      ...patch,
    };
    const updated = this.updatePreferences({ budget: mergedBudget });
    return updated.budget ?? mergedBudget;
  }

  override getBudgetStatus(now: Date = new Date()): {
    config: BudgetConfig | undefined;
    ledger: BudgetLedger;
    evaluation: ReturnType<typeof evaluateBudget>;
  } {
    return super.getBudgetStatus(now);
  }

  upsertRule(rule: DeclarativeRule): DeclarativeRule[] {
    const current = this.store.getPreferences();
    const existing = [...(current.rules ?? [])];
    const idx = existing.findIndex((r) => r.id === rule.id);
    if (idx >= 0) {
      existing[idx] = rule;
    } else {
      existing.push(rule);
    }
    const updated = this.updatePreferences({ rules: existing });
    return updated.rules ?? [];
  }

  deleteRule(ruleId: string): DeclarativeRule[] {
    const current = this.store.getPreferences();
    const next = (current.rules ?? []).filter((r) => r.id !== ruleId);
    const updated = this.updatePreferences({ rules: next });
    return updated.rules ?? [];
  }

  async classify(
    input: PromptAnalysisInput,
    options?: {
      recordTelemetry?: boolean;
      source?: TelemetryEntry["source"];
      skipHybridApi?: boolean;
    }
  ): Promise<ClassificationResult> {
    const prefs = this.store.getPreferences();
    const localResult = await this.classifyLocal(input, {
      recordTelemetry: false,
    });

    const finalResult = options?.skipHybridApi
      ? localResult
      : await refineWithDecisionApi(localResult, prefs);

    if (options?.recordTelemetry) {
      const sanitizedSid = sanitizeSessionId(input.sessionId);
      this.store.appendTelemetry({
        id: crypto.randomUUID(),
        timestamp: finalResult.timestamp,
        sessionId: sanitizedSid,
        promptPreview: finalResult.promptPreview,
        selectedModel: finalResult.selectedModel,
        executedModel: finalResult.selectedModel,
        tier: finalResult.tier,
        thinkingLevel: finalResult.thinkingLevel,
        weightedScore: finalResult.weightedScore,
        dimensions: finalResult.dimensions,
        overrideApplied: finalResult.overrideApplied,
        overrideSource: finalResult.overrideSource,
        fallbackTriggered: false,
        savingsPercent: finalResult.costEstimate.savingsPercent,
        savingsUsd: finalResult.costEstimate.savingsUsd,
        totalContextTokens: finalResult.totalContextTokens,
        source: options.source ?? "mcp_classify",
        status: "success",
        routeCategory: finalResult.routeCategory,
        budgetAction: finalResult.budgetAction,
      });
    }

    return finalResult;
  }

  async routeAndExecute(
    input: PromptAnalysisInput,
    options?: {
      systemInstruction?: string;
      dryRun?: boolean;
      simulateError?: SimulatedErrorType;
      simulateFailModels?: ClassificationResult["selectedModel"][];
      source?: TelemetryEntry["source"];
      persistCircuitState?: boolean;
    }
  ): Promise<RouteExecutionResult> {
    const prefs = this.store.getPreferences();
    const classification = await this.classify(input, { recordTelemetry: false });
    const circuitStore = this.store.getCircuitStore();
    const sanitizedSid = sanitizeSessionId(input.sessionId);

    const shouldPersistCircuits =
      options?.persistCircuitState === true ||
      (options?.persistCircuitState !== false && !options?.simulateError);

    try {
      const { result, updatedCircuitStore } = await executeWithFallback({
        classification,
        prefs,
        circuitStore,
        executor: this.executor,
        systemInstruction: options?.systemInstruction,
        dryRun: options?.dryRun,
        simulateError: options?.simulateError,
        simulateFailModels: options?.simulateFailModels,
        acquireHalfOpenLease: shouldPersistCircuits
          ? (model) => {
              let acquired = false;
              this.store.updateCircuitStoreAtomic((latest) => {
                const res = tryAcquireHalfOpenLease(latest, model, 30_000);
                acquired = res.acquired;
                return res.store;
              });
              return acquired;
            }
          : undefined,
        releaseHalfOpenLease: shouldPersistCircuits
          ? (model) => {
              this.store.updateCircuitStoreAtomic((latest) =>
                releaseHalfOpenLease(latest, model)
              );
            }
          : undefined,
      });

      if (shouldPersistCircuits) {
        const touched = new Set<ClassificationResult["selectedModel"]>([
          classification.selectedModel,
          result.executedModel,
          ...result.attempts.map((a) => a.model),
        ]);
        this.store.updateCircuitStoreAtomic((latest) => {
          const merged = { ...latest };
          for (const m of touched) {
            merged[m] = updatedCircuitStore[m];
          }
          return merged;
        });
      }

      const inputTok =
        result.usage?.inputTokens ??
        classification.costEstimate.estimatedInputTokens;
      const outputTok =
        result.usage?.outputTokens ??
        classification.costEstimate.estimatedOutputTokens;
      const actualCostUsd = computeModelCost(
        result.executedModel,
        inputTok,
        outputTok
      );
      const baselineCostUsd = computeModelCost(
        "gemini-4-carbon",
        inputTok,
        outputTok
      );
      const savingsUsd = Number(
        Math.max(0, baselineCostUsd - actualCostUsd).toFixed(6)
      );
      const savingsPercent =
        baselineCostUsd > 0
          ? Math.round((savingsUsd / baselineCostUsd) * 1000) / 10
          : 0;

      result.actualCostUsd = actualCostUsd;

      if (!options?.dryRun && !options?.simulateError) {
        this.store.recordBudgetSpend(actualCostUsd, inputTok + outputTok);
      }

      this.store.appendTelemetry({
        id: crypto.randomUUID(),
        timestamp: classification.timestamp,
        sessionId: sanitizedSid,
        promptPreview: classification.promptPreview,
        selectedModel: classification.selectedModel,
        executedModel: result.executedModel,
        tier: classification.tier,
        thinkingLevel:
          result.executedThinkingLevel ?? classification.thinkingLevel,
        weightedScore: classification.weightedScore,
        dimensions: classification.dimensions,
        overrideApplied: classification.overrideApplied,
        overrideSource: classification.overrideSource,
        fallbackTriggered: result.fallbackTriggered,
        savingsPercent,
        savingsUsd,
        totalContextTokens: classification.totalContextTokens,
        source: options?.source ?? "mcp_execute",
        status: "success",
        actualCostUsd,
        routeCategory: classification.routeCategory,
        budgetAction: classification.budgetAction,
      });

      return result;
    } catch (err) {
      if (err instanceof FallbackExhaustedError) {
        if (shouldPersistCircuits) {
          const touched = new Set(err.attempts.map((a) => a.model));
          this.store.updateCircuitStoreAtomic((latest) => {
            const merged = { ...latest };
            for (const m of touched) {
              merged[m] = err.updatedCircuitStore[m];
            }
            return merged;
          });
        }

        this.store.appendTelemetry({
          id: crypto.randomUUID(),
          timestamp: classification.timestamp,
          sessionId: sanitizedSid,
          promptPreview: classification.promptPreview,
          selectedModel: classification.selectedModel,
          executedModel: classification.selectedModel,
          tier: classification.tier,
          thinkingLevel: classification.thinkingLevel,
          weightedScore: classification.weightedScore,
          dimensions: classification.dimensions,
          overrideApplied: classification.overrideApplied,
          overrideSource: classification.overrideSource,
          fallbackTriggered: err.attempts.some(
            (a) => a.model !== classification.selectedModel
          ),
          savingsPercent: 0,
          savingsUsd: 0,
          totalContextTokens: classification.totalContextTokens,
          source: options?.source ?? "mcp_execute",
          status: "failed",
          actualCostUsd: 0,
          routeCategory: classification.routeCategory,
          budgetAction: classification.budgetAction,
        });
      }
      throw err;
    }
  }

  override getAnalytics(recentLimit = 25): RoutingAnalyticsSummary {
    return this.store.getAnalytics(recentLimit);
  }

  clearHistory(): void {
    this.store.clearHistory();
  }
}
