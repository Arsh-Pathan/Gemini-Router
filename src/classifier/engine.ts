import {
  MODEL_CATALOG,
  TIER_DEFAULT_MODEL,
  antigravityTierToSubagent,
  clampThinkingLevelForModel,
} from "../catalog/models.js";
import type {
  ClassificationResult,
  CostEstimate,
  DimensionBreakdown,
  GeminiModelId,
  OverrideSource,
  PromptAnalysisInput,
  RouterPreferences,
  RoutingTier,
  ThinkingLevel,
} from "../types.js";
import { extractSignals } from "./signals.js";
import { estimateContextTokens } from "./tokenizer.js";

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

export function computeCostEstimate(
  modelId: GeminiModelId,
  estimatedInputTokens: number,
  expectsLongOutput: boolean
): CostEstimate {
  const spec = MODEL_CATALOG[modelId];
  const carbon = MODEL_CATALOG["gemini-4-carbon"];

  const estimatedOutputTokens = expectsLongOutput
    ? Math.min(4_500, Math.max(800, Math.round(estimatedInputTokens * 0.65)))
    : Math.min(1_500, Math.max(250, Math.round(estimatedInputTokens * 0.45)));

  const selectedModelCostUsd =
    (estimatedInputTokens / 1_000_000) * spec.inputPricePer1M +
    (estimatedOutputTokens / 1_000_000) * spec.outputPricePer1M;

  const baselineCarbonCostUsd =
    (estimatedInputTokens / 1_000_000) * carbon.inputPricePer1M +
    (estimatedOutputTokens / 1_000_000) * carbon.outputPricePer1M;

  const savingsUsd = Math.max(0, baselineCarbonCostUsd - selectedModelCostUsd);
  const savingsPercent =
    baselineCarbonCostUsd > 0
      ? Math.round((savingsUsd / baselineCarbonCostUsd) * 1000) / 10
      : 0;

  return {
    estimatedInputTokens,
    estimatedOutputTokens,
    selectedModelCostUsd: Number(selectedModelCostUsd.toFixed(6)),
    baselineCarbonCostUsd: Number(baselineCarbonCostUsd.toFixed(6)),
    savingsUsd: Number(savingsUsd.toFixed(6)),
    savingsPercent,
  };
}

function selectThinkingLevel(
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
  const minDistance = Math.min(...boundaries.map((b) => Math.abs(weightedScore - b)));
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

  return isModelEligible("gemini-4-hydrogen", prefs, totalContextTokens)
    ? "gemini-4-hydrogen"
    : TIER_DEFAULT_MODEL[tier];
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
    ];
    for (const candidate of safetyNets) {
      if (!seen.has(candidate) && isModelEligible(candidate, prefs, totalContextTokens)) {
        seen.add(candidate);
        chain.push(candidate);
      }
    }
  }

  return chain;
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
}): ClassificationResult {
  const { input, cleanedPrompt, prefs, resolvedOverride } = options;

  const tokens = estimateContextTokens({
    prompt: cleanedPrompt,
    contextTokens: input.contextTokens,
    transcriptBytes: input.transcriptBytes,
    attachedFiles: input.attachedFiles,
  });

  const analysis = extractSignals(
    cleanedPrompt,
    tokens.totalContextTokens,
    input.attachedFiles ?? 0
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

  // Peak-Escalation Guard: short prompts with severe single-axis demand shouldn't be under-routed
  let tier: RoutingTier = "lite";
  let peakEscalationReason: string | undefined;

  if (weightedScore >= prefs.thresholds.deep) {
    tier = "deep";
  } else if (weightedScore >= prefs.thresholds.frontier) {
    tier = "frontier";
  } else if (weightedScore >= prefs.thresholds.balanced) {
    tier = "balanced";
  }

  if (
    dims.reasoning >= 78 ||
    (dims.reasoning >= 68 && dims.complexity >= 62) ||
    (dims.complexity >= 68 && dims.reasoning >= 58 && dims.coding >= 45)
  ) {
    if (tier !== "deep") {
      tier = "deep";
      peakEscalationReason = `Deep reasoning & multi-axis synthesis (R:${dims.reasoning}, C:${dims.complexity}) escalated to deep tier`;
    }
  } else if (dims.reasoning >= 58 && (tier === "lite" || tier === "balanced")) {
    tier = "frontier";
    peakEscalationReason = `Elevated reasoning signal (${dims.reasoning}/100) escalated to frontier tier`;
  } else if (dims.coding >= 74 && (tier === "lite" || tier === "balanced")) {
    tier = "frontier";
    peakEscalationReason = `High coding complexity (${dims.coding}/100) escalated to frontier tier`;
  } else if (
    (dims.coding >= 34 || (dims.complexity >= 34 && dims.coding >= 24)) &&
    tier === "lite"
  ) {
    tier = "balanced";
    peakEscalationReason = `Engineering implementation signal (Code:${dims.coding}/100) elevated from lite to balanced`;
  } else if (tokens.totalContextTokens >= 180_000 && tier === "lite") {
    tier = "balanced";
    peakEscalationReason = `Large context (${tokens.totalContextTokens.toLocaleString()} tokens) escalated from lite`;
  }

  // Apply overrides if present and not "auto"
  let overrideApplied = false;
  let overrideSource: OverrideSource = "auto";
  let selectedModel: GeminiModelId;

  if (resolvedOverride && resolvedOverride.source !== "auto") {
    overrideApplied = true;
    overrideSource = resolvedOverride.source;

    if (resolvedOverride.model) {
      selectedModel = resolvedOverride.model;
      tier = MODEL_CATALOG[selectedModel].tier;
    } else if (resolvedOverride.tier) {
      tier = resolvedOverride.tier;
      selectedModel = pickEligibleModelForTier(
        tier,
        prefs,
        tokens.totalContextTokens,
        dims
      );
    } else {
      selectedModel = pickEligibleModelForTier(
        tier,
        prefs,
        tokens.totalContextTokens,
        dims
      );
    }
  } else {
    selectedModel = pickEligibleModelForTier(
      tier,
      prefs,
      tokens.totalContextTokens,
      dims
    );
    // Reflect actual tier if freeTierOnly or allowlist constrained the model
    tier = MODEL_CATALOG[selectedModel].tier;
  }

  const modelSpec = MODEL_CATALOG[selectedModel];
  const thinkingLevel = resolvedOverride?.thinkingLevel
    ? clampThinkingLevelForModel(selectedModel, resolvedOverride.thinkingLevel)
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

  const confidence = overrideApplied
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
  } else {
    rationaleParts.push(
      `Composite score ${weightedScore}/100 -> ${tier.toUpperCase()} tier (${modelSpec.displayName})`
    );
  }
  if (peakEscalationReason && !overrideApplied) {
    rationaleParts.push(peakEscalationReason);
  }
  if (topSignals) {
    rationaleParts.push(`key signals: ${topSignals}`);
  }
  if (prefs.freeTierOnly && !overrideApplied) {
    rationaleParts.push("free-tier-only constraint active");
  }

  const previewSource = cleanedPrompt.replace(/\s+/g, " ").trim();
  const promptPreview =
    previewSource.length > 96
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
  };
}
