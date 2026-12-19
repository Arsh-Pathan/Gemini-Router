export type KnownGeminiModelId =
  | "gemini-3.5-flash-lite"
  | "gemini-3.1-flash-lite"
  | "gemini-4-hydrogen"
  | "gemini-4-argon"
  | "gemini-4-neon"
  | "gemini-4-carbon"
  | "gemini-pro-orchestrator-neon"
  | "gemini-pro-orchestrator"
  | "gemini-pro-orchestrator-argon"
  | "claude-sonnet-5-5"
  | "claude-opus-5-5";

// Widened to string so dynamically discovered models (e.g. via `agy models` or Gemini API) work seamlessly
export type GeminiModelId = string;

export type ModelProvider = "gemini" | "claude" | "orchestrator" | "other";
export type CatalogSource = "antigravity" | "gemini-api" | "all";
export type QuotaGroup = "gemini" | "claude_gpt" | "other";

export type RoutingTier = "lite" | "balanced" | "frontier" | "deep";
export type AntigravityModelTier = "flash_lite" | "flash" | "pro";
export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";
export type RoutingPreset =
  | "balanced"
  | "cost-saver"
  | "quality-first"
  | "speed-first"
  | "custom";
export type ClassifierMode = "local" | "hybrid";
export type RoutingBadgeStyle = "card" | "compact";
export type RouteCategory =
  | "default"
  | "background"
  | "think"
  | "longContext"
  | "webSearch"
  | "code";
export type OverrideSource =
  | "inline"
  | "request"
  | "session"
  | "global"
  | "auto";

export type SimulatedErrorType =
  | "rate_limit_429"
  | "overloaded_503"
  | "timeout"
  | "quota_exceeded"
  | "tier_unavailable"
  | "context_overflow";

export interface ModelSpec {
  id: GeminiModelId;
  displayName: string;
  tier: RoutingTier;
  antigravityTier: AntigravityModelTier;
  subagentName: "router-fast" | "router-balanced" | "router-reasoning";
  contextWindow: number;
  maxOutputTokens: number;
  inputPricePer1M: number;
  outputPricePer1M: number;
  freeTierAvailable: boolean;
  defaultThinking: ThinkingLevel;
  supportedThinking: ThinkingLevel[];
  speedRank: number;
  strengths: string[];
  description: string;
  provider?: ModelProvider;
  source?: "antigravity" | "gemini-api" | "builtin";
  apiModelId?: string;
  agyVariants?: Partial<Record<ThinkingLevel, string>>;
  quotaGroup?: QuotaGroup;
  discoveredAt?: string;
}

export interface QuotaBucket {
  group: QuotaGroup;
  label: string;
  weeklyRemainingPercent: number | null;
  weeklyResetAt?: string;
  fiveHourRemainingPercent: number | null;
  fiveHourResetAt?: string;
  fiveHourDisabled?: boolean;
  exhausted: boolean;
}

export interface LiveUsageSnapshot {
  fetchedAt: string;
  source: "agy-cli" | "cache" | "unavailable";
  buckets: QuotaBucket[];
}

export interface ModelCacheSnapshot {
  schemaVersion: number;
  fetchedAt: string;
  source: CatalogSource;
  models: ModelSpec[];
}

export interface PluginUpdateStatus {
  currentVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  checkedAt: string;
  releaseUrl: string;
  error?: string;
}

export interface DimensionWeights {
  complexity: number;
  reasoning: number;
  coding: number;
  context: number;
}

export interface TierThresholds {
  balanced: number;
  frontier: number;
  deep: number;
}

export interface FallbackPolicy {
  enabled: boolean;
  maxRetriesPerModel: number;
  baseDelayMs: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
  chains: Record<GeminiModelId, GeminiModelId[]>;
}

export interface DeclarativeRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  match: {
    pattern?: string;
    category?: RouteCategory;
    minContextTokens?: number;
    maxContextTokens?: number;
    minWords?: number;
    maxWords?: number;
  };
  action: {
    model?: GeminiModelId;
    tier?: RoutingTier;
    thinkingLevel?: ThinkingLevel;
  };
  reason?: string;
}

export interface BudgetConfig {
  enabled: boolean;
  dailyLimitUsd: number;
  monthlyLimitUsd: number;
  softLimitRatio: number;
  hardAction: "downgrade" | "block";
}

export interface BudgetLedger {
  schemaVersion: number;
  dailyDate: string;
  dailySpendUsd: number;
  dailyTokens: number;
  monthlyKey: string;
  monthlySpendUsd: number;
  monthlyTokens: number;
  updatedAt: string;
}

export interface HysteresisConfig {
  enabled: boolean;
  scoreMargin: number;
  stickyTurns: number;
  shortFollowUpMaxWords: number;
  sessionTtlMs: number;
}

export interface SessionMomentumEntry {
  lastTier: RoutingTier;
  lastModel: GeminiModelId;
  lastScore: number;
  stickyRemaining: number;
  updatedAt: string;
}

export interface RouterPreferences {
  schemaVersion?: number;
  preset: RoutingPreset;
  weights: DimensionWeights;
  thresholds: TierThresholds;
  freeTierOnly: boolean;
  allowedModels: GeminiModelId[];
  blockedModels: GeminiModelId[];
  allowFallbackOnOverride: boolean;
  hookAutoInject: boolean;
  showRoutingBadge: boolean;
  badgeStyle?: RoutingBadgeStyle;
  classifierMode: ClassifierMode;
  fallback: FallbackPolicy;
  hysteresis?: HysteresisConfig;
  rules?: DeclarativeRule[];
  categoryRoutes?: Partial<Record<RouteCategory, GeminiModelId>>;
  longContextThreshold?: number;
  customRouterPath?: string;
  budget?: BudgetConfig;
  redactPromptPreviews?: boolean;
  catalogSource?: CatalogSource;
  autoSyncModels?: boolean;
  quotaAwareRouting?: boolean;
  lowQuotaThresholdPercent?: number;
  autoCheckUpdates?: boolean;
}

