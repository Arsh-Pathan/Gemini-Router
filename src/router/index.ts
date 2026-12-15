import crypto from "node:crypto";
import {
  DEFAULT_MODEL_CACHE_TTL_MS,
  DEFAULT_USAGE_CACHE_TTL_MS,
  isCacheStale,
  syncLiveModels,
  syncLiveUsage,
  type ExecFileFn,
} from "../catalog/sync.js";
import { refineWithDecisionApi } from "../classifier/decision-api.js";
import { computeModelCost } from "../classifier/engine.js";
import type {
  BudgetConfig,
  BudgetLedger,
  CatalogSource,
  CircuitStoreData,
  ClassificationResult,
  DeclarativeRule,
  LiveUsageSnapshot,
  ModelCacheSnapshot,
  ModelSpec,
  OverrideStoreData,
  PluginUpdateStatus,
  PromptAnalysisInput,
  RouteExecutionResult,
  RouterPreferences,
  RoutingAnalyticsSummary,
  SimulatedErrorType,
  TelemetryEntry,
} from "../types.js";
import { log } from "../utils/logger.js";
import { sanitizeSessionId } from "../utils/security.js";
import {
  DEFAULT_UPDATE_CHECK_TTL_MS,
  applyPluginUpdate,
  checkForPluginUpdate,
} from "../utils/updater.js";
import { DEFAULT_BUDGET_CONFIG, evaluateBudget } from "./budget.js";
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

function isAutoSyncDisabledEnv(): boolean {
  return (
    process.env.VITEST === "true" ||
    Boolean(process.env.VITEST) ||
    process.env.NODE_ENV === "test" ||
    process.env.GEMINI_ROUTER_DISABLE_AUTO_SYNC === "1"
  );
}

export class GeminiRouter extends LightweightGeminiRouter {
  private readonly executor: ModelExecutorFn;
  private inflightSync: Promise<{
    modelCache: ModelCacheSnapshot | null;
    usageSnapshot: LiveUsageSnapshot | null;
  }> | null = null;
  private inflightUpdateCheck: Promise<PluginUpdateStatus> | null = null;

  constructor(options?: { dataDir?: string; executor?: ModelExecutorFn }) {
    super(options);
    this.executor = options?.executor ?? createInteractionsExecutor();
  }

  override updatePreferences(
    patch: Parameters<typeof validateAndMergePreferences>[1]
  ): RouterPreferences {
    return this.store.updatePreferencesAtomic((current) => {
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
      return validateAndMergePreferences(current, patch);
    });
  }

  override getOverrides(): OverrideStoreData {
    return this.store.getOverrides();
  }

  getCircuitStore(): CircuitStoreData {
    const activeIds = Object.keys(this.getActiveCatalog());
    return this.store.getCircuitStore(activeIds);
  }

  getEffectiveCircuitStore(now: Date = new Date()): CircuitStoreData {
    const activeIds = Object.keys(this.getActiveCatalog());
    return projectEffectiveCircuitStore(
      this.store.getCircuitStore(activeIds),
      now,
      activeIds
    );
  }

