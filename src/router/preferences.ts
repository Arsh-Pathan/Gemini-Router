import { z } from "zod";
import {
  ALL_MODEL_IDS,
  ANTIGRAVITY_BUILTIN_MODELS,
  MODEL_CATALOG,
  buildDefaultFallbackChainsForCatalog,
  getCatalogForSource,
  getDefaultFallbackChains,
  resolveModelIdentifier,
} from "../catalog/models.js";
import type {
  BudgetConfig,
  CatalogSource,
  DeclarativeRule,
  DimensionWeights,
  GeminiModelId,
  HysteresisConfig,
  RouteCategory,
  RouterPreferences,
  RoutingPreset,
  TierThresholds,
} from "../types.js";
import { isSafeKey, rejectUnexpandedEnvPath } from "../utils/security.js";
import { DEFAULT_BUDGET_CONFIG } from "./budget.js";
import { DEFAULT_HYSTERESIS_CONFIG } from "./hysteresis.js";

const DEPRECATED_PREFIX_REGEX = /^gemini-(1\.0|1\.5|2\.0|2\.5)-/i;

const ModelIdSchema = z
  .string()
  .min(2)
  .max(80)
  .regex(/^[a-zA-Z0-9._-]+$/)
  .refine(
    (v) => isSafeKey(v) && !DEPRECATED_PREFIX_REGEX.test(v),
    "Invalid or deprecated model identifier"
  );

const CatalogSourceSchema = z.enum(["antigravity", "gemini-api", "all"]);

const TierSchema = z.enum(["lite", "balanced", "frontier", "deep"]);
const ThinkingLevelSchema = z.enum(["minimal", "low", "medium", "high", "xhigh"]);
const RouteCategorySchema = z.enum([
  "default",
  "background",
  "think",
  "longContext",
  "webSearch",
  "code",
]);

export function isSafeCustomRouterPath(rawPath: string): boolean {
  if (typeof rawPath !== "string") return false;
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  if (trimmed.includes("\0")) return false;
  if (!rejectUnexpandedEnvPath(trimmed)) return false;
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) return false;
  // Reject URI schemes (http:, file:, data:, etc.) while allowing Windows drive prefixes (C:\ or C:/)
  if (
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) &&
    !/^[a-zA-Z]:[\\/]/.test(trimmed)
  ) {
    return false;
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.includes("..")) return false;
  if (!/\.(mjs|cjs|js)$/i.test(trimmed)) return false;
  return true;
}

function resolveModelList(rawList: string[]): GeminiModelId[] {
  const out: GeminiModelId[] = [];
  const seen = new Set<GeminiModelId>();
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().toLowerCase();
    if (!trimmed || !isSafeKey(trimmed)) continue;
    const resolved =
      resolveModelIdentifier(trimmed, MODEL_CATALOG).modelId ??
      (/^(?:gemini|claude|gemma|orchestrator)-[a-z0-9._-]+$/i.test(trimmed) &&
      !DEPRECATED_PREFIX_REGEX.test(trimmed)
        ? trimmed
        : undefined);
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

const ResolvedModelArraySchema = z
  .array(z.string())
  .transform((arr) => resolveModelList(arr));

const NESTED_QUANTIFIER_REGEX =
  /(\([^)]*(?:[+*]|\{\d+,?\d*\})[^)]*\))(?:[+*]|\{\d+,?\d*\})/;
const BadgeStyleSchema = z.enum(["card", "compact"]);

const SafeRegexPatternSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((pat) => {
    if (NESTED_QUANTIFIER_REGEX.test(pat)) {
      return false;
    }
    try {
      new RegExp(pat);
      return true;
    } catch {
      return false;
    }
  }, "Invalid or unsafe regex pattern");

