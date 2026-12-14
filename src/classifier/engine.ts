import {
  ALL_MODEL_IDS,
  MODEL_CATALOG,
  antigravityTierToSubagent,
  clampThinkingLevelForModel,
} from "../catalog/models.js";
import { applySessionHysteresis } from "../router/hysteresis.js";
import {
  evaluateDeclarativeRules,
  type RuleMatchResult,
} from "../router/rules.js";
import type {
  ClassificationResult,
  CostEstimate,
  DimensionBreakdown,
  GeminiModelId,
  OverrideSource,
  PromptAnalysisInput,
  RouterPreferences,
  RoutingTier,
  SessionMomentumEntry,
  ThinkingLevel,
} from "../types.js";
import { redactSecrets } from "../utils/logger.js";
import { extractSignals } from "./signals.js";
import { estimateContextTokens } from "./tokenizer.js";

export type RouterPolicyErrorCode =
  | "NO_ELIGIBLE_MODEL"
  | "CONTEXT_WINDOW_EXCEEDED"
  | "INVALID_SESSION_ID";

export class RouterPolicyError extends Error {
  readonly code: RouterPolicyErrorCode;

  constructor(code: RouterPolicyErrorCode, message: string) {
    super(message);
    this.name = "RouterPolicyError";
    this.code = code;
  }
}

export function normalizeWeights(weights: RouterPreferences["weights"]) {
  const sum =
    weights.complexity + weights.reasoning + weights.coding + weights.context;
  if (sum <= 0) {
    return { complexity: 0.25, reasoning: 0.35, coding: 0.25, context: 0.15 };
  }
  return {
    complexity: weights.complexity / sum,
    reasoning: weights.reasoning / sum,
    coding: weights.coding / sum,
    context: weights.context / sum,
  };
}

/**
 * Computes USD cost for an exact token usage tuple on a given Gemini model.
 */
export function computeModelCost(
  modelId: GeminiModelId,
  inputTokens: number,
  outputTokens: number
): number {
  const spec = MODEL_CATALOG[modelId];
  const safeIn = Math.max(0, inputTokens);
  const safeOut = Math.max(0, outputTokens);
  const cost =
    (safeIn / 1_000_000) * spec.inputPricePer1M +
    (safeOut / 1_000_000) * spec.outputPricePer1M;
  return Number(cost.toFixed(6));
}

export function computeCostEstimate(
  modelId: GeminiModelId,
  estimatedInputTokens: number,
  expectsLongOutput: boolean
): CostEstimate {
  const spec = MODEL_CATALOG[modelId];

  const estimatedOutputTokens = expectsLongOutput
    ? Math.min(4_500, Math.max(800, Math.round(estimatedInputTokens * 0.65)))
    : Math.min(1_500, Math.max(250, Math.round(estimatedInputTokens * 0.45)));

  const selectedModelCostUsd = computeModelCost(
    modelId,
    estimatedInputTokens,
    estimatedOutputTokens
  );

  const baselineCarbonCostUsd = computeModelCost(
    "gemini-4-carbon",
    estimatedInputTokens,
    estimatedOutputTokens
  );

  const savingsUsd = Number(
    Math.max(0, baselineCarbonCostUsd - selectedModelCostUsd).toFixed(6)
  );
  const savingsPercent =
    baselineCarbonCostUsd > 0
      ? Math.round((savingsUsd / baselineCarbonCostUsd) * 1000) / 10
      : 0;

  const implicitCacheEligible =
    modelId.startsWith("gemini-4-") && estimatedInputTokens >= 4096;

  // Gemini 4 implicit caching reduces cached input token cost by 75%
  const estimatedCachedCostUsd = implicitCacheEligible
    ? Number(
        (
          (estimatedInputTokens / 1_000_000) * spec.inputPricePer1M * 0.25 +
          (estimatedOutputTokens / 1_000_000) * spec.outputPricePer1M
        ).toFixed(6)
      )
    : selectedModelCostUsd;

  return {
    estimatedInputTokens,
    estimatedOutputTokens,
    selectedModelCostUsd,
    baselineCarbonCostUsd,
    savingsUsd,
    savingsPercent,
    implicitCacheEligible,
    estimatedCachedCostUsd,
  };
}

