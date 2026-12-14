import type {
  AntigravityModelTier,
  CatalogSource,
  GeminiModelId,
  ModelProvider,
  ModelSpec,
  QuotaGroup,
  RoutingTier,
  ThinkingLevel,
} from "../types.js";

/**
 * Exact live models surfaced inside Google Antigravity (`agy models`).
 */
export const ANTIGRAVITY_BUILTIN_MODELS: Record<string, ModelSpec> = {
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
    defaultThinking: "medium",
    supportedThinking: ["low", "medium", "high", "xhigh"],
    speedRank: 1,
    strengths: [
      "Fast everyday engineering and lightweight Antigravity tasks",
      "Unified 1M context and low/medium/high/xhigh thinking",
      "Strong tool-use and agentic execution balance",
    ],
    description:
      "Fast Antigravity Gemini 4 workhorse covering low-thinking lightweight turns through everyday coding.",
    provider: "gemini",
    source: "antigravity",
    apiModelId: "gemini-4-hydrogen",
    agyVariants: {
      low: "gemini-4-hydrogen-low",
      medium: "gemini-4-hydrogen-medium",
      high: "gemini-4-hydrogen-high",
      xhigh: "gemini-4-hydrogen-xhigh",
    },
    quotaGroup: "gemini",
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
    speedRank: 2,
    strengths: [
      "Deep multi-step architectural reasoning and xhigh thinking",
      "Complex debugging, concurrency, and system design",
    ],
    description:
      "Frontier reasoning model in Antigravity supporting Low through XHigh thinking effort.",
    provider: "gemini",
    source: "antigravity",
    apiModelId: "gemini-4-neon",
    agyVariants: {
      low: "gemini-4-neon-low",
      medium: "gemini-4-neon-medium",
      high: "gemini-4-neon-high",
      xhigh: "gemini-4-neon-xhigh",
    },
    quotaGroup: "gemini",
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
    defaultThinking: "high",
    supportedThinking: ["low", "medium", "high"],
    speedRank: 3,
    strengths: [
      "Strongest frontier reasoning and sustained agentic coding",
      "Formal proofs, security auditing, and deep synthesis",
    ],
    description:
      "Flagship deep reasoning Gemini 4 model for proofs, security audits, and architecture.",
    provider: "gemini",
    source: "antigravity",
    apiModelId: "gemini-4-carbon",
    agyVariants: {
      low: "gemini-4-carbon-low",
      medium: "gemini-4-carbon-medium",
      high: "gemini-4-carbon-high",
    },
    quotaGroup: "gemini",
  },
  "gemini-pro-orchestrator-neon": {
    id: "gemini-pro-orchestrator-neon",
    displayName: "ORCHESTRATOR NEON",
    tier: "frontier",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 3.0,
    outputPricePer1M: 15.0,
    freeTierAvailable: false,
    defaultThinking: "high",
    supportedThinking: ["high"],
    speedRank: 3,
    strengths: [
      "Managed Antigravity multi-step Orchestrator backed by Gemini 4 Neon",
      "Agentic decomposition and parallel tool coordination",
    ],
    description:
      "Antigravity Orchestrator profile backed by Gemini 4 Neon for multi-step coding workflows.",
    provider: "orchestrator",
    source: "antigravity",
    apiModelId: "gemini-4-neon",
    agyVariants: {
      high: "gemini-pro-orchestrator-neon",
    },
    quotaGroup: "gemini",
  },
  "gemini-pro-orchestrator": {
    id: "gemini-pro-orchestrator",
    displayName: "ORCHESTRATOR CARBON",
    tier: "deep",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 4.0,
    outputPricePer1M: 20.0,
    freeTierAvailable: false,
    defaultThinking: "high",
    supportedThinking: ["high"],
    speedRank: 4,
    strengths: [
      "Managed Antigravity Orchestrator backed by Gemini 4 Carbon",
      "Deep multi-agent synthesis and complex repo changes",
    ],
    description:
      "Antigravity flagship Orchestrator backed by Gemini 4 Carbon for sustained reasoning.",
    provider: "orchestrator",
    source: "antigravity",
    apiModelId: "gemini-4-carbon",
    agyVariants: {
      high: "gemini-pro-orchestrator",
    },
    quotaGroup: "gemini",
  },
  "gemini-pro-orchestrator-argon": {
    id: "gemini-pro-orchestrator-argon",
    displayName: "ORCHESTRATOR ARGON",
    tier: "balanced",
    antigravityTier: "pro",
    subagentName: "router-balanced",
    contextWindow: 1_048_576,
    maxOutputTokens: 1_048_576,
    inputPricePer1M: 2.5,
    outputPricePer1M: 12.5,
    freeTierAvailable: false,
    defaultThinking: "medium",
    supportedThinking: ["medium"],
    speedRank: 2,
    strengths: [
      "Managed Antigravity Orchestrator backed by Gemini 4 Argon",
      "Responsive coding loops and refactoring",
    ],
    description:
      "Antigravity Orchestrator backed by Gemini 4 Argon for responsive engineering tasks.",
    provider: "orchestrator",
    source: "antigravity",
    apiModelId: "gemini-4-argon",
    agyVariants: {
      medium: "gemini-pro-orchestrator-argon",
    },
    quotaGroup: "gemini",
  },
  "claude-sonnet-5-5": {
    id: "claude-sonnet-5-5",
    displayName: "CLAUDE SONNET 5.5",
    tier: "frontier",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    inputPricePer1M: 3.0,
    outputPricePer1M: 15.0,
    freeTierAvailable: false,
    defaultThinking: "medium",
    supportedThinking: ["low", "medium", "high"],
    speedRank: 2,
    strengths: [
      "Antigravity partner frontier coding & agentic editing model",
      "Shares Antigravity Claude/GPT quota bucket",
    ],
    description:
      "Antigravity Claude Sonnet 5.5 (Low/Medium/High); automatically skipped when Claude quota is exhausted.",
    provider: "claude",
    source: "antigravity",
    apiModelId: "gemini-4-neon",
    agyVariants: {
      low: "claude-sonnet-5-5-low",
      medium: "claude-sonnet-5-5-medium",
      high: "claude-sonnet-5-5-high",
    },
    quotaGroup: "claude_gpt",
  },
  "claude-opus-5-5": {
    id: "claude-opus-5-5",
    displayName: "CLAUDE OPUS 5.5",
    tier: "deep",
    antigravityTier: "pro",
    subagentName: "router-reasoning",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    inputPricePer1M: 5.0,
    outputPricePer1M: 25.0,
    freeTierAvailable: false,
    defaultThinking: "high",
    supportedThinking: ["low", "medium", "high"],
    speedRank: 3,
    strengths: [
      "Antigravity partner flagship deep reasoning model",
      "Shares Antigravity Claude/GPT quota bucket",
    ],
    description:
      "Antigravity Claude Opus 5.5 (Low/Medium/High); automatically skipped when Claude quota is exhausted.",
    provider: "claude",
    source: "antigravity",
    apiModelId: "gemini-4-carbon",
    agyVariants: {
      low: "claude-opus-5-5-low",
      medium: "claude-opus-5-5-medium",
      high: "claude-opus-5-5-high",
    },
    quotaGroup: "claude_gpt",
  },
};