export const DeclarativeRuleSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(160),
  enabled: z.boolean(),
  priority: z.number().int().min(-1000).max(1000),
  match: z.object({
    pattern: SafeRegexPatternSchema.optional(),
    category: RouteCategorySchema.optional(),
    minContextTokens: z.number().int().min(0).max(10_000_000).optional(),
    maxContextTokens: z.number().int().min(0).max(10_000_000).optional(),
    minWords: z.number().int().min(0).max(1_000_000).optional(),
    maxWords: z.number().int().min(0).max(1_000_000).optional(),
  }),
  action: z.object({
    model: ModelIdSchema.optional(),
    tier: TierSchema.optional(),
    thinkingLevel: ThinkingLevelSchema.optional(),
  }),
  reason: z.string().max(300).optional(),
});

export const HysteresisConfigSchema = z.object({
  enabled: z.boolean(),
  scoreMargin: z.number().min(0).max(50),
  stickyTurns: z.number().int().min(0).max(20),
  shortFollowUpMaxWords: z.number().int().min(1).max(200),
  sessionTtlMs: z.number().int().min(1_000).max(86_400_000),
});

export const BudgetConfigSchema = z.object({
  enabled: z.boolean(),
  dailyLimitUsd: z.number().positive().max(100_000),
  monthlyLimitUsd: z.number().positive().max(1_000_000),
  softLimitRatio: z.number().min(0.1).max(1),
  hardAction: z.enum(["downgrade", "block"]),
});

const CategoryRoutesSchema = z.object({
  default: ModelIdSchema.optional(),
  background: ModelIdSchema.optional(),
  think: ModelIdSchema.optional(),
  longContext: ModelIdSchema.optional(),
  webSearch: ModelIdSchema.optional(),
  code: ModelIdSchema.optional(),
});

const CustomRouterPathSchema = z
  .string()
  .max(512)
  .refine(isSafeCustomRouterPath, "Unsafe customRouterPath");

export const PreferencesSchema = z.object({
  schemaVersion: z.number().int().min(1).max(10).default(2),
  preset: z.enum([
    "balanced",
    "cost-saver",
    "quality-first",
    "speed-first",
    "custom",
  ]),
  weights: z.object({
    complexity: z.number().min(0).max(1),
    reasoning: z.number().min(0).max(1),
    coding: z.number().min(0).max(1),
    context: z.number().min(0).max(1),
  }),
  thresholds: z.object({
    balanced: z.number().min(5).max(90),
    frontier: z.number().min(10).max(95),
    deep: z.number().min(15).max(100),
  }),
  freeTierOnly: z.boolean(),
  allowedModels: ResolvedModelArraySchema,
  blockedModels: ResolvedModelArraySchema,
  allowFallbackOnOverride: z.boolean(),
  hookAutoInject: z.boolean(),
  showRoutingBadge: z.boolean(),
  badgeStyle: BadgeStyleSchema.default("card"),
  classifierMode: z.enum(["local", "hybrid"]),
  fallback: z.object({
    enabled: z.boolean(),
    maxRetriesPerModel: z.number().int().min(0).max(5),
    baseDelayMs: z.number().int().min(10).max(10000),
    circuitFailureThreshold: z.number().int().min(1).max(20),
    circuitCooldownMs: z.number().int().min(1000).max(600000),
    chains: z.record(ModelIdSchema, ResolvedModelArraySchema),
  }),
  hysteresis: HysteresisConfigSchema.optional(),
  rules: z.array(DeclarativeRuleSchema).max(100).optional(),
  categoryRoutes: CategoryRoutesSchema.optional(),
  longContextThreshold: z.number().int().min(1_000).max(1_048_576).default(60_000),
  customRouterPath: CustomRouterPathSchema.optional(),
  budget: BudgetConfigSchema.optional(),
  redactPromptPreviews: z.boolean().default(true),
  catalogSource: CatalogSourceSchema.default("antigravity"),
  autoSyncModels: z.boolean().default(true),
  quotaAwareRouting: z.boolean().default(true),
  lowQuotaThresholdPercent: z.number().min(0).max(100).default(15),
  autoCheckUpdates: z.boolean().default(true),
});