export function selectThinkingLevel(
  modelId: GeminiModelId,
  tier: RoutingTier,
  dimensions: DimensionBreakdown,
  weightedScore: number
): ThinkingLevel {
  let desired: ThinkingLevel;
  if (tier === "lite") {
    desired = weightedScore >= 18 || dimensions.reasoning >= 25 ? "low" : "minimal";
  } else if (tier === "balanced") {
    desired =
      dimensions.reasoning >= 58 || dimensions.coding >= 60 ? "high" : "medium";
  } else if (tier === "frontier") {
    desired =
      dimensions.reasoning >= 82 && modelId === "gemini-4-neon" ? "xhigh" : "high";
  } else {
    desired = dimensions.reasoning >= 72 ? "high" : "medium";
  }
  return clampThinkingLevelForModel(modelId, desired);
}

function computeConfidence(
  weightedScore: number,
  thresholds: RouterPreferences["thresholds"],
  peakEscalated: boolean
): number {
  if (peakEscalated) return 0.91;

  const boundaries = [thresholds.balanced, thresholds.frontier, thresholds.deep];
  const minDistance = Math.min(
    ...boundaries.map((b) => Math.abs(weightedScore - b))
  );
  // Closer to a tier boundary => lower confidence; far => high confidence
  const raw = 0.58 + Math.min(0.39, minDistance / 38);
  return Math.round(raw * 100) / 100;
}

export function isModelEligible(
  modelId: GeminiModelId,
  prefs: RouterPreferences,
  totalContextTokens: number
): boolean {
  const spec = MODEL_CATALOG[modelId];
  if (prefs.blockedModels.includes(modelId)) return false;
  if (prefs.allowedModels.length > 0 && !prefs.allowedModels.includes(modelId)) {
    return false;
  }
  if (prefs.freeTierOnly && !spec.freeTierAvailable) return false;
  if (totalContextTokens > spec.contextWindow) return false;
  return true;
}

export function pickEligibleModelForTier(
  tier: RoutingTier,
  prefs: RouterPreferences,
  totalContextTokens: number,
  dimensions: DimensionBreakdown
): GeminiModelId {
  // Within frontier tier, prefer Neon for deep reasoning/xhigh, Argon for fast interactive coding
  const preferredOrder: Record<RoutingTier, GeminiModelId[]> = {
    lite: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen"],
    balanced: [
      "gemini-4-hydrogen",
      "gemini-4-argon",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ],
    frontier:
      dimensions.coding >= dimensions.reasoning + 14 && dimensions.reasoning < 72
        ? [
            "gemini-4-argon",
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-4-hydrogen",
            "gemini-3.5-flash-lite",
          ]
        : [
            "gemini-4-neon",
            "gemini-4-argon",
            "gemini-4-carbon",
            "gemini-4-hydrogen",
            "gemini-3.5-flash-lite",
          ],
    deep: [
      "gemini-4-carbon",
      "gemini-4-neon",
      "gemini-4-argon",
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
    ],
  };

  for (const candidate of preferredOrder[tier]) {
    if (isModelEligible(candidate, prefs, totalContextTokens)) {
      return candidate;
    }
  }

  for (const candidate of ALL_MODEL_IDS) {
    if (isModelEligible(candidate, prefs, totalContextTokens)) {
      return candidate;
    }
  }

  const anyPolicyAllowed = ALL_MODEL_IDS.some(
    (id) =>
      !prefs.blockedModels.includes(id) &&
      (prefs.allowedModels.length === 0 || prefs.allowedModels.includes(id)) &&
      (!prefs.freeTierOnly || MODEL_CATALOG[id].freeTierAvailable)
  );

  if (anyPolicyAllowed) {
    throw new RouterPolicyError(
      "CONTEXT_WINDOW_EXCEEDED",
      `No eligible Gemini model supports ${totalContextTokens.toLocaleString()} context tokens.`
    );
  }

  throw new RouterPolicyError(
    "NO_ELIGIBLE_MODEL",
    "No Gemini models match the current allowlist, blocklist, and free-tier constraints."
  );
}