/**
 * Gemini Developer API models (used by `gemini-api` / `all` catalog modes and HTTP proxy).
 */
export const GEMINI_API_BUILTIN_MODELS: Record<string, ModelSpec> = {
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
      "Fastest, lowest-cost Gemini API model for lightweight tasks, formatting, and quick lookups.",
    provider: "gemini",
    source: "gemini-api",
    apiModelId: "gemini-3.5-flash-lite",
    quotaGroup: "gemini",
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
      "Cost-efficient Gemini API fallback model for high-frequency lightweight tasks.",
    provider: "gemini",
    source: "gemini-api",
    apiModelId: "gemini-3.1-flash-lite",
    quotaGroup: "gemini",
  },
  "gemini-4-hydrogen": ANTIGRAVITY_BUILTIN_MODELS["gemini-4-hydrogen"]!,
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
      "Efficient Gemini API frontier reasoning model for interactive coding, research, and fast production loops.",
    provider: "gemini",
    source: "gemini-api",
    apiModelId: "gemini-4-argon",
    quotaGroup: "gemini",
  },
  "gemini-4-neon": ANTIGRAVITY_BUILTIN_MODELS["gemini-4-neon"]!,
  "gemini-4-carbon": ANTIGRAVITY_BUILTIN_MODELS["gemini-4-carbon"]!,
};

