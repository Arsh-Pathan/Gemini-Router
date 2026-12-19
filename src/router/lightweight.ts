import crypto from "node:crypto";
import {
  getCatalogForSource,
  resolveModelIdentifier,
  resolveTierIdentifier,
} from "../catalog/models.js";
import { classifyPromptCore, RouterPolicyError } from "../classifier/engine.js";
import { extractSignals } from "../classifier/signals.js";
import { estimateContextTokens } from "../classifier/tokenizer.js";
import { RouterStore } from "../storage/store.js";
import type {
  BudgetConfig,
  BudgetLedger,
  ClassificationResult,
  DeclarativeRule,
  LiveUsageSnapshot,
  ModelCacheSnapshot,
  ModelSpec,
  OverrideRule,
  OverrideStoreData,
  PromptAnalysisInput,
  RouterPreferences,
  RoutingAnalyticsSummary,
  TelemetryEntry,
  ThinkingLevel,
} from "../types.js";
import { log } from "../utils/logger.js";
import { sanitizeSessionId } from "../utils/security.js";
import { evaluateBudget, RouterBudgetExceededError } from "./budget.js";
import { nextSessionMomentum } from "./hysteresis.js";
import {
  parseInlineDirectives,
  resolveEffectiveOverride,
} from "./overrides.js";
import {
  createDefaultPreferences,
  validateAndMergePreferences,
} from "./preferences.js";
import {
  evaluateCustomRouterHook,
  evaluateDeclarativeRules,
  type RuleMatchResult,
} from "./rules.js";

/**
 * Lightweight Gemini Router used by fast-path entrypoints (such as the PreInvocation hook)
 * without pulling `@google/genai` or execution machinery into the bundle.
 */
export class LightweightGeminiRouter {
  readonly store: RouterStore;

  constructor(options?: { dataDir?: string }) {
    this.store = new RouterStore(options?.dataDir);
  }

  getPreferences(): RouterPreferences {
    return this.store.getPreferences();
  }

  getActiveCatalog(prefs = this.store.getPreferences()): Record<string, ModelSpec> {
    const cache = this.store.getModelCache();
    return getCatalogForSource(prefs.catalogSource ?? "antigravity", cache?.models);
  }

  getModelCache(): ModelCacheSnapshot | null {
    return this.store.getModelCache();
  }

  getUsageSnapshot(): LiveUsageSnapshot | null {
    return this.store.getUsageSnapshot();
  }

  updatePreferences(
    patch: Parameters<typeof validateAndMergePreferences>[1]
  ): RouterPreferences {
    return this.store.updatePreferencesAtomic((current) =>
      validateAndMergePreferences(current, patch)
    );
  }

