import { MODEL_CATALOG } from "../catalog/models.js";
import type {
  ClassificationResult,
  RouterPreferences,
  RoutingTier,
} from "../types.js";
import {
  buildFallbackChain,
  computeCostEstimate,
  pickEligibleModelForTier,
} from "./engine.js";

const TIER_MAP: Record<string, RoutingTier> = {
  lite: "lite",
  balanced: "balanced",
  frontier: "frontier",
  deep: "deep",
};

interface DecisionsApiResponse {
  answers?: {
    routing_tier?: {
      type?: string;
      choice?: string;
      confidence?: number;
    };
  };
}

/**
 * Optional hybrid classification refinement using Gemini Decisions API (gemini-decision-1, v1beta).
 * Only triggers when classifierMode === "hybrid", confidence is borderline (< 0.72),
 * no override is active, and GEMINI_API_KEY is available. Always fails open to local result.
 */
export async function refineWithDecisionApi(
  localResult: ClassificationResult,
  prefs: RouterPreferences,
  apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
): Promise<ClassificationResult> {
  if (
    prefs.classifierMode !== "hybrid" ||
    localResult.overrideApplied ||
    localResult.confidence >= 0.72 ||
    !apiKey
  ) {
    return localResult;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/decisions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: "gemini-decision-1",
          input: localResult.cleanedPrompt.slice(0, 6000),
          questions: {
            routing_tier: {
              type: "choice",
              instructions:
                "Classify the best Gemini model tier for this prompt based on complexity, reasoning depth, and coding difficulty.",
              criteria: {
                lite: "Simple lookups, greetings, quick formatting, short translations, or trivial one-liners.",
                balanced:
                  "Standard coding tasks, everyday implementation, unit tests, or moderate explanations.",
                frontier:
                  "Complex debugging, multi-file architecture, concurrency/performance optimization, or deep analysis.",
                deep: "Formal mathematical proofs, security audits, subtle distributed systems design, or hardest multi-step reasoning.",
              },
            },
          },
        }),
      }
    );

    if (!response.ok) {
      return localResult;
    }

    const data = (await response.json()) as DecisionsApiResponse;
    const answer = data.answers?.routing_tier;
    const chosenTier = answer?.choice ? TIER_MAP[answer.choice] : undefined;
    const apiConfidence = typeof answer?.confidence === "number" ? answer.confidence : 0;

    if (!chosenTier || apiConfidence < 0.6) {
      return localResult;
    }

    const refinedModel = pickEligibleModelForTier(
      chosenTier,
      prefs,
      localResult.totalContextTokens,
      localResult.dimensions
    );
    const spec = MODEL_CATALOG[refinedModel];
    const fallbackChain = buildFallbackChain(
      refinedModel,
      prefs,
      localResult.totalContextTokens,
      false
    );
    const costEstimate = computeCostEstimate(
      refinedModel,
      localResult.totalContextTokens,
      localResult.costEstimate.estimatedOutputTokens > 1500
    );

    return {
      ...localResult,
      tier: spec.tier,
      selectedModel: refinedModel,
      selectedModelDisplay: spec.displayName,
      antigravityTier: spec.antigravityTier,
      subagentTarget: spec.subagentName,
      confidence: Math.round(Math.max(localResult.confidence, apiConfidence) * 100) / 100,
      classifierUsed: "hybrid-decision-1",
      fallbackChain,
      costEstimate,
      rationale: `${localResult.rationale}; refined via gemini-decision-1 (${chosenTier}, conf=${apiConfidence.toFixed(2)})`,
    };
  } catch {
    return localResult;
  } finally {
    clearTimeout(timer);
  }
}