/**
 * Combined static reference catalog across Antigravity and Gemini Developer API models.
 */
export const MODEL_CATALOG: Record<string, ModelSpec> = {
  ...GEMINI_API_BUILTIN_MODELS,
  ...ANTIGRAVITY_BUILTIN_MODELS,
};

export const ANTIGRAVITY_MODEL_IDS: string[] = Object.keys(
  ANTIGRAVITY_BUILTIN_MODELS
);
export const GEMINI_API_MODEL_IDS: string[] = Object.keys(
  GEMINI_API_BUILTIN_MODELS
);
export const ALL_MODEL_IDS: string[] = Object.keys(MODEL_CATALOG);

export const TIER_DEFAULT_MODEL: Record<RoutingTier, GeminiModelId> = {
  lite: "gemini-4-hydrogen",
  balanced: "gemini-4-hydrogen",
  frontier: "gemini-4-neon",
  deep: "gemini-4-carbon",
};

export const GEMINI_API_TIER_DEFAULT_MODEL: Record<RoutingTier, GeminiModelId> = {
  lite: "gemini-3.5-flash-lite",
  balanced: "gemini-4-hydrogen",
  frontier: "gemini-4-neon",
  deep: "gemini-4-carbon",
};

export const MODEL_ALIASES: Record<string, GeminiModelId> = {
  // Gemini 4
  "gemini-4-hydrogen": "gemini-4-hydrogen",
  "gemini-4-hydrogen-low": "gemini-4-hydrogen",
  "gemini-4-hydrogen-medium": "gemini-4-hydrogen",
  "gemini-4-hydrogen-high": "gemini-4-hydrogen",
  "gemini-4-hydrogen-xhigh": "gemini-4-hydrogen",
  "4-hydrogen": "gemini-4-hydrogen",
  hydrogen: "gemini-4-hydrogen",
  flash: "gemini-4-hydrogen",
  balanced: "gemini-4-hydrogen",
  lite: "gemini-4-hydrogen",

  "gemini-4-neon": "gemini-4-neon",
  "gemini-4-neon-low": "gemini-4-neon",
  "gemini-4-neon-medium": "gemini-4-neon",
  "gemini-4-neon-high": "gemini-4-neon",
  "gemini-4-neon-xhigh": "gemini-4-neon",
  "4-neon": "gemini-4-neon",
  neon: "gemini-4-neon",
  frontier: "gemini-4-neon",

  "gemini-4-carbon": "gemini-4-carbon",
  "gemini-4-carbon-low": "gemini-4-carbon",
  "gemini-4-carbon-medium": "gemini-4-carbon",
  "gemini-4-carbon-high": "gemini-4-carbon",
  "4-carbon": "gemini-4-carbon",
  carbon: "gemini-4-carbon",
  pro: "gemini-4-carbon",
  deep: "gemini-4-carbon",

  "gemini-4-argon": "gemini-4-argon",
  "4-argon": "gemini-4-argon",
  argon: "gemini-4-argon",

  // Gemini 3.x API Flash Lite
  "gemini-3.5-flash-lite": "gemini-3.5-flash-lite",
  "3.5-flash-lite": "gemini-3.5-flash-lite",
  "flash-lite": "gemini-3.5-flash-lite",
  flash_lite: "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite": "gemini-3.1-flash-lite",
  "3.1-flash-lite": "gemini-3.1-flash-lite",

  // Antigravity Orchestrators
  "gemini-pro-orchestrator-neon": "gemini-pro-orchestrator-neon",
  "orchestrator-neon": "gemini-pro-orchestrator-neon",
  "gemini-pro-orchestrator": "gemini-pro-orchestrator",
  orchestrator: "gemini-pro-orchestrator",
  "orchestrator-carbon": "gemini-pro-orchestrator",
  "gemini-pro-orchestrator-argon": "gemini-pro-orchestrator-argon",
  "orchestrator-argon": "gemini-pro-orchestrator-argon",

  // Antigravity Partner Claude models
  "claude-sonnet-5-5": "claude-sonnet-5-5",
  "claude-sonnet-5-5-low": "claude-sonnet-5-5",
  "claude-sonnet-5-5-medium": "claude-sonnet-5-5",
  "claude-sonnet-5-5-high": "claude-sonnet-5-5",
  "claude-sonnet": "claude-sonnet-5-5",
  sonnet: "claude-sonnet-5-5",

  "claude-opus-5-5": "claude-opus-5-5",
  "claude-opus-5-5-low": "claude-opus-5-5",
  "claude-opus-5-5-medium": "claude-opus-5-5",
  "claude-opus-5-5-high": "claude-opus-5-5",
  "claude-opus": "claude-opus-5-5",
  opus: "claude-opus-5-5",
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
  sonnet: "frontier",
  deep: "deep",
  pro: "deep",
  carbon: "deep",
  opus: "deep",
};

