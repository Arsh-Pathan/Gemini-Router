import type {
  GeminiModelId,
  HysteresisConfig,
  RoutingTier,
  SessionMomentumEntry,
  TierThresholds,
} from "../types.js";

export const DEFAULT_HYSTERESIS_CONFIG: HysteresisConfig = {
  enabled: true,
  scoreMargin: 6,
  stickyTurns: 2,
  shortFollowUpMaxWords: 18,
  sessionTtlMs: 30 * 60 * 1000,
};

const TIER_RANK: Record<RoutingTier, number> = {
  lite: 0,
  balanced: 1,
  frontier: 2,
  deep: 3,
};

function boundaryBetween(
  a: RoutingTier,
  b: RoutingTier,
  thresholds: TierThresholds
): number | undefined {
  const minRank = Math.min(TIER_RANK[a], TIER_RANK[b]);
  const maxRank = Math.max(TIER_RANK[a], TIER_RANK[b]);
  if (maxRank - minRank !== 1) return undefined;

  if (minRank === 0) return thresholds.balanced;
  if (minRank === 1) return thresholds.frontier;
  return thresholds.deep;
}

/**
 * Applies turn-to-turn session momentum and score-margin hysteresis to prevent
 * tier flapping on short follow-ups or borderline scores.
 */
export function applySessionHysteresis(params: {
  computedTier: RoutingTier;
  weightedScore: number;
  thresholds: TierThresholds;
  config?: HysteresisConfig;
  previous?: SessionMomentumEntry | null;
  wordCount: number;
  isExplicitTrivial: boolean;
  nowMs?: number;
}): { tier: RoutingTier; applied: boolean; reason?: string } {
  const {
    computedTier,
    weightedScore,
    thresholds,
    config,
    previous,
    wordCount,
    isExplicitTrivial,
    nowMs = Date.now(),
  } = params;

  const cfg = config ?? DEFAULT_HYSTERESIS_CONFIG;
  if (!cfg.enabled || !previous || isExplicitTrivial) {
    return { tier: computedTier, applied: false };
  }

  const updatedMs = Date.parse(previous.updatedAt);
  if (Number.isNaN(updatedMs) || nowMs - updatedMs > cfg.sessionTtlMs) {
    return { tier: computedTier, applied: false };
  }

  if (previous.stickyRemaining <= 0 || computedTier === previous.lastTier) {
    return { tier: computedTier, applied: false };
  }

  const prevRank = TIER_RANK[previous.lastTier];
  const currRank = TIER_RANK[computedTier];

  // Never hold back an upward escalation (only dampen downward transitions)
  if (currRank >= prevRank) {
    return { tier: computedTier, applied: false };
  }

  // Keep session momentum on short conversational follow-ups that don't escalate higher
  if (wordCount <= cfg.shortFollowUpMaxWords) {
    return {
      tier: previous.lastTier,
      applied: true,
      reason: `Short follow-up (${wordCount} words) retained session tier ${previous.lastTier}`,
    };
  }

  // Prevent premature downward drops within scoreMargin below an adjacent tier cutoff
  const boundary = boundaryBetween(computedTier, previous.lastTier, thresholds);
  if (boundary !== undefined && Math.abs(weightedScore - boundary) <= cfg.scoreMargin) {
    return {
      tier: previous.lastTier,
      applied: true,
      reason: `Score ${weightedScore} within ±${cfg.scoreMargin} margin of ${boundary} boundary; held ${previous.lastTier}`,
    };
  }

  return { tier: computedTier, applied: false };
}

/**
 * Computes the updated session momentum state after a routing decision completes.
 */
export function nextSessionMomentum(params: {
  previous?: SessionMomentumEntry | null;
  finalTier: RoutingTier;
  finalModel: GeminiModelId;
  weightedScore: number;
  stickyTurns: number;
  overrideApplied: boolean;
  nowIso?: string;
}): SessionMomentumEntry {
  const {
    previous,
    finalTier,
    finalModel,
    weightedScore,
    stickyTurns,
    overrideApplied,
    nowIso = new Date().toISOString(),
  } = params;

  const maxSticky = Math.max(0, Math.floor(stickyTurns));
  const stickyRemaining =
    overrideApplied || !previous || previous.lastTier !== finalTier
      ? maxSticky
      : Math.max(0, previous.stickyRemaining - 1);

  return {
    lastTier: finalTier,
    lastModel: finalModel,
    lastScore: weightedScore,
    stickyRemaining,
    updatedAt: nowIso,
  };
}
