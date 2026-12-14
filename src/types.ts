export type GeminiModelId =
  | "gemini-3.5-flash-lite"
  | "gemini-3.1-flash-lite"
  | "gemini-4-hydrogen"
  | "gemini-4-argon"
  | "gemini-4-neon"
  | "gemini-4-carbon";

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

export interface RouterPreferences {
  preset: RoutingPreset;
  weights: DimensionWeights;
  thresholds: TierThresholds;
  freeTierOnly: boolean;
  allowedModels: GeminiModelId[];
  blockedModels: GeminiModelId[];
  allowFallbackOnOverride: boolean;
  hookAutoInject: boolean;
  showRoutingBadge: boolean;
  classifierMode: ClassifierMode;
  fallback: FallbackPolicy;
}

export interface OverrideRule {
  model?: GeminiModelId;
  tier?: RoutingTier;
  thinkingLevel?: ThinkingLevel;
  updatedAt: string;
  reason?: string;
}

export interface OverrideStoreData {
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
}

export type CircuitState = "closed" | "open" | "half-open";

export interface ModelCircuitRecord {
  state: CircuitState;
  consecutiveFailures: number;
  lastFailureAt?: string;
  lastError?: string;
  openedAt?: string;
  cooldownUntil?: string;
  totalSuccesses: number;
  totalFailures: number;
}

export type CircuitStoreData = Record<GeminiModelId, ModelCircuitRecord>;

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
  source: "hook" | "mcp_classify" | "mcp_execute" | "ui";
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