const DEPRECATED_MODEL_REGEX = /^gemini-(1\.0|1\.5|2\.0|2\.5)-/i;
const DYNAMIC_VALID_MODEL_REGEX = /^(?:gemini|claude|gemma|orchestrator)-[a-z0-9._-]+$/i;

export function inferModelSpec(
  rawId: string,
  rawDisplayName?: string,
  variants?: Partial<Record<ThinkingLevel, string>>,
  source: "antigravity" | "gemini-api" | "builtin" = "antigravity"
): ModelSpec {
  const id = rawId.trim().toLowerCase();
  const known = MODEL_CATALOG[id];
  const baseVariants = variants && Object.keys(variants).length > 0 ? variants : undefined;

  if (known) {
    const supported = baseVariants
      ? (Object.keys(baseVariants) as ThinkingLevel[]).filter((t) =>
          ["minimal", "low", "medium", "high", "xhigh"].includes(t)
        )
      : known.supportedThinking;
    return {
      ...known,
      displayName: formatProviderName(rawDisplayName || known.displayName),
      supportedThinking: supported.length > 0 ? supported : known.supportedThinking,
      agyVariants: baseVariants ?? known.agyVariants,
      source: known.source ?? source,
      discoveredAt: new Date().toISOString(),
    };
  }

  let provider: ModelProvider = "other";
  let quotaGroup: QuotaGroup = "other";
  if (id.includes("orchestrator")) {
    provider = "orchestrator";
    quotaGroup = "gemini";
  } else if (id.startsWith("gemini")) {
    provider = "gemini";
    quotaGroup = "gemini";
  } else if (id.startsWith("claude") || id.startsWith("gpt") || id.startsWith("o1") || id.startsWith("o3")) {
    provider = "claude";
    quotaGroup = "claude_gpt";
  }

  let tier: RoutingTier = "balanced";
  let antigravityTier: AntigravityModelTier = "flash";
  let inputPricePer1M = 1.5;
  let outputPricePer1M = 7.5;
  let speedRank = 2;

  if (id.includes("flash-lite") || id.includes("mini") || id.includes("haiku") || id.includes("nano")) {
    tier = "lite";
    antigravityTier = "flash_lite";
    inputPricePer1M = 0.3;
    outputPricePer1M = 2.0;
    speedRank = 1;
  } else if (id.includes("carbon") || id.includes("opus") || id.includes("ultra") || id.includes("max")) {
    tier = "deep";
    antigravityTier = "pro";
    inputPricePer1M = id.includes("opus") ? 5.0 : 4.0;
    outputPricePer1M = id.includes("opus") ? 25.0 : 20.0;
    speedRank = 3;
  } else if (id.includes("neon") || id.includes("argon") || id.includes("sonnet") || id.includes("pro")) {
    tier = "frontier";
    antigravityTier = "pro";
    inputPricePer1M = 3.0;
    outputPricePer1M = 15.0;
    speedRank = 2;
  }

  const supportedThinking: ThinkingLevel[] = baseVariants
    ? (Object.keys(baseVariants) as ThinkingLevel[])
    : tier === "lite"
      ? ["minimal", "low", "medium"]
      : ["low", "medium", "high"];

  const defaultThinking: ThinkingLevel = supportedThinking.includes("medium")
    ? "medium"
    : supportedThinking.includes("high")
      ? "high"
      : supportedThinking[0] ?? "medium";

  return {
    id,
    displayName: formatProviderName(rawDisplayName || id),
    tier,
    antigravityTier,
    subagentName: antigravityTierToSubagent(antigravityTier),
    contextWindow: provider === "claude" ? 200_000 : 1_048_576,
    maxOutputTokens: provider === "claude" ? 64_000 : 1_048_576,
    inputPricePer1M,
    outputPricePer1M,
    freeTierAvailable: tier === "lite" || id.includes("hydrogen"),
    defaultThinking,
    supportedThinking,
    speedRank,
    strengths: [`Auto-discovered ${provider} (${tier} tier)`],
    description: `Dynamically synced ${formatProviderName(id)} (${tier.toUpperCase()} tier).`,
    provider,
    source,
    apiModelId: provider === "gemini" ? id : "gemini-4-hydrogen",
    agyVariants: baseVariants,
    quotaGroup,
    discoveredAt: new Date().toISOString(),
  };
}