export const AppPreferencesPatchSchema = z
  .object({
    schemaVersion: z.number().int().min(1).max(10).optional(),
    resetToPreset: z.boolean().optional(),
    preset: z
      .enum(["balanced", "cost-saver", "quality-first", "speed-first", "custom"])
      .optional(),
    weights: z
      .object({
        complexity: z.number().min(0).max(1).optional(),
        reasoning: z.number().min(0).max(1).optional(),
        coding: z.number().min(0).max(1).optional(),
        context: z.number().min(0).max(1).optional(),
      })
      .strict()
      .optional(),
    thresholds: z
      .object({
        balanced: z.number().min(5).max(90).optional(),
        frontier: z.number().min(10).max(95).optional(),
        deep: z.number().min(15).max(100).optional(),
      })
      .strict()
      .optional(),
    freeTierOnly: z.boolean().optional(),
    allowedModels: z.array(z.string()).optional(),
    blockedModels: z.array(z.string()).optional(),
    allowFallbackOnOverride: z.boolean().optional(),
    hookAutoInject: z.boolean().optional(),
    showRoutingBadge: z.boolean().optional(),
    badgeStyle: BadgeStyleSchema.optional(),
    classifierMode: z.enum(["local", "hybrid"]).optional(),
    fallback: z
      .object({
        enabled: z.boolean().optional(),
        maxRetriesPerModel: z.number().int().min(0).max(5).optional(),
        baseDelayMs: z.number().int().min(10).max(10000).optional(),
        circuitFailureThreshold: z.number().int().min(1).max(20).optional(),
        circuitCooldownMs: z.number().int().min(1000).max(600000).optional(),
        chains: z.record(ModelIdSchema, z.array(z.string())).optional(),
      })
      .strict()
      .optional(),
    hysteresis: HysteresisConfigSchema.partial().optional(),
    rules: z.array(DeclarativeRuleSchema).max(100).optional(),
    categoryRoutes: CategoryRoutesSchema.optional(),
    longContextThreshold: z.number().int().min(1_000).max(1_048_576).optional(),
    customRouterPath: CustomRouterPathSchema.nullable().optional(),
    budget: BudgetConfigSchema.partial().optional(),
    redactPromptPreviews: z.boolean().optional(),
    catalogSource: CatalogSourceSchema.optional(),
    autoSyncModels: z.boolean().optional(),
    quotaAwareRouting: z.boolean().optional(),
    lowQuotaThresholdPercent: z.number().min(0).max(100).optional(),
    autoCheckUpdates: z.boolean().optional(),
  })
  .strict();

export interface PresetConfig {
  weights: DimensionWeights;
  thresholds: TierThresholds;
  freeTierOnly: boolean;
}

export const PRESET_DEFINITIONS: Record<
  Exclude<RoutingPreset, "custom">,
  PresetConfig
> = {
  balanced: {
    weights: { complexity: 0.25, reasoning: 0.35, coding: 0.25, context: 0.15 },
    thresholds: { balanced: 24, frontier: 52, deep: 76 },
    freeTierOnly: false,
  },
  "cost-saver": {
    weights: { complexity: 0.2, reasoning: 0.4, coding: 0.25, context: 0.15 },
    thresholds: { balanced: 38, frontier: 68, deep: 88 },
    freeTierOnly: false,
  },
  "quality-first": {
    weights: { complexity: 0.25, reasoning: 0.35, coding: 0.25, context: 0.15 },
    thresholds: { balanced: 15, frontier: 38, deep: 62 },
    freeTierOnly: false,
  },
  "speed-first": {
    weights: { complexity: 0.2, reasoning: 0.35, coding: 0.3, context: 0.15 },
    thresholds: { balanced: 42, frontier: 72, deep: 90 },
    freeTierOnly: false,
  },
};

export const PRESET_CONFIGS = PRESET_DEFINITIONS;
export { DEFAULT_HYSTERESIS_CONFIG };