export function buildFallbackChain(
  primaryModel: GeminiModelId,
  prefs: RouterPreferences,
  totalContextTokens: number,
  overrideApplied: boolean
): GeminiModelId[] {
  if (!prefs.fallback.enabled) return [];
  if (overrideApplied && !prefs.allowFallbackOnOverride) return [];

  const configured = prefs.fallback.chains[primaryModel] ?? [];
  const seen = new Set<GeminiModelId>([primaryModel]);
  const chain: GeminiModelId[] = [];

  for (const candidate of configured) {
    if (seen.has(candidate)) continue;
    if (isModelEligible(candidate, prefs, totalContextTokens)) {
      seen.add(candidate);
      chain.push(candidate);
    }
  }

  // Guarantee at least one eligible safety-net fallback if all configured were filtered
  if (chain.length === 0) {
    const safetyNets: GeminiModelId[] = [
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      ...ALL_MODEL_IDS,
    ];
    for (const candidate of safetyNets) {
      if (
        !seen.has(candidate) &&
        isModelEligible(candidate, prefs, totalContextTokens)
      ) {
        seen.add(candidate);
        chain.push(candidate);
        break;
      }
    }
  }

  return chain;
}

function getPeakEscalationCutoffs(prefs: RouterPreferences) {
  let presetOffset = 0;
  let presetFrontierBase = 52;

  if (prefs.preset === "cost-saver") {
    presetOffset = 14;
    presetFrontierBase = 68;
  } else if (prefs.preset === "speed-first") {
    presetOffset = 10;
    presetFrontierBase = 72;
  } else if (prefs.preset === "quality-first") {
    presetOffset = -8;
    presetFrontierBase = 38;
  } else if (prefs.preset === "custom") {
    presetOffset = Math.round((prefs.thresholds.frontier - 52) * 0.5);
    presetFrontierBase = prefs.thresholds.frontier;
  }

  const thresholdDelta = Math.round(
    (prefs.thresholds.frontier - presetFrontierBase) * 0.35
  );
  const totalOffset = presetOffset + thresholdDelta;
  const clampCutoff = (base: number) =>
    Math.max(15, Math.min(98, base + totalOffset));

  return {
    deepReasoning: clampCutoff(80),
    deepPairReasoning: clampCutoff(68),
    deepPairComplexity: clampCutoff(62),
    deepTriadComplexity: clampCutoff(68),
    deepTriadReasoning: clampCutoff(58),
    deepTriadCoding: clampCutoff(45),
    frontierReasoning: clampCutoff(58),
    frontierCoding: clampCutoff(79),
    balancedCoding: clampCutoff(28),
    balancedPairComplexity: clampCutoff(34),
    balancedPairCoding: clampCutoff(24),
  };
}

function downgradeTier(
  tier: RoutingTier,
  action: "soft_downgrade" | "hard_downgrade"
): RoutingTier {
  if (action === "hard_downgrade") return "lite";
  if (tier === "deep") return "frontier";
  if (tier === "frontier") return "balanced";
  return "lite";
}