export function getCatalogForSource(
  source: CatalogSource = "antigravity",
  cachedModels?: ModelSpec[] | null
): Record<string, ModelSpec> {
  const catalog: Record<string, ModelSpec> = {};

  const mergeIn = (spec: ModelSpec) => {
    catalog[spec.id] = spec;
  };

  if (source === "antigravity") {
    for (const spec of Object.values(ANTIGRAVITY_BUILTIN_MODELS)) {
      mergeIn(spec);
    }
  } else if (source === "gemini-api") {
    for (const spec of Object.values(GEMINI_API_BUILTIN_MODELS)) {
      mergeIn(spec);
    }
  } else {
    for (const spec of Object.values(MODEL_CATALOG)) {
      mergeIn(spec);
    }
  }

  if (Array.isArray(cachedModels) && cachedModels.length > 0) {
    for (const model of cachedModels) {
      if (!model || typeof model.id !== "string") continue;
      if (DEPRECATED_MODEL_REGEX.test(model.id)) continue;
      if (
        source === "antigravity" &&
        model.source === "gemini-api"
      ) {
        continue;
      }
      if (
        source === "gemini-api" &&
        (model.source === "antigravity" || model.provider === "claude" || model.provider === "orchestrator")
      ) {
        continue;
      }
      mergeIn(model);
    }
  }

  return catalog;
}

export function getModelSpec(
  id: string,
  catalog?: Record<string, ModelSpec>
): ModelSpec | undefined {
  if (catalog) {
    return Object.prototype.hasOwnProperty.call(catalog, id)
      ? catalog[id]
      : undefined;
  }
  if (Object.prototype.hasOwnProperty.call(MODEL_CATALOG, id)) {
    return MODEL_CATALOG[id];
  }
  return undefined;
}

export interface ModelResolution {
  modelId?: GeminiModelId;
  substitutionNotice?: string;
}