export function createDefaultPreferences(
  preset: RoutingPreset = "balanced",
  catalogSource: CatalogSource = "antigravity"
): RouterPreferences {
  const base =
    preset === "custom"
      ? PRESET_DEFINITIONS.balanced
      : PRESET_DEFINITIONS[preset];

  return {
    schemaVersion: 2,
    preset,
    weights: { ...base.weights },
    thresholds: { ...base.thresholds },
    freeTierOnly: base.freeTierOnly,
    allowedModels: [],
    blockedModels: [],
    allowFallbackOnOverride: true,
    hookAutoInject: true,
    showRoutingBadge: true,
    badgeStyle: "card",
    classifierMode: "local",
    fallback: {
      enabled: true,
      maxRetriesPerModel: 1,
      baseDelayMs: 250,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 60_000,
      chains: getDefaultFallbackChains(catalogSource),
    },
    hysteresis: { ...DEFAULT_HYSTERESIS_CONFIG },
    rules: [],
    longContextThreshold: 60_000,
    budget: { ...DEFAULT_BUDGET_CONFIG },
    redactPromptPreviews: true,
    catalogSource,
    autoSyncModels: true,
    quotaAwareRouting: true,
    lowQuotaThresholdPercent: 15,
    autoCheckUpdates: true,
  };
}

export type PreferencesPatch = Omit<
  Partial<RouterPreferences>,
  "weights" | "thresholds" | "fallback" | "hysteresis" | "budget"
> & {
  weights?: Partial<DimensionWeights>;
  thresholds?: Partial<TierThresholds>;
  fallback?: Partial<RouterPreferences["fallback"]>;
  hysteresis?: Partial<HysteresisConfig>;
  budget?: Partial<BudgetConfig>;
  resetToPreset?: boolean;
};

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

function normalizePreferencesInvariants(
  prefs: RouterPreferences
): RouterPreferences {
  const presetKey: Exclude<RoutingPreset, "custom"> =
    prefs.preset === "custom" ? "balanced" : prefs.preset;

  // 1. Restore preset/balanced weights if all 4 weights are 0
  const weightSum =
    prefs.weights.complexity +
    prefs.weights.reasoning +
    prefs.weights.coding +
    prefs.weights.context;
  const weights: DimensionWeights =
    weightSum <= 0 ? { ...PRESET_DEFINITIONS[presetKey].weights } : { ...prefs.weights };

  // 2. Enforce monotonic thresholds
  const thresholds: TierThresholds = { ...prefs.thresholds };
  if (thresholds.frontier <= thresholds.balanced) {
    thresholds.frontier = Math.min(95, thresholds.balanced + 10);
  }
  if (thresholds.deep <= thresholds.frontier) {
    thresholds.deep = Math.min(100, thresholds.frontier + 10);
  }

  // 3. Strip self-loops and fill missing chains across known models
  const source: CatalogSource = prefs.catalogSource ?? "antigravity";
  const defaults = getDefaultFallbackChains(source);
  const chainKeys = new Set([
    ...ALL_MODEL_IDS,
    ...Object.keys(defaults),
    ...Object.keys(prefs.fallback.chains ?? {}),
  ]);
  const normalizedChains = {} as Record<GeminiModelId, GeminiModelId[]>;
  for (const modelId of chainKeys) {
    if (!isSafeKey(modelId)) continue;
    const rawChain = prefs.fallback.chains?.[modelId] ?? defaults[modelId] ?? [];
    normalizedChains[modelId] = resolveModelList(rawChain).filter(
      (m) => m !== modelId
    );
  }

  // 4. Deduplicate/resolve allowed & blocked models
  const allowedModels = resolveModelList(prefs.allowedModels);
  const blockedModels = resolveModelList(prefs.blockedModels);

  // 5. Normalize categoryRoutes if provided
  let categoryRoutes: Partial<Record<RouteCategory, GeminiModelId>> | undefined;
  if (prefs.categoryRoutes) {
    const cleaned: Partial<Record<RouteCategory, GeminiModelId>> = {};
    for (const [cat, model] of Object.entries(prefs.categoryRoutes)) {
      if (typeof model === "string") {
        const resolved = resolveModelIdentifier(model, MODEL_CATALOG).modelId;
        if (resolved) {
          cleaned[cat as RouteCategory] = resolved;
        }
      }
    }
    categoryRoutes = cleaned;
  }

  return {
    ...prefs,
    schemaVersion: 2,
    weights,
    thresholds,
    allowedModels,
    blockedModels,
    fallback: {
      ...prefs.fallback,
      chains: normalizedChains,
    },
    categoryRoutes,
    longContextThreshold: prefs.longContextThreshold ?? 60_000,
    redactPromptPreviews: prefs.redactPromptPreviews ?? true,
    catalogSource: source,
    autoSyncModels: prefs.autoSyncModels ?? true,
    quotaAwareRouting: prefs.quotaAwareRouting ?? true,
    lowQuotaThresholdPercent: prefs.lowQuotaThresholdPercent ?? 15,
    autoCheckUpdates: prefs.autoCheckUpdates ?? true,
  };
}