  resetCircuits(): CircuitStoreData {
    const activeIds = Object.keys(this.getActiveCatalog());
    return this.store.saveCircuitStore(createInitialCircuitStore(activeIds));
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

  async syncModelsAndQuota(options?: {
    force?: boolean;
    sourceOverride?: CatalogSource;
    execFileFn?: ExecFileFn;
    fetchFn?: typeof fetch;
  }): Promise<{
    modelCache: ModelCacheSnapshot | null;
    usageSnapshot: LiveUsageSnapshot | null;
    modelsSynced: boolean;
    usageSynced: boolean;
  }> {
    const prefs = this.store.getPreferences();
    const source = options?.sourceOverride ?? prefs.catalogSource ?? "antigravity";

    const existingModels = this.store.getModelCache();
    const existingUsage = this.store.getUsageSnapshot();
    const needModelSync =
      options?.force ||
      !existingModels ||
      existingModels.source !== source ||
      isCacheStale(existingModels.fetchedAt, DEFAULT_MODEL_CACHE_TTL_MS);
    const needUsageSync =
      options?.force ||
      !existingUsage ||
      isCacheStale(existingUsage.fetchedAt, DEFAULT_USAGE_CACHE_TTL_MS);

    if (!needModelSync && !needUsageSync) {
      return {
        modelCache: existingModels,
        usageSnapshot: existingUsage,
        modelsSynced: false,
        usageSynced: false,
      };
    }

    if (this.inflightSync && !options?.force) {
      const joined = await this.inflightSync;
      return {
        modelCache: joined.modelCache,
        usageSnapshot: joined.usageSnapshot,
        modelsSynced: Boolean(joined.modelCache),
        usageSynced: Boolean(joined.usageSnapshot),
      };
    }

    const work = (async () => {
      const [freshModels, freshUsage] = await Promise.all([
        needModelSync
          ? syncLiveModels({
              source,
              execFileFn: options?.execFileFn,
              fetchFn: options?.fetchFn,
            })
          : Promise.resolve(null),
        needUsageSync
          ? syncLiveUsage({ execFileFn: options?.execFileFn })
          : Promise.resolve(null),
      ]);

      const modelCache = freshModels
        ? this.store.saveModelCache(freshModels)
        : existingModels;
      const usageSnapshot = freshUsage
        ? this.store.saveUsageSnapshot(freshUsage)
        : existingUsage;

      return {
        modelCache,
        usageSnapshot,
        modelsSynced: Boolean(freshModels),
        usageSynced: Boolean(freshUsage),
      };
    })();

    this.inflightSync = work.then((r) => ({
      modelCache: r.modelCache,
      usageSnapshot: r.usageSnapshot,
    }));

    try {
      return await work;
    } finally {
      this.inflightSync = null;
    }
  }

  getCachedUpdateStatus(): PluginUpdateStatus | null {
    return this.store.getUpdateStatus();
  }

  async checkForUpdates(options?: {
    force?: boolean;
    fetchFn?: typeof fetch;
    currentVersion?: string;
  }): Promise<PluginUpdateStatus> {
    const existing = this.store.getUpdateStatus();
    if (
      !options?.force &&
      existing &&
      !isCacheStale(existing.checkedAt, DEFAULT_UPDATE_CHECK_TTL_MS)
    ) {
      return existing;
    }

    if (this.inflightUpdateCheck && !options?.force) {
      return this.inflightUpdateCheck;
    }

    const promise = (async () => {
      const status = await checkForPluginUpdate({
        currentVersion: options?.currentVersion ?? "2.2.0",
        fetchFn: options?.fetchFn,
      });
      return this.store.saveUpdateStatus(status);
    })();

    this.inflightUpdateCheck = promise;
    try {
      return await promise;
    } finally {
      this.inflightUpdateCheck = null;
    }
  }

  async applyUpdate(options?: { execFileFn?: ExecFileFn }) {
    return applyPluginUpdate({ execFileFn: options?.execFileFn });
  }

  /**
   * Triggers non-blocking background sync of models, quota, and update status
   * when local caches are stale. Never runs in unit-test environments.
   */
  triggerBackgroundSyncIfStale(): void {
    if (isAutoSyncDisabledEnv()) return;
    const prefs = this.store.getPreferences();

    if (prefs.autoSyncModels !== false) {
      void this.syncModelsAndQuota({ force: false }).catch((err) => {
        log("debug", "background_model_sync_failed", { error: err });
      });
    }

    if (prefs.autoCheckUpdates !== false) {
      void this.checkForUpdates({ force: false }).catch((err) => {
        log("debug", "background_update_check_failed", { error: err });
      });
    }
  }

  async classify(
    input: PromptAnalysisInput,
    options?: {
      recordTelemetry?: boolean;
      source?: TelemetryEntry["source"];
      skipHybridApi?: boolean;
      catalogOverride?: Record<string, ModelSpec>;
      ignoreQuota?: boolean;
    }
  ): Promise<ClassificationResult> {
    const prefs = this.store.getPreferences();
    const activeCatalog = options?.catalogOverride ?? this.getActiveCatalog(prefs);
    const usageSnapshot = options?.ignoreQuota ? null : this.getUsageSnapshot();

    const localResult = await this.classifyLocal(input, {
      recordTelemetry: false,
      catalogOverride: activeCatalog,
      ignoreQuota: options?.ignoreQuota,
    });

    const finalResult = options?.skipHybridApi
      ? localResult
      : await refineWithDecisionApi(
          localResult,
          prefs,
          undefined,
          activeCatalog,
          usageSnapshot
        );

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
    const activeCatalog = this.getActiveCatalog(prefs);
    const classification = await this.classify(input, {
      recordTelemetry: false,
      catalogOverride: activeCatalog,
    });
    const circuitStore = this.getCircuitStore();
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
            const rec = updatedCircuitStore[m];
            if (rec) merged[m] = rec;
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
        outputTok,
        activeCatalog
      );
      const baselineCostUsd = computeModelCost(
        "gemini-4-carbon",
        inputTok,
        outputTok,
        activeCatalog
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
              const rec = err.updatedCircuitStore[m];
              if (rec) merged[m] = rec;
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
    return super.getAnalytics(recentLimit);
  }

  clearHistory(): void {
    this.store.clearHistory();
  }
}