export function resolveModelIdentifier(
  raw: string,
  catalog?: Record<string, ModelSpec>
): ModelResolution {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return {};
  }

  if (DEPRECATED_MODEL_REGEX.test(normalized)) {
    return {
      modelId: "gemini-4-hydrogen",
      substitutionNotice: `Deprecated model "${raw}" was automatically substituted with "gemini-4-hydrogen" per current Gemini API policy.`,
    };
  }

  if (catalog && Object.prototype.hasOwnProperty.call(catalog, normalized)) {
    return { modelId: normalized };
  }

  if (Object.prototype.hasOwnProperty.call(MODEL_ALIASES, normalized)) {
    const aliasTarget = MODEL_ALIASES[normalized]!;
    // In Antigravity mode where lite aliases ("flash-lite") aren't in catalog, fallback cleanly when active catalog omits them
    if (catalog && !Object.prototype.hasOwnProperty.call(catalog, aliasTarget)) {
      if (normalized === "flash-lite" || normalized === "flash_lite" || normalized === "lite") {
        return { modelId: Object.prototype.hasOwnProperty.call(catalog, "gemini-4-hydrogen") ? "gemini-4-hydrogen" : aliasTarget };
      }
    }
    return { modelId: aliasTarget };
  }

  // Strip effort suffix e.g. gemini-5-nova-high -> gemini-5-nova if present in catalog
  const stripped = normalized.replace(/-(minimal|low|medium|high|xhigh)$/i, "");
  if (catalog && Object.prototype.hasOwnProperty.call(catalog, stripped)) {
    return { modelId: stripped };
  }

  if (
    DYNAMIC_VALID_MODEL_REGEX.test(normalized) &&
    catalog &&
    Object.prototype.hasOwnProperty.call(catalog, normalized)
  ) {
    return { modelId: normalized };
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
  requested: ThinkingLevel,
  catalog?: Record<string, ModelSpec>
): ThinkingLevel {
  const spec = getModelSpec(modelId, catalog);
  if (!spec || spec.supportedThinking.length === 0) {
    return requested;
  }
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

export function resolveAgyVariantId(
  spec: ModelSpec,
  thinking: ThinkingLevel
): string {
  if (spec.agyVariants) {
    if (spec.agyVariants[thinking]) {
      return spec.agyVariants[thinking]!;
    }
    const clamped = clampThinkingLevelForModel(spec.id, thinking, {
      [spec.id]: spec,
    });
    if (spec.agyVariants[clamped]) {
      return spec.agyVariants[clamped]!;
    }
    const first = Object.values(spec.agyVariants)[0];
    if (first) return first;
  }
  return spec.id;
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

export function formatProviderName(id: string, catalog?: Record<string, ModelSpec>): string {
  const known = getModelSpec(id, catalog);
  if (known) {
    return known.displayName;
  }
  return id.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toUpperCase();
}

export function buildDefaultFallbackChainsForCatalog(
  catalog: Record<string, ModelSpec>
): Record<GeminiModelId, GeminiModelId[]> {
  const staticDefaults: Record<string, GeminiModelId[]> = {
    "gemini-4-carbon": [
      "gemini-4-neon",
      "gemini-4-argon",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator",
      "gemini-3.5-flash-lite",
    ],
    "gemini-4-neon": [
      "gemini-4-argon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator-neon",
      "gemini-3.5-flash-lite",
    ],
    "gemini-4-argon": [
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-3.5-flash-lite",
    ],
    "gemini-4-hydrogen": [
      "gemini-4-argon",
      "gemini-4-neon",
      "gemini-4-carbon",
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
    "gemini-pro-orchestrator": [
      "gemini-4-carbon",
      "gemini-4-neon",
      "gemini-4-hydrogen",
    ],
    "gemini-pro-orchestrator-neon": [
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
    ],
    "gemini-pro-orchestrator-argon": [
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
    ],
    "claude-opus-5-5": [
      "claude-sonnet-5-5",
      "gemini-4-carbon",
      "gemini-4-neon",
      "gemini-4-hydrogen",
    ],
    "claude-sonnet-5-5": [
      "claude-opus-5-5",
      "gemini-4-neon",
      "gemini-4-hydrogen",
    ],
  };

  const preferredGlobalOrder = [
    "gemini-4-carbon",
    "gemini-4-neon",
    "gemini-4-argon",
    "gemini-4-hydrogen",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-pro-orchestrator",
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator-argon",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
  ];

  const allIds = Object.keys(catalog);
  const chains: Record<GeminiModelId, GeminiModelId[]> = {};

  for (const id of allIds) {
    if (Object.prototype.hasOwnProperty.call(staticDefaults, id)) {
      chains[id] = [...staticDefaults[id]!];
      continue;
    }

    const spec = catalog[id]!;
    const providerRank = (s: ModelSpec) =>
      s.provider === "gemini" ? 0 : s.provider === "orchestrator" ? 1 : 2;
    const tierOrder: Record<RoutingTier, number> = {
      lite: 0,
      balanced: 1,
      frontier: 2,
      deep: 3,
    };

    const peers = allIds
      .filter((other) => other !== id)
      .sort((a, b) => {
        const specA = catalog[a]!;
        const specB = catalog[b]!;
        const pA = providerRank(specA);
        const pB = providerRank(specB);
        if (pA !== pB) return pA - pB;

        const distA = Math.abs(tierOrder[specA.tier] - tierOrder[spec.tier]);
        const distB = Math.abs(tierOrder[specB.tier] - tierOrder[spec.tier]);
        if (distA !== distB) return distA - distB;

        const idxA = preferredGlobalOrder.indexOf(a);
        const idxB = preferredGlobalOrder.indexOf(b);
        return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
      });

    chains[id] = peers.slice(0, 4);
  }

  return chains;
}

export function getDefaultFallbackChains(
  _source: CatalogSource = "all"
): Record<GeminiModelId, GeminiModelId[]> {
  return buildDefaultFallbackChainsForCatalog(MODEL_CATALOG);
}