export function validateAndMergePreferences(
  current: RouterPreferences,
  patch: PreferencesPatch
): RouterPreferences {
  const cleanPatch = stripUndefined(
    patch as Record<string, unknown>
  ) as PreferencesPatch & { customRouterPath?: string | null };
  delete cleanPatch.resetToPreset;

  const nextPreset = cleanPatch.preset ?? current.preset;
  const presetBase =
    cleanPatch.preset && cleanPatch.preset !== "custom"
      ? PRESET_DEFINITIONS[cleanPatch.preset]
      : undefined;

  const mergedCustomRouterPath =
    cleanPatch.customRouterPath === null
      ? undefined
      : cleanPatch.customRouterPath !== undefined
        ? cleanPatch.customRouterPath
        : current.customRouterPath;

  const candidate: RouterPreferences = {
    ...current,
    ...cleanPatch,
    schemaVersion: 2,
    preset: nextPreset,
    weights: {
      ...(presetBase ? presetBase.weights : current.weights),
      ...(cleanPatch.weights ? stripUndefined(cleanPatch.weights) : {}),
    },
    thresholds: {
      ...(presetBase ? presetBase.thresholds : current.thresholds),
      ...(cleanPatch.thresholds ? stripUndefined(cleanPatch.thresholds) : {}),
    },
    fallback: {
      ...current.fallback,
      ...(cleanPatch.fallback ? stripUndefined(cleanPatch.fallback) : {}),
      chains: {
        ...current.fallback.chains,
        ...(cleanPatch.fallback?.chains ?? {}),
      } as Record<GeminiModelId, GeminiModelId[]>,
    },
    hysteresis:
      cleanPatch.hysteresis || current.hysteresis
        ? {
            ...DEFAULT_HYSTERESIS_CONFIG,
            ...(current.hysteresis ?? {}),
            ...(cleanPatch.hysteresis
              ? stripUndefined(cleanPatch.hysteresis)
              : {}),
          }
        : undefined,
    budget:
      cleanPatch.budget || current.budget
        ? {
            ...DEFAULT_BUDGET_CONFIG,
            ...(current.budget ?? {}),
            ...(cleanPatch.budget ? stripUndefined(cleanPatch.budget) : {}),
          }
        : undefined,
    customRouterPath: mergedCustomRouterPath,
  };

  const preNormalized = normalizePreferencesInvariants(candidate);
  const parsed = PreferencesSchema.parse(preNormalized) as RouterPreferences;
  return normalizePreferencesInvariants(parsed);
}

const LEGACY_V1_DEFAULT_MODELS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gemini-4-neon",
  "gemini-4-carbon",
]);