  resetPreferences(
    preset: RouterPreferences["preset"] = "balanced"
  ): RouterPreferences {
    const current = this.store.getPreferences();
    return this.store.savePreferences(
      createDefaultPreferences(preset, current.catalogSource ?? "antigravity")
    );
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
    expiresAt?: string;
    clear?: boolean;
  }): { overrides: OverrideStoreData; substitutionNotice?: string } {
    const rawSid = options.sessionId?.trim();
    const sid = rawSid ? sanitizeSessionId(rawSid) : "default";
    if (options.scope === "session" && !sid) {
      throw new RouterPolicyError(
        "INVALID_SESSION_ID",
        `Invalid session identifier "${options.sessionId}".`
      );
    }

    if (options.clear || (options.model === null && options.tier === null)) {
      const updated = this.store.updateOverridesAtomic((data) => {
        if (options.scope === "global") {
          return { ...data, global: null };
        }
        const nextSessions = { ...data.sessions };
        if (sid) {
          delete nextSessions[sid];
        }
        return { ...data, sessions: nextSessions };
      });
      return { overrides: updated };
    }

    const activeCatalog = this.getActiveCatalog();
    let substitutionNotice: string | undefined;
    const rule: OverrideRule = {
      updatedAt: new Date().toISOString(),
      reason: options.reason,
      expiresAt: options.expiresAt,
    };

    if (options.model) {
      const res = resolveModelIdentifier(options.model, activeCatalog);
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

    const updated = this.store.updateOverridesAtomic((data) => {
      if (options.scope === "global") {
        return { ...data, global: rule };
      }
      return {
        ...data,
        sessions: {
          ...data.sessions,
          [sid!]: rule,
        },
      };
    });

    return {
      overrides: updated,
      substitutionNotice,
    };
  }

  getBudgetStatus(now: Date = new Date()): {
    config: BudgetConfig | undefined;
    ledger: BudgetLedger;
    evaluation: ReturnType<typeof evaluateBudget>;
  } {
    const prefs = this.store.getPreferences();
    const ledger = this.store.getBudgetLedger(now);
    const evaluation = evaluateBudget(prefs.budget, ledger, 0, now);
    return { config: prefs.budget, ledger, evaluation };
  }

  getRules(): DeclarativeRule[] {
    return this.store.getPreferences().rules ?? [];
  }

  async classifyLocal(
    input: PromptAnalysisInput,
    options?: {
      recordTelemetry?: boolean;
      source?: TelemetryEntry["source"];
      catalogOverride?: Record<string, ModelSpec>;
      ignoreQuota?: boolean;
    }
  ): Promise<ClassificationResult> {
    const prefs = this.store.getPreferences();
    const activeCatalog = options?.catalogOverride ?? this.getActiveCatalog(prefs);
    const usageSnapshot = options?.ignoreQuota ? null : this.getUsageSnapshot();
    const overrideData = this.store.getOverrides();
    const inline = parseInlineDirectives(input.prompt, activeCatalog);
    const sanitizedSid = sanitizeSessionId(input.sessionId);

    const resolvedOverride = resolveEffectiveOverride({
      inline,
      explicitOverride: input.explicitOverride,
      storeData: overrideData,
      sessionId: sanitizedSid,
      catalog: activeCatalog,
    });

    const cleanedPrompt = inline.cleanedPrompt || input.prompt;
    const hasManualOverride = resolvedOverride.source !== "auto";

    const ledger = this.store.getBudgetLedger();
    const budgetEval = evaluateBudget(prefs.budget, ledger, 0);
    if (budgetEval.action === "blocked" && !hasManualOverride) {
      throw new RouterBudgetExceededError(
        budgetEval.reason ?? "Budget hard limit reached.",
        {
          dailyUtilization: budgetEval.dailyUtilization,
          monthlyUtilization: budgetEval.monthlyUtilization,
        }
      );
    }

    let ruleMatch: RuleMatchResult | null = null;
    if (!hasManualOverride) {
      const tokens = estimateContextTokens({
        prompt: cleanedPrompt,
        contextTokens: input.contextTokens,
        transcriptBytes: input.transcriptBytes,
        transcriptContextTokens: input.transcriptContextTokens,
        attachedFiles: input.attachedFiles,
      });
      const signals = extractSignals(
        cleanedPrompt,
        tokens.totalContextTokens,
        input.attachedFiles ?? 0,
        prefs.longContextThreshold,
        {
          transcriptOnlyContext: tokens.isTranscriptOnlyContext,
          recentContextText: input.recentContextText,
        }
      );

      if (prefs.customRouterPath) {
        ruleMatch = await evaluateCustomRouterHook({
          customRouterPath: prefs.customRouterPath,
          context: {
            prompt: input.prompt,
            cleanedPrompt,
            routeCategory: signals.routeCategory,
            totalContextTokens: tokens.totalContextTokens,
            wordCount: signals.wordCount,
            dimensions: signals.dimensions,
            prefs: structuredClone(prefs),
          },
        });
      }

      if (!ruleMatch) {
        ruleMatch = evaluateDeclarativeRules({
          prompt: input.prompt,
          cleanedPrompt,
          routeCategory: signals.routeCategory,
          totalContextTokens: tokens.totalContextTokens,
          wordCount: signals.wordCount,
          prefs,
        });
      }
    }

    const sessionMomentum = sanitizedSid
      ? this.store.getSessionMomentum(sanitizedSid)
      : null;

    const result = classifyPromptCore({
      input,
      cleanedPrompt,
      prefs,
      resolvedOverride,
      ruleMatch,
      sessionMomentum,
      budgetAction: hasManualOverride ? "none" : budgetEval.action,
      catalog: activeCatalog,
      usageSnapshot,
    });

    if (sanitizedSid && (prefs.hysteresis?.enabled ?? true)) {
      try {
        const nextMomentum = nextSessionMomentum({
          previous: sessionMomentum,
          finalTier: result.tier,
          finalModel: result.selectedModel,
          weightedScore: result.weightedScore,
          stickyTurns: prefs.hysteresis?.stickyTurns ?? 2,
          overrideApplied: result.overrideApplied,
        });
        this.store.saveSessionMomentum(sanitizedSid, nextMomentum);
      } catch (err) {
        log("warn", "session_momentum_save_failed", { error: err });
      }
    }

    if (options?.recordTelemetry) {
      this.store.appendTelemetry({
        id: crypto.randomUUID(),
        timestamp: result.timestamp,
        sessionId: sanitizedSid,
        promptPreview: result.promptPreview,
        selectedModel: result.selectedModel,
        executedModel: result.selectedModel,
        tier: result.tier,
        thinkingLevel: result.thinkingLevel,
        weightedScore: result.weightedScore,
        dimensions: result.dimensions,
        overrideApplied: result.overrideApplied,
        overrideSource: result.overrideSource,
        fallbackTriggered: false,
        savingsPercent: result.costEstimate.savingsPercent,
        savingsUsd: result.costEstimate.savingsUsd,
        totalContextTokens: result.totalContextTokens,
        source: options.source ?? "hook",
        status: "success",
        routeCategory: result.routeCategory,
        budgetAction: result.budgetAction,
      });
    }

    return result;
  }

  getAnalytics(recentLimit = 25): RoutingAnalyticsSummary {
    const activeIds = Object.keys(this.getActiveCatalog());
    return this.store.getAnalytics(recentLimit, activeIds);
  }
}
