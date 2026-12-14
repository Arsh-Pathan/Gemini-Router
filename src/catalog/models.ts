import type {
  AntigravityModelTier,
  GeminiModelId,
  ModelSpec,
  RoutingTier,
  ThinkingLevel,
} from "../types.js";

export const MODEL_CATALOG: Record<GeminiModelId, ModelSpec> = {
  "gemini-3.5-flash-lite": {
    id: "gemini-3.5-flash-lite",
    displayName: "GEMINI 3.5 FLASH LITE",
    tier: "lite",
    antigravityTier: "flash_lite",
    subagentName: "router-fast",
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    inputPricePer1M: 0.3,
    outputPricePer1M: 2.5,
    freeTierAvailable: true,
    defaultThinking: "minimal",
    supportedThinking: ["minimal", "low", "medium", "high"],
    speedRank: 1,
    strengths: [
      "Lowest latency and cost",
      "Simple Q&A, formatting, translation, boilerplate",
      "High-throughput extraction and classification",
    ],
    description:
      "Fastest, lowest-cost model for lightweight tasks, formatting, and quick lookups.",
  },
  "gemini-3.1-flash-lite": {
    id: "gemini-3.1-flash-lite",
    displayName: "GEMINI 3.1 FLASH LITE",
    tier: "lite",
    antigravityTier: "flash_lite",
    subagentName: "router-fast",
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    inputPricePer1M: 0.25,
    outputPricePer1M: 1.5,
    freeTierAvailable: true,
    defaultThinking: "minimal",
    supportedThinking: ["minimal", "low", "medium"],
    speedRank: 1,
    strengths: [
      "Ultra-low cost fallback for lite tier",
      "High-frequency simple edits and summaries",
    ],
    description:
      "Cost-efficient, ultra-fast fallback model for high-frequency lightweight tasks.",
  },
  "gemini-4-hydrogen": {
    id: "gemini-4-hydrogen",
    displayName: "GEMINI 4 HYDROGEN",
    tier: "balanced",
    antigravityTier: "flash",
    subagentName: "router-balanced",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 1.5,
    outputPricePer1M: 7.5,
    freeTierAvailable: true,
    defaultThinking: "high",
    supportedThinking: ["low", "medium", "high", "xhigh"],
    speedRank: 2,
    strengths: [
      "Fast everyday coding and feature implementation",
      "Unified 1M context and long decode",
      "Strong tool-use and agentic execution balance",
    ],
    description:
      "Fast, balanced Gemini 4 workhorse for everyday software engineering and multimodal workflows.",
  },
  "gemini-4-argon": {
    id: "gemini-4-argon",
    displayName: "GEMINI 4 ARGON",
    tier: "frontier",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 2.5,
    outputPricePer1M: 12.5,
    freeTierAvailable: false,
    defaultThinking: "medium",
    supportedThinking: ["low", "medium", "high"],
    speedRank: 3,
    strengths: [
      "Efficient frontier reasoning for interactive coding",
      "Strong debugging and multi-file refactoring",
    ],
    description:
      "Efficient frontier reasoning model for interactive coding, research, and fast production loops.",
  },
  "gemini-4-neon": {
    id: "gemini-4-neon",
    displayName: "GEMINI 4 NEON",
    tier: "frontier",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 3.0,
    outputPricePer1M: 15.0,
    freeTierAvailable: false,
    defaultThinking: "high",
    supportedThinking: ["low", "medium", "high", "xhigh"],
    speedRank: 3,
    strengths: [
      "Deep multi-step architectural reasoning and xhigh thinking",
      "Complex debugging, concurrency, and system design",
    ],
    description:
      "Frontier reasoning model supporting xhigh thinking for hard multi-step engineering and architecture.",
  },
  "gemini-4-carbon": {
    id: "gemini-4-carbon",
    displayName: "GEMINI 4 CARBON",
    tier: "deep",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 4.0,
    outputPricePer1M: 20.0,
    freeTierAvailable: false,
    defaultThinking: "medium",
    supportedThinking: ["low", "medium", "high"],
    speedRank: 4,
    strengths: [
      "Strongest frontier reasoning and sustained agentic coding",
      "Formal proofs, security auditing, and deep synthesis",
    ],
    description:
      "Flagship frontier reasoning model for the hardest software engineering, proofs, and security audits.",
  },
};

export const ALL_MODEL_IDS: GeminiModelId[] = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gemini-4-neon",
  "gemini-4-carbon",
];

export const TIER_DEFAULT_MODEL: Record<RoutingTier, GeminiModelId> = {
  lite: "gemini-3.5-flash-lite",
  balanced: "gemini-4-hydrogen",
  frontier: "gemini-4-neon",
  deep: "gemini-4-carbon",
};