export function safeParsePreferences(raw: unknown): RouterPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createDefaultPreferences("balanced");
  }

  const defaults = createDefaultPreferences("balanced");
  const rawObj = { ...(raw as Record<string, unknown>) };
  const wasPreV21 = rawObj.catalogSource === undefined;

  let hadLegacyDefaultAllowed = false;
  if (wasPreV21 && Array.isArray(rawObj.allowedModels)) {
    const normalizedSet = new Set(
      rawObj.allowedModels
        .filter((m): m is string => typeof m === "string")
        .map((m) => m.trim().toLowerCase())
        .filter((m) => m.length > 0)
    );
    if (
      normalizedSet.size === LEGACY_V1_DEFAULT_MODELS.size &&
      Array.from(normalizedSet).every((m) => LEGACY_V1_DEFAULT_MODELS.has(m))
    ) {
      hadLegacyDefaultAllowed = true;
      rawObj.allowedModels = [];
    }
  }

  // Migrate v1 or partial fallback chains safely
  if (rawObj.fallback && typeof rawObj.fallback === "object") {
    const fb = { ...(rawObj.fallback as Record<string, unknown>) };
    const defaultChains = getDefaultFallbackChains(
      wasPreV21 ? "antigravity" : ((rawObj.catalogSource as CatalogSource) ?? "antigravity")
    );
    const rawChains =
      fb.chains && typeof fb.chains === "object"
        ? (fb.chains as Record<string, unknown>)
        : {};
    const mergedChains: Record<string, string[]> = {};
    for (const id of ALL_MODEL_IDS) {
      let candidateChain = Array.isArray(rawChains[id])
        ? (rawChains[id] as string[])
        : (defaultChains[id] ?? []);
      if (wasPreV21 && hadLegacyDefaultAllowed && id in ANTIGRAVITY_BUILTIN_MODELS) {
        const hasAntigravityTarget = candidateChain.some(
          (m) => typeof m === "string" && m in ANTIGRAVITY_BUILTIN_MODELS
        );
        if (!hasAntigravityTarget) {
          candidateChain = defaultChains[id] ?? [];
        }
      }
      mergedChains[id] = candidateChain;
    }
    fb.chains = mergedChains;
    rawObj.fallback = fb;
  }

  // Strip unsafe customRouterPath during recovery rather than discarding all preferences
  if (
    typeof rawObj.customRouterPath === "string" &&
    !isSafeCustomRouterPath(rawObj.customRouterPath)
  ) {
    delete rawObj.customRouterPath;
  }

  // Fill v1 defaults for optional/new fields when migrating
  if (rawObj.schemaVersion === undefined || rawObj.schemaVersion === 1) {
    rawObj.schemaVersion = 2;
  }
  if (rawObj.longContextThreshold === undefined) {
    rawObj.longContextThreshold = defaults.longContextThreshold;
  }
  if (rawObj.redactPromptPreviews === undefined) {
    rawObj.redactPromptPreviews = defaults.redactPromptPreviews;
  }
  if (rawObj.catalogSource === undefined) {
    rawObj.catalogSource = defaults.catalogSource;
  }
  if (rawObj.autoSyncModels === undefined) {
    rawObj.autoSyncModels = defaults.autoSyncModels;
  }
  if (rawObj.quotaAwareRouting === undefined) {
    rawObj.quotaAwareRouting = defaults.quotaAwareRouting;
  }
  if (rawObj.badgeStyle === undefined) {
    rawObj.badgeStyle = defaults.badgeStyle;
  }
  if (rawObj.lowQuotaThresholdPercent === undefined) {
    rawObj.lowQuotaThresholdPercent = defaults.lowQuotaThresholdPercent;
  }
  if (rawObj.autoCheckUpdates === undefined) {
    rawObj.autoCheckUpdates = defaults.autoCheckUpdates;
  }

  const parsed = PreferencesSchema.safeParse(rawObj);
  if (parsed.success) {
    return normalizePreferencesInvariants(parsed.data as RouterPreferences);
  }
  return defaults;
}

export function normalizeRules(
  rules: DeclarativeRule[] | undefined
): DeclarativeRule[] {
  if (!Array.isArray(rules)) return [];
  return [...rules]
    .filter((r) => r.enabled)
    .sort((a, b) => b.priority - a.priority);
}
