import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  MODEL_CATALOG,
  resolveModelIdentifier,
  resolveTierIdentifier,
} from "../catalog/models.js";
import type {
  DimensionBreakdown,
  GeminiModelId,
  RouteCategory,
  RouterPreferences,
  RoutingTier,
  ThinkingLevel,
} from "../types.js";
import { log } from "../utils/logger.js";
import { rejectUnexpandedEnvPath } from "../utils/security.js";

export interface RuleMatchResult {
  model?: GeminiModelId;
  tier?: RoutingTier;
  thinkingLevel?: ThinkingLevel;
  ruleId: string;
  reason: string;
}

const VALID_THINKING: ReadonlySet<ThinkingLevel> = new Set<ThinkingLevel>([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const NESTED_QUANTIFIER_REGEX =
  /(\([^)]*(?:[+*]|\{\d+,?\d*\})[^)]*\))(?:[+*]|\{\d+,?\d*\})/;

function isSafePattern(pattern: string): boolean {
  if (!pattern || pattern.length > 200) return false;
  if (NESTED_QUANTIFIER_REGEX.test(pattern)) return false;
  return true;
}

/**
 * Evaluates user-defined declarative rules (sorted descending by priority)
 * and falls back to categoryRoutes (honoring longContextThreshold).
 */
export function evaluateDeclarativeRules(options: {
  prompt: string;
  cleanedPrompt: string;
  routeCategory: RouteCategory;
  totalContextTokens: number;
  wordCount: number;
  prefs: RouterPreferences;
}): RuleMatchResult | null {
  const {
    prompt,
    cleanedPrompt,
    routeCategory,
    totalContextTokens,
    wordCount,
    prefs,
  } = options;

  const targetText = (cleanedPrompt || prompt).slice(0, 32_000);

  if (Array.isArray(prefs.rules) && prefs.rules.length > 0) {
    const sortedRules = [...prefs.rules]
      .filter((r) => r && r.enabled)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    for (const rule of sortedRules) {
      const m = rule.match ?? {};
      if (m.category && m.category !== routeCategory) continue;
      if (m.minContextTokens !== undefined && totalContextTokens < m.minContextTokens) {
        continue;
      }
      if (m.maxContextTokens !== undefined && totalContextTokens > m.maxContextTokens) {
        continue;
      }
      if (m.minWords !== undefined && wordCount < m.minWords) continue;
      if (m.maxWords !== undefined && wordCount > m.maxWords) continue;

      if (m.pattern) {
        if (!isSafePattern(m.pattern)) {
          log("warn", "declarative_rule_unsafe_pattern", {
            ruleId: rule.id,
            patternLength: m.pattern.length,
          });
          continue;
        }
        try {
          const regex = new RegExp(m.pattern, "i");
          if (!regex.test(targetText)) continue;
        } catch (err) {
          log("warn", "declarative_rule_invalid_regex", {
            ruleId: rule.id,
            error: err,
          });
          continue;
        }
      }

      const resolvedModel = rule.action.model
        ? resolveModelIdentifier(rule.action.model).modelId
        : undefined;
      const resolvedTier = rule.action.tier
        ? resolveTierIdentifier(rule.action.tier)
        : undefined;
      const thinkingLevel =
        rule.action.thinkingLevel && VALID_THINKING.has(rule.action.thinkingLevel)
          ? rule.action.thinkingLevel
          : undefined;

      if (!resolvedModel && !resolvedTier) continue;

      return {
        model: resolvedModel,
        tier: resolvedTier,
        thinkingLevel,
        ruleId: rule.id,
        reason: rule.reason || `Matched declarative rule "${rule.name}"`,
      };
    }
  }

  const longCtxThreshold = prefs.longContextThreshold ?? 60_000;
  const effectiveCategory: RouteCategory =
    totalContextTokens >= longCtxThreshold ? "longContext" : routeCategory;

  const categoryModel = prefs.categoryRoutes?.[effectiveCategory];
  if (categoryModel && Object.prototype.hasOwnProperty.call(MODEL_CATALOG, categoryModel)) {
    return {
      model: categoryModel,
      ruleId: `category:${effectiveCategory}`,
      reason: `Category route "${effectiveCategory}" mapped to ${categoryModel}`,
    };
  }

  return null;
}

export interface CustomRouterContext {
  prompt: string;
  cleanedPrompt: string;
  routeCategory: RouteCategory;
  totalContextTokens: number;
  wordCount: number;
  dimensions?: DimensionBreakdown;
  prefs: RouterPreferences;
}

/**
 * Dynamically executes an optional user-configured JavaScript router hook
 * with a strict timeout, returning validated routing instructions or null.
 */
export async function evaluateCustomRouterHook(options: {
  customRouterPath?: string;
  context: CustomRouterContext;
  timeoutMs?: number;
}): Promise<RuleMatchResult | null> {
  const { customRouterPath, context, timeoutMs = 500 } = options;
  const safePath = rejectUnexpandedEnvPath(customRouterPath);
  if (!safePath) {
    return null;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const resolvedPath = path.resolve(safePath);
    const moduleUrl = pathToFileURL(resolvedPath).href;
    const imported = (await import(moduleUrl)) as {
      default?: unknown;
      route?: unknown;
    };
    const hookFn =
      typeof imported.default === "function"
        ? (imported.default as (ctx: CustomRouterContext) => unknown)
        : typeof imported.route === "function"
          ? (imported.route as (ctx: CustomRouterContext) => unknown)
          : null;

    if (!hookFn) {
      log("warn", "custom_router_hook_missing_export", { path: safePath });
      return null;
    }

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Custom router hook timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const rawResult = await Promise.race([
      Promise.resolve(hookFn(context)),
      timeoutPromise,
    ]);

    if (!rawResult || typeof rawResult !== "object" || Array.isArray(rawResult)) {
      return null;
    }

    const candidate = rawResult as {
      model?: unknown;
      tier?: unknown;
      thinkingLevel?: unknown;
      reason?: unknown;
    };

    const resolvedModel =
      typeof candidate.model === "string"
        ? resolveModelIdentifier(candidate.model).modelId
        : undefined;
    const resolvedTier =
      typeof candidate.tier === "string"
        ? resolveTierIdentifier(candidate.tier)
        : undefined;
    const thinkingLevel =
      typeof candidate.thinkingLevel === "string" &&
      VALID_THINKING.has(candidate.thinkingLevel as ThinkingLevel)
        ? (candidate.thinkingLevel as ThinkingLevel)
        : undefined;

    if (!resolvedModel && !resolvedTier) {
      return null;
    }

    return {
      model: resolvedModel,
      tier: resolvedTier,
      thinkingLevel,
      ruleId: "custom-hook",
      reason:
        typeof candidate.reason === "string" && candidate.reason.trim()
          ? candidate.reason.trim()
          : `Custom router hook (${path.basename(resolvedPath)})`,
    };
  } catch (err) {
    log("warn", "custom_router_hook_error", { path: safePath, error: err });
    return null;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