export interface OverrideRule {
  model?: GeminiModelId;
  tier?: RoutingTier;
  thinkingLevel?: ThinkingLevel;
  updatedAt: string;
  expiresAt?: string;
  reason?: string;
}

export interface OverrideStoreData {
  schemaVersion?: number;
  global?: OverrideRule | null;
  sessions: Record<string, OverrideRule>;
}

export interface DimensionBreakdown {
  complexity: number;
  reasoning: number;
  coding: number;
  context: number;
}

export interface SignalMatch {
  dimension: keyof DimensionBreakdown;
  label: string;
  impact: number;
}

export interface PromptAnalysisInput {
  prompt: string;
  contextTokens?: number;
  transcriptBytes?: number;
  transcriptContextTokens?: number;
  recentContextText?: string;
  attachedFiles?: number;
  sessionId?: string;
  explicitOverride?: {
    model?: string;
    tier?: string;
    thinkingLevel?: ThinkingLevel;
  };
}

export interface ParsedInlineOverride {
  cleanedPrompt: string;
  forceAuto: boolean;
  model?: GeminiModelId;
  tier?: RoutingTier;
  thinkingLevel?: ThinkingLevel;
  rawDirectives: string[];
  substitutionNotice?: string;
}

export interface CostEstimate {
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  selectedModelCostUsd: number;
  baselineCarbonCostUsd: number;
  savingsUsd: number;
  savingsPercent: number;
  implicitCacheEligible?: boolean;
  estimatedCachedCostUsd?: number;
}

export interface ClassificationResult {
  promptPreview: string;
  cleanedPrompt: string;
  estimatedPromptTokens: number;
  totalContextTokens: number;
  dimensions: DimensionBreakdown;
  weightedScore: number;
  peakEscalationReason?: string;
  signals: SignalMatch[];
  tier: RoutingTier;
  selectedModel: GeminiModelId;
  selectedModelDisplay: string;
  antigravityTier: AntigravityModelTier;
  subagentTarget: "router-fast" | "router-balanced" | "router-reasoning";
  thinkingLevel: ThinkingLevel;
  confidence: number;
  classifierUsed: "local" | "hybrid-decision-1";
  overrideApplied: boolean;
  overrideSource: OverrideSource;
  substitutionNotice?: string;
  fallbackChain: GeminiModelId[];
  rationale: string;
  costEstimate: CostEstimate;
  timestamp: string;
  matchedRuleId?: string;
  routeCategory?: RouteCategory;
  hysteresisApplied?: boolean;
  budgetAction?: "none" | "soft_downgrade" | "hard_downgrade" | "blocked";
  warnings?: string[];
  hybridFailureReason?: string;
  agyVariantId?: string;
  quotaStatusNote?: string;
}

export type CircuitState = "closed" | "open" | "half-open";

export interface ModelCircuitRecord {
  state: CircuitState;
  consecutiveFailures: number;
  lastFailureAt?: string;
  lastError?: string;
  openedAt?: string;
  cooldownUntil?: string;
  halfOpenProbeUntil?: string;
  totalSuccesses: number;
  totalFailures: number;
}

export type CircuitStoreData = Record<KnownGeminiModelId, ModelCircuitRecord> &
  Record<string, ModelCircuitRecord>;

export interface ExecutionAttempt {
  model: GeminiModelId;
  attemptNumber: number;
  status: "success" | "failed" | "skipped";
  durationMs: number;
  error?: string;
  errorType?: string;
  simulated?: boolean;
}

export interface RouteExecutionResult {
  classification: ClassificationResult;
  executedModel: GeminiModelId;
  executedThinkingLevel?: ThinkingLevel;
  fallbackTriggered: boolean;
  dryRun: boolean;
  attempts: ExecutionAttempt[];
  outputText: string;
  interactionId?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  actualCostUsd?: number;
  totalDurationMs: number;
}

export interface TelemetryEntry {
  id: string;
  timestamp: string;
  sessionId?: string;
  promptPreview: string;
  selectedModel: GeminiModelId;
  executedModel: GeminiModelId;
  tier: RoutingTier;
  thinkingLevel: ThinkingLevel;
  weightedScore: number;
  dimensions: DimensionBreakdown;
  overrideApplied: boolean;
  overrideSource: OverrideSource;
  fallbackTriggered: boolean;
  savingsPercent: number;
  savingsUsd: number;
  totalContextTokens: number;
  source: "hook" | "mcp_classify" | "mcp_execute" | "ui" | "proxy";
  status?: "success" | "failed";
  actualCostUsd?: number;
  routeCategory?: RouteCategory;
  budgetAction?: string;
}

export interface RoutingAnalyticsSummary {
  totalRouted: number;
  averageScore: number;
  averageContextTokens: number;
  fallbackRatePercent: number;
  overrideRatePercent: number;
  totalEstimatedSavingsUsd: number;
  averageSavingsPercent: number;
  modelDistribution: Record<GeminiModelId, number>;
  tierDistribution: Record<RoutingTier, number>;
  recentDecisions: TelemetryEntry[];
}