export function classifyPromptCore(options: {
  input: PromptAnalysisInput;
  cleanedPrompt: string;
  prefs: RouterPreferences;
  resolvedOverride?: {
    model?: GeminiModelId;
    tier?: RoutingTier;
    thinkingLevel?: ThinkingLevel;
    source: OverrideSource;
    substitutionNotice?: string;
  };
  ruleMatch?: RuleMatchResult | null;
  sessionMomentum?: SessionMomentumEntry | null;
  budgetAction?: "none" | "soft_downgrade" | "hard_downgrade" | "blocked";
}): ClassificationResult {
  const {
    input,
    cleanedPrompt,
    prefs,
    resolvedOverride,
    sessionMomentum,
    budgetAction = "none",
  } = options;

  const tokens = estimateContextTokens({
    prompt: cleanedPrompt,
    contextTokens: input.contextTokens,
    transcriptBytes: input.transcriptBytes,
    attachedFiles: input.attachedFiles,
  });

  const longCtxThreshold = prefs.longContextThreshold ?? 60_000;
  const analysis = extractSignals(
    cleanedPrompt,
    tokens.totalContextTokens,
    input.attachedFiles ?? 0,
    longCtxThreshold
  );
  const dims = analysis.dimensions;
  const w = normalizeWeights(prefs.weights);

  const rawWeighted =
    dims.complexity * w.complexity +
    dims.reasoning * w.reasoning +
    dims.coding * w.coding +
    dims.context * w.context;

  // When context is small (< 20), don't let near-zero context suppress pure reasoning/coding prompts
  const nonCtxWeight = w.complexity + w.reasoning + w.coding;
  const contentWeighted =
    nonCtxWeight > 0
      ? (dims.complexity * w.complexity +
          dims.reasoning * w.reasoning +
          dims.coding * w.coding) /
        nonCtxWeight
      : rawWeighted;

  const weightedScore = Math.round(
    dims.context < 20 ? Math.max(rawWeighted, contentWeighted * 0.92) : rawWeighted
  );

  // Base threshold classification
  let tier: RoutingTier = "lite";
  let peakEscalationReason: string | undefined;

  if (weightedScore >= prefs.thresholds.deep) {
    tier = "deep";
  } else if (weightedScore >= prefs.thresholds.frontier) {
    tier = "frontier";
  } else if (weightedScore >= prefs.thresholds.balanced) {
    tier = "balanced";
  }

  // Preset-aware & threshold-relative Peak-Escalation Guard
  const cutoffs = getPeakEscalationCutoffs(prefs);

  if (
    dims.reasoning >= cutoffs.deepReasoning ||
    (dims.reasoning >= cutoffs.deepPairReasoning &&
      dims.complexity >= cutoffs.deepPairComplexity) ||
    (dims.complexity >= cutoffs.deepTriadComplexity &&
      dims.reasoning >= cutoffs.deepTriadReasoning &&
      dims.coding >= cutoffs.deepTriadCoding)
  ) {
    if (tier !== "deep") {
      tier = "deep";
      peakEscalationReason = `Deep reasoning & multi-axis synthesis (R:${dims.reasoning}, C:${dims.complexity}) escalated to deep tier`;
    }
  } else if (
    dims.reasoning >= cutoffs.frontierReasoning &&
    (tier === "lite" || tier === "balanced")
  ) {
    tier = "frontier";
    peakEscalationReason = `Elevated reasoning signal (${dims.reasoning}/100) escalated to frontier tier`;
  } else if (
    (dims.coding >= cutoffs.frontierCoding ||
      (dims.coding >= 68 && dims.reasoning >= 44)) &&
    (tier === "lite" || tier === "balanced")
  ) {
    tier = "frontier";
    peakEscalationReason = `High coding complexity (${dims.coding}/100) escalated to frontier tier`;
  } else if (
    dims.context >= 80 &&
    (dims.complexity >= 30 || dims.reasoning >= 35 || dims.coding >= 30) &&
    (tier === "lite" || tier === "balanced")
  ) {
    tier = "frontier";
    peakEscalationReason = `Large multi-axis context (${tokens.totalContextTokens.toLocaleString()} tokens) escalated to frontier tier`;
  } else if (
    dims.complexity >= 55 &&
    (dims.reasoning >= 28 || dims.coding >= 50) &&
    (tier === "lite" || tier === "balanced")
  ) {
    tier = "frontier";
    peakEscalationReason = `Multi-stage architectural complexity (C:${dims.complexity}, R:${dims.reasoning}) escalated to frontier tier`;
  } else if (
    (dims.coding >= cutoffs.balancedCoding ||
      (dims.complexity >= cutoffs.balancedPairComplexity &&
        dims.coding >= cutoffs.balancedPairCoding)) &&
    tier === "lite"
  ) {
    tier = "balanced";
    peakEscalationReason = `Engineering implementation signal (Code:${dims.coding}/100) elevated from lite to balanced`;
  } else if (
    (tokens.totalContextTokens >= 180_000 ||
      (dims.context >= 45 && !analysis.isExplicitTrivial)) &&
    tier === "lite"
  ) {
    tier = "balanced";
    peakEscalationReason = `Substantial context (${tokens.totalContextTokens.toLocaleString()} tokens) escalated from lite`;
  }

  const hasManualOverride = Boolean(
    resolvedOverride && resolvedOverride.source !== "auto"
  );

  const effectiveRuleMatch =
    options.ruleMatch !== undefined
      ? options.ruleMatch
      : !hasManualOverride &&
          (Boolean(prefs.rules?.length) || Boolean(prefs.categoryRoutes))
        ? evaluateDeclarativeRules({
            prompt: input.prompt,
            cleanedPrompt,
            routeCategory: analysis.routeCategory,
            totalContextTokens: tokens.totalContextTokens,
            wordCount: analysis.wordCount,
            prefs,
          })
        : null;

  // Session hysteresis (only in auto mode when no manual override or rule matched)
  let hysteresisApplied = false;
  let hysteresisReason: string | undefined;
  if (!hasManualOverride && !effectiveRuleMatch && sessionMomentum) {
    const hyst = applySessionHysteresis({
      computedTier: tier,
      weightedScore,
      thresholds: prefs.thresholds,
      config: prefs.hysteresis,
      previous: sessionMomentum,
      wordCount: analysis.wordCount,
      isExplicitTrivial: analysis.isExplicitTrivial,
    });
    if (hyst.applied) {
      tier = hyst.tier;
      hysteresisApplied = true;
      hysteresisReason = hyst.reason;
    }
  }

  const warnings: string[] = [];
  let overrideApplied = false;
  let overrideSource: OverrideSource = "auto";
  let selectedModel: GeminiModelId;

  if (hasManualOverride && resolvedOverride) {
    overrideApplied = true;
    overrideSource = resolvedOverride.source;

    if (resolvedOverride.model) {
      selectedModel = resolvedOverride.model;
      const spec = MODEL_CATALOG[selectedModel];
      tier = spec.tier;

      if (prefs.blockedModels.includes(selectedModel)) {
        warnings.push(
          `Manual override selected blocked model "${selectedModel}".`
        );
      }
      if (
        prefs.allowedModels.length > 0 &&
        !prefs.allowedModels.includes(selectedModel)
      ) {
        warnings.push(
          `Manual override model "${selectedModel}" is not in allowedModels.`
        );
      }
      if (prefs.freeTierOnly && !spec.freeTierAvailable) {
        warnings.push(
          `Manual override model "${selectedModel}" is not available on the free tier.`
        );
      }
      if (tokens.totalContextTokens > spec.contextWindow) {
        warnings.push(
          `Manual override model "${selectedModel}" context window (${spec.contextWindow.toLocaleString()}) is smaller than prompt context (${tokens.totalContextTokens.toLocaleString()}).`
        );
      }
    } else if (resolvedOverride.tier) {
      tier = resolvedOverride.tier;
      selectedModel = pickEligibleModelForTier(
        tier,
        prefs,
        tokens.totalContextTokens,
        dims
      );
      tier = MODEL_CATALOG[selectedModel].tier;
    } else {
      selectedModel = pickEligibleModelForTier(
        tier,
        prefs,
        tokens.totalContextTokens,
        dims
      );
      tier = MODEL_CATALOG[selectedModel].tier;
    }
  } else {
    const isBudgetDowngrade =
      budgetAction === "soft_downgrade" || budgetAction === "hard_downgrade";

    if (effectiveRuleMatch) {
      if (effectiveRuleMatch.model && !isBudgetDowngrade) {
        if (
          isModelEligible(
            effectiveRuleMatch.model,
            prefs,
            tokens.totalContextTokens
          )
        ) {
          selectedModel = effectiveRuleMatch.model;
          tier = MODEL_CATALOG[selectedModel].tier;
        } else {
          warnings.push(
            `Rule "${effectiveRuleMatch.ruleId}" targeted ineligible model "${effectiveRuleMatch.model}"; falling back to eligible model.`
          );
          tier = MODEL_CATALOG[effectiveRuleMatch.model].tier;
          selectedModel = pickEligibleModelForTier(
            tier,
            prefs,
            tokens.totalContextTokens,
            dims
          );
          tier = MODEL_CATALOG[selectedModel].tier;
        }
      } else {
        const targetTier = effectiveRuleMatch.model
          ? MODEL_CATALOG[effectiveRuleMatch.model].tier
          : (effectiveRuleMatch.tier ?? tier);
        tier = isBudgetDowngrade
          ? downgradeTier(targetTier, budgetAction)
          : targetTier;
        selectedModel = pickEligibleModelForTier(
          tier,
          prefs,
          tokens.totalContextTokens,
          dims
        );
        tier = MODEL_CATALOG[selectedModel].tier;
      }
    } else {
      if (isBudgetDowngrade) {
        tier = downgradeTier(tier, budgetAction);
      }
      selectedModel = pickEligibleModelForTier(
        tier,
        prefs,
        tokens.totalContextTokens,
        dims
      );
      tier = MODEL_CATALOG[selectedModel].tier;
    }
  }

  const modelSpec = MODEL_CATALOG[selectedModel];
  const requestedThinking =
    resolvedOverride?.thinkingLevel ?? effectiveRuleMatch?.thinkingLevel;
  const thinkingLevel = requestedThinking
    ? clampThinkingLevelForModel(selectedModel, requestedThinking)
    : selectThinkingLevel(selectedModel, tier, dims, weightedScore);

  const fallbackChain = buildFallbackChain(
    selectedModel,
    prefs,
    tokens.totalContextTokens,
    overrideApplied
  );

  const costEstimate = computeCostEstimate(
    selectedModel,
    tokens.totalContextTokens,
    analysis.expectsLongOutput
  );

  const confidence =
    overrideApplied || effectiveRuleMatch
      ? 1.0
      : computeConfidence(
          weightedScore,
          prefs.thresholds,
          Boolean(peakEscalationReason)
        );

  const topSignals = analysis.signals
    .slice(0, 3)
    .map((s) => s.label)
    .join(", ");

  const rationaleParts: string[] = [];
  if (overrideApplied) {
    rationaleParts.push(
      `Manual override (${overrideSource}) pinned ${modelSpec.displayName}`
    );
  } else if (effectiveRuleMatch) {
    rationaleParts.push(
      `Rule "${effectiveRuleMatch.ruleId}" routed to ${modelSpec.displayName} (${effectiveRuleMatch.reason})`
    );
  } else {
    rationaleParts.push(
      `Composite score ${weightedScore}/100 -> ${tier.toUpperCase()} tier (${modelSpec.displayName})`
    );
  }

  if (peakEscalationReason && !overrideApplied && !effectiveRuleMatch) {
    rationaleParts.push(peakEscalationReason);
  }
  if (hysteresisApplied && hysteresisReason) {
    rationaleParts.push(hysteresisReason);
  }
  if (!overrideApplied && budgetAction !== "none") {
    rationaleParts.push(`budget policy: ${budgetAction}`);
  }
  if (topSignals) {
    rationaleParts.push(`key signals: ${topSignals}`);
  }
  if (prefs.freeTierOnly && !overrideApplied) {
    rationaleParts.push("free-tier-only constraint active");
  }

  const previewSource = redactSecrets(cleanedPrompt.replace(/\s+/g, " ").trim());
  const promptPreview = prefs.redactPromptPreviews
    ? "[REDACTED]"
    : previewSource.length > 96
      ? `${previewSource.slice(0, 93)}...`
      : previewSource || "(empty prompt)";

  return {
    promptPreview,
    cleanedPrompt,
    estimatedPromptTokens: tokens.promptTokens,
    totalContextTokens: tokens.totalContextTokens,
    dimensions: dims,
    weightedScore,
    peakEscalationReason,
    signals: analysis.signals,
    tier,
    selectedModel,
    selectedModelDisplay: modelSpec.displayName,
    antigravityTier: modelSpec.antigravityTier,
    subagentTarget: antigravityTierToSubagent(modelSpec.antigravityTier),
    thinkingLevel,
    confidence,
    classifierUsed: "local",
    overrideApplied,
    overrideSource,
    substitutionNotice: resolvedOverride?.substitutionNotice,
    fallbackChain,
    rationale: rationaleParts.join("; "),
    costEstimate,
    timestamp: new Date().toISOString(),
    matchedRuleId: effectiveRuleMatch?.ruleId,
    routeCategory: analysis.routeCategory,
    hysteresisApplied,
    budgetAction,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
