import { z } from "zod";
import {
  MODEL_CATALOG,
  clampThinkingLevelForModel,
  getCatalogForSource,
  getModelSpec,
  resolveAgyVariantId,
} from "../catalog/models.js";
import type {
  ClassificationResult,
  LiveUsageSnapshot,
  ModelSpec,
  RouterPreferences,
  RoutingTier,
} from "../types.js";
import { log } from "../utils/logger.js";
import {
  buildFallbackChain,
  computeCostEstimate,
  isModelEligible,
  pickEligibleModelForTier,
  selectThinkingLevel,
} from "./engine.js";

const DecisionsApiResponseSchema = z.object({
  answers: z
    .object({
      routing_tier: z
        .object({
          type: z.string().optional(),
          choice: z.enum(["lite", "balanced", "frontier", "deep"]).optional(),
          confidence: z.number().finite().min(0).max(1).optional(),
        })
        .optional(),
    })
    .optional(),
});

/**
 * Optional hybrid classification refinement using Gemini Decisions API (gemini-decision-1, v1beta).
 * Only triggers when classifierMode === "hybrid", confidence is borderline (< 0.72),
 * no override is active, and GEMINI_API_KEY is available. Always fails open to local result.
 */
export async function refineWithDecisionApi(
  localResult: ClassificationResult,
  prefs: RouterPreferences,
  apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
  catalog?: Record<string, ModelSpec>,
  usageSnapshot?: LiveUsageSnapshot | null
): Promise<ClassificationResult> {
  const activeCatalog =
    catalog ?? getCatalogForSource(prefs.catalogSource ?? "antigravity");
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
      const reason = `Decisions API returned HTTP ${response.status}`;
      log("warn", "decision_api_error", { status: response.status, reason });
      return {
        ...localResult,
        hybridFailureReason: reason,
      };
    }

    const rawJson: unknown = await response.json();
    const parsed = DecisionsApiResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      const reason = "Decisions API response failed schema validation";
      log("warn", "decision_api_error", {
        reason,
        issues: parsed.error.issues.slice(0, 3),
      });
      return {
        ...localResult,
        hybridFailureReason: reason,
      };
    }

    const answer = parsed.data.answers?.routing_tier;
    const chosenTier: RoutingTier | undefined = answer?.choice;
    const apiConfidence = answer?.confidence ?? 0;

    if (!chosenTier || apiConfidence < 0.6) {
      return {
        ...localResult,
        hybridFailureReason: !chosenTier
          ? "Decisions API omitted routing_tier choice"
          : `Decisions API confidence too low (${apiConfidence.toFixed(2)} < 0.60)`,
      };
    }

    const refinedModel = pickEligibleModelForTier(
      chosenTier,
      prefs,
      localResult.totalContextTokens,
      localResult.dimensions,
      activeCatalog,
      usageSnapshot
    );

    if (!isModelEligible(refinedModel, prefs, localResult.totalContextTokens, activeCatalog, usageSnapshot)) {
      const reason = `Refined model "${refinedModel}" is not eligible under current policy`;
      log("warn", "decision_api_error", { reason, refinedModel });
      return {
        ...localResult,
        hybridFailureReason: reason,
      };
    }

    const spec =
      getModelSpec(refinedModel, activeCatalog) ??
      MODEL_CATALOG["gemini-4-hydrogen"]!;
    const thinkingLevel = clampThinkingLevelForModel(
      refinedModel,
      selectThinkingLevel(
        refinedModel,
        spec.tier,
        localResult.dimensions,
        localResult.weightedScore,
        activeCatalog
      ),
      activeCatalog
    );
    const fallbackChain = buildFallbackChain(
      refinedModel,
      prefs,
      localResult.totalContextTokens,
      false,
      activeCatalog,
      usageSnapshot
    );
    const costEstimate = computeCostEstimate(
      refinedModel,
      localResult.totalContextTokens,
      localResult.costEstimate.estimatedOutputTokens > 1500,
      activeCatalog
    );

    return {
      ...localResult,
      tier: chosenTier === "lite" && refinedModel === "gemini-4-hydrogen" ? "lite" : spec.tier,
      selectedModel: refinedModel,
      selectedModelDisplay: spec.displayName,
      antigravityTier: spec.antigravityTier,
      subagentTarget: spec.subagentName,
      thinkingLevel,
      agyVariantId: resolveAgyVariantId(spec, thinkingLevel),
      confidence:
        Math.round(Math.max(localResult.confidence, apiConfidence) * 100) / 100,
      classifierUsed: "hybrid-decision-1",
      fallbackChain,
      costEstimate,
      rationale: `${localResult.rationale}; refined via gemini-decision-1 (${chosenTier}, conf=${apiConfidence.toFixed(2)})`,
    };
  } catch (err) {
    const reason =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Decisions API request timed out"
          : err.message
        : String(err);
    log("warn", "decision_api_error", { error: err });
    return {
      ...localResult,
      hybridFailureReason: reason,
    };
  } finally {
    clearTimeout(timer);
  }
}
