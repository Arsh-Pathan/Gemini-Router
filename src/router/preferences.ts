import { z } from "zod";
import { ALL_MODEL_IDS, getDefaultFallbackChains } from "../catalog/models.js";
import type {
  DimensionWeights,
  GeminiModelId,
  RouterPreferences,
  RoutingPreset,
  TierThresholds,
} from "../types.js";

const ModelIdSchema = z.enum([
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gemini-4-neon",
  "gemini-4-carbon",
]);

export const PreferencesSchema = z.object({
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
  allowedModels: z.array(ModelIdSchema),
  blockedModels: z.array(ModelIdSchema),
  allowFallbackOnOverride: z.boolean(),
  hookAutoInject: z.boolean(),
  showRoutingBadge: z.boolean(),
  classifierMode: z.enum(["local", "hybrid"]),
  fallback: z.object({
    enabled: z.boolean(),
    maxRetriesPerModel: z.number().int().min(0).max(5),
    baseDelayMs: z.number().int().min(10).max(10000),
    circuitFailureThreshold: z.number().int().min(1).max(20),
    circuitCooldownMs: z.number().int().min(1000).max(600000),
    chains: z.record(ModelIdSchema, z.array(ModelIdSchema)),
  }),
});

export interface PresetConfig {
  weights: DimensionWeights;
  thresholds: TierThresholds;
  freeTierOnly: boolean;
}

export const PRESET_DEFINITIONS: Record<Exclude<RoutingPreset, "custom">, PresetConfig> = {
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

export function createDefaultPreferences(
  preset: RoutingPreset = "balanced"
): RouterPreferences {
  const base =
    preset === "custom"
      ? PRESET_DEFINITIONS.balanced
      : PRESET_DEFINITIONS[preset];

  return {
    preset,
    weights: { ...base.weights },
    thresholds: { ...base.thresholds },
    freeTierOnly: base.freeTierOnly,
    allowedModels: [...ALL_MODEL_IDS],
    blockedModels: [],
    allowFallbackOnOverride: true,
    hookAutoInject: true,
    showRoutingBadge: true,
    classifierMode: "local",
    fallback: {
      enabled: true,
      maxRetriesPerModel: 1,
      baseDelayMs: 250,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 60_000,
      chains: getDefaultFallbackChains(),
    },
  };
}

export type PreferencesPatch = Omit<
  Partial<RouterPreferences>,
  "weights" | "thresholds" | "fallback"
> & {
  weights?: Partial<DimensionWeights>;
  thresholds?: Partial<TierThresholds>;
  fallback?: Partial<RouterPreferences["fallback"]>;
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

export function validateAndMergePreferences(
  current: RouterPreferences,
  patch: PreferencesPatch
): RouterPreferences {
  const cleanPatch = stripUndefined(patch as Record<string, unknown>) as PreferencesPatch;
  const nextPreset = cleanPatch.preset ?? current.preset;
  const presetBase =
    cleanPatch.preset && cleanPatch.preset !== "custom"
      ? PRESET_DEFINITIONS[cleanPatch.preset]
      : undefined;

  const candidate: RouterPreferences = {
    ...current,
    ...cleanPatch,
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
  };

  // Ensure monotonic thresholds
  if (candidate.thresholds.frontier <= candidate.thresholds.balanced) {
    candidate.thresholds.frontier = Math.min(95, candidate.thresholds.balanced + 10);
  }
  if (candidate.thresholds.deep <= candidate.thresholds.frontier) {
    candidate.thresholds.deep = Math.min(100, candidate.thresholds.frontier + 10);
  }

  return PreferencesSchema.parse(candidate) as RouterPreferences;
}

export function safeParsePreferences(raw: unknown): RouterPreferences {
  const parsed = PreferencesSchema.safeParse(raw);
  if (parsed.success) {
    return parsed.data as RouterPreferences;
  }
  return createDefaultPreferences("balanced");
}