export const MODEL_ALIASES: Record<string, GeminiModelId> = {
  "gemini-3.5-flash-lite": "gemini-3.5-flash-lite",
  "3.5-flash-lite": "gemini-3.5-flash-lite",
  "flash-lite": "gemini-3.5-flash-lite",
  "flash_lite": "gemini-3.5-flash-lite",
  "lite": "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite": "gemini-3.1-flash-lite",
  "3.1-flash-lite": "gemini-3.1-flash-lite",
  "gemini-4-hydrogen": "gemini-4-hydrogen",
  "4-hydrogen": "gemini-4-hydrogen",
  "hydrogen": "gemini-4-hydrogen",
  "flash": "gemini-4-hydrogen",
  "balanced": "gemini-4-hydrogen",
  "gemini-4-argon": "gemini-4-argon",
  "4-argon": "gemini-4-argon",
  "argon": "gemini-4-argon",
  "gemini-4-neon": "gemini-4-neon",
  "4-neon": "gemini-4-neon",
  "neon": "gemini-4-neon",
  "frontier": "gemini-4-neon",
  "gemini-4-carbon": "gemini-4-carbon",
  "4-carbon": "gemini-4-carbon",
  "carbon": "gemini-4-carbon",
  "pro": "gemini-4-carbon",
  "deep": "gemini-4-carbon",
};

export const TIER_ALIASES: Record<string, RoutingTier> = {
  lite: "lite",
  flash_lite: "lite",
  "flash-lite": "lite",
  fast: "lite",
  balanced: "balanced",
  flash: "balanced",
  frontier: "frontier",
  neon: "frontier",
  argon: "frontier",
  deep: "deep",
  pro: "deep",
  carbon: "deep",
};

const DEPRECATED_MODEL_REGEX = /^gemini-(1\.0|1\.5|2\.0|2\.5)-/i;

export interface ModelResolution {
  modelId?: GeminiModelId;
  substitutionNotice?: string;
}

export function resolveModelIdentifier(raw: string): ModelResolution {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return {};
  }

  if (Object.prototype.hasOwnProperty.call(MODEL_ALIASES, normalized)) {
    return { modelId: MODEL_ALIASES[normalized] };
  }

  if (DEPRECATED_MODEL_REGEX.test(normalized)) {
    return {
      modelId: "gemini-4-hydrogen",
      substitutionNotice: `Deprecated model "${raw}" was automatically substituted with "gemini-4-hydrogen" per current Gemini API policy.`,
    };
  }

  return {};
}

export function resolveTierIdentifier(raw: string): RoutingTier | undefined {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || !Object.prototype.hasOwnProperty.call(TIER_ALIASES, normalized)) {
    return undefined;
  }
  return TIER_ALIASES[normalized];
}

const THINKING_ORDER: ThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

export function clampThinkingLevelForModel(
  modelId: GeminiModelId,
  requested: ThinkingLevel
): ThinkingLevel {
  const spec = MODEL_CATALOG[modelId];
  if (spec.supportedThinking.includes(requested)) {
    return requested;
  }

  const reqIdx = THINKING_ORDER.indexOf(requested);
  if (reqIdx === -1) {
    return spec.defaultThinking;
  }

  const maxSupportedIdx = Math.max(
    ...spec.supportedThinking.map((t) => THINKING_ORDER.indexOf(t))
  );
  const minSupportedIdx = Math.min(
    ...spec.supportedThinking.map((t) => THINKING_ORDER.indexOf(t))
  );

  // When requesting above max supported (e.g. "high" on gemini-3.1-flash-lite),
  // walk downward first; when below min supported (e.g. "minimal" on hydrogen), walk upward first.
  const searchDownFirst = reqIdx >= maxSupportedIdx;
  const searchUpFirst = reqIdx <= minSupportedIdx;

  for (let offset = 1; offset < THINKING_ORDER.length; offset++) {
    const down = THINKING_ORDER[reqIdx - offset];
    const up = THINKING_ORDER[reqIdx + offset];

    if (searchDownFirst) {
      if (down && spec.supportedThinking.includes(down)) return down;
      if (up && spec.supportedThinking.includes(up)) return up;
    } else if (searchUpFirst) {
      if (up && spec.supportedThinking.includes(up)) return up;
      if (down && spec.supportedThinking.includes(down)) return down;
    } else {
      if (down && spec.supportedThinking.includes(down)) return down;
      if (up && spec.supportedThinking.includes(up)) return up;
    }
  }

  return spec.defaultThinking;
}

export function antigravityTierToSubagent(
  tier: AntigravityModelTier
): "router-fast" | "router-balanced" | "router-reasoning" {
  switch (tier) {
    case "flash_lite":
      return "router-fast";
    case "flash":
      return "router-balanced";
    case "pro":
      return "router-reasoning";
  }
}

export function formatProviderName(id: string): string {
  const known = MODEL_CATALOG[id as GeminiModelId];
  if (known) {
    return known.displayName;
  }
  return id.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toUpperCase();
}

export function getDefaultFallbackChains(): Record<GeminiModelId, GeminiModelId[]> {
  return {
    "gemini-4-carbon": [
      "gemini-4-neon",
      "gemini-4-argon",
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
    ],
    "gemini-4-neon": [
      "gemini-4-argon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
    ],
    "gemini-4-argon": [
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-3.5-flash-lite",
    ],
    "gemini-4-hydrogen": [
      "gemini-4-argon",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ],
    "gemini-3.5-flash-lite": [
      "gemini-3.1-flash-lite",
      "gemini-4-hydrogen",
    ],
    "gemini-3.1-flash-lite": [
      "gemini-3.5-flash-lite",
      "gemini-4-hydrogen",
    ],
  };
}
