import crypto from "node:crypto";
import {
  resolveModelIdentifier,
  resolveTierIdentifier,
} from "../catalog/models.js";
import { refineWithDecisionApi } from "../classifier/decision-api.js";
import { classifyPromptCore } from "../classifier/engine.js";
import { RouterStore } from "../storage/store.js";
import type {
  CircuitStoreData,
  ClassificationResult,
  OverrideRule,
  OverrideStoreData,
  PromptAnalysisInput,
  RouteExecutionResult,
  RouterPreferences,
  RoutingAnalyticsSummary,
  SimulatedErrorType,
  TelemetryEntry,
  ThinkingLevel,
} from "../types.js";
import { createInitialCircuitStore } from "./circuit-breaker.js";
import {
  createInteractionsExecutor,
  type ModelExecutorFn,
} from "./executor.js";
import { executeWithFallback } from "./fallback.js";
import {
  parseInlineDirectives,
  resolveEffectiveOverride,
} from "./overrides.js";
import {
  createDefaultPreferences,
  validateAndMergePreferences,
} from "./preferences.js";

export class GeminiRouter {
  readonly store: RouterStore;
  private readonly executor: ModelExecutorFn;

  constructor(options?: { dataDir?: string; executor?: ModelExecutorFn }) {
    this.store = new RouterStore(options?.dataDir);
    this.executor = options?.executor ?? createInteractionsExecutor();
  }

  getPreferences(): RouterPreferences {
    return this.store.getPreferences();
  }

  updatePreferences(
    patch: Parameters<typeof validateAndMergePreferences>[1]
  ): RouterPreferences {
    const current = this.store.getPreferences();
    const merged = validateAndMergePreferences(current, patch);
    return this.store.savePreferences(merged);
  }

  resetPreferences(preset: RouterPreferences["preset"] = "balanced"): RouterPreferences {
    return this.store.savePreferences(createDefaultPreferences(preset));
  }

  getOverrides(): OverrideStoreData {
    return this.store.getOverrides();
  }

  setOverride(options: {
    scope: "global" | "session";
    sessionId?: string;
    model?: string | null;
    tier?: string | null;
    thinkingLevel?: ThinkingLevel | null;
    reason?: string;
    clear?: boolean;
  }): { overrides: OverrideStoreData; substitutionNotice?: string } {
    const data = this.store.getOverrides();
    const sid = options.sessionId || "default";

    if (options.clear || (options.model === null && options.tier === null)) {
      if (options.scope === "global") {
        data.global = null;
      } else {
        delete data.sessions[sid];
      }
      return { overrides: this.store.saveOverrides(data) };
    }

    let substitutionNotice: string | undefined;
    const rule: OverrideRule = {
      updatedAt: new Date().toISOString(),
      reason: options.reason,
    };

    if (options.model) {
      const res = resolveModelIdentifier(options.model);
      if (!res.modelId) {
        throw new Error(`Unknown Gemini model identifier: "${options.model}"`);
      }
      rule.model = res.modelId;
      substitutionNotice = res.substitutionNotice;
    }

    if (options.tier) {
      const tier = resolveTierIdentifier(options.tier);
      if (!tier) {
        throw new Error(`Unknown routing tier: "${options.tier}"`);
      }
      rule.tier = tier;
    }

    if (options.thinkingLevel) {
      rule.thinkingLevel = options.thinkingLevel;
    }

    if (options.scope === "global") {
      data.global = rule;
    } else {
      data.sessions[sid] = rule;
    }

    return {
      overrides: this.store.saveOverrides(data),
      substitutionNotice,
    };
  }

  getCircuitStore(): CircuitStoreData {
    return this.store.getCircuitStore();
  }

  resetCircuits(): CircuitStoreData {
    return this.store.saveCircuitStore(createInitialCircuitStore());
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
    const overrideData = this.store.getOverrides();
    const inline = parseInlineDirectives(input.prompt);
    const resolvedOverride = resolveEffectiveOverride({
      inline,
      explicitOverride: input.explicitOverride,
      storeData: overrideData,
      sessionId: input.sessionId,
    });

    const localResult = classifyPromptCore({
      input,
      cleanedPrompt: inline.cleanedPrompt || input.prompt,
      prefs,
      resolvedOverride,
    });

    const finalResult = options?.skipHybridApi
      ? localResult
      : await refineWithDecisionApi(localResult, prefs);

    if (options?.recordTelemetry) {
      this.store.appendTelemetry({
        id: crypto.randomUUID(),
        timestamp: finalResult.timestamp,
        sessionId: input.sessionId,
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

    const { result, updatedCircuitStore } = await executeWithFallback({
      classification,
      prefs,
      circuitStore,
      executor: this.executor,
      systemInstruction: options?.systemInstruction,
      dryRun: options?.dryRun,
      simulateError: options?.simulateError,
      simulateFailModels: options?.simulateFailModels,
    });

    if (options?.persistCircuitState !== false && !options?.simulateError) {
      this.store.saveCircuitStore(updatedCircuitStore);
    } else if (options?.persistCircuitState === true) {
      this.store.saveCircuitStore(updatedCircuitStore);
    }

    this.store.appendTelemetry({
      id: crypto.randomUUID(),
      timestamp: classification.timestamp,
      sessionId: input.sessionId,
      promptPreview: classification.promptPreview,
      selectedModel: classification.selectedModel,
      executedModel: result.executedModel,
      tier: classification.tier,
      thinkingLevel: classification.thinkingLevel,
      weightedScore: classification.weightedScore,
      dimensions: classification.dimensions,
      overrideApplied: classification.overrideApplied,
      overrideSource: classification.overrideSource,
      fallbackTriggered: result.fallbackTriggered,
      savingsPercent: classification.costEstimate.savingsPercent,
      savingsUsd: classification.costEstimate.savingsUsd,
      totalContextTokens: classification.totalContextTokens,
      source: options?.source ?? "mcp_execute",
    });

    return result;
  }

  getAnalytics(recentLimit = 25): RoutingAnalyticsSummary {
    return this.store.getAnalytics(recentLimit);
  }

  clearHistory(): void {
    this.store.clearHistory();
  }
}
