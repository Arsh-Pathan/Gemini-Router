import { clampThinkingLevelForModel, getModelSpec } from "../catalog/models.js";
import type {
  CircuitStoreData,
  ClassificationResult,
  ExecutionAttempt,
  GeminiModelId,
  RouteExecutionResult,
  RouterPreferences,
  SimulatedErrorType,
  ThinkingLevel,
} from "../types.js";
import {
  canAttemptModel,
  getEffectiveCircuitState,
  recordModelFailure,
  recordModelSuccess,
  releaseHalfOpenLease,
  tryAcquireHalfOpenLease,
} from "./circuit-breaker.js";
import {
  classifyApiError,
  type ClassifiedApiError,
  type ModelExecutorFn,
} from "./executor.js";

export class FallbackExhaustedError extends Error {
  readonly updatedCircuitStore: CircuitStoreData;
  readonly attempts: ExecutionAttempt[];
  readonly totalDurationMs: number;

  constructor(
    message: string,
    details: {
      updatedCircuitStore: CircuitStoreData;
      attempts: ExecutionAttempt[];
      totalDurationMs: number;
    }
  ) {
    super(message);
    this.name = "FallbackExhaustedError";
    this.updatedCircuitStore = details.updatedCircuitStore;
    this.attempts = details.attempts;
    this.totalDurationMs = details.totalDurationMs;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function executeWithFallback(options: {
  classification: ClassificationResult;
  prefs: RouterPreferences;
  circuitStore: CircuitStoreData;
  executor: ModelExecutorFn;
  systemInstruction?: string;
  dryRun?: boolean;
  simulateError?: SimulatedErrorType;
  simulateFailModels?: GeminiModelId[];
  sleepFn?: (ms: number) => Promise<void>;
  acquireHalfOpenLease?: (model: GeminiModelId) => boolean;
  releaseHalfOpenLease?: (model: GeminiModelId) => void;
}): Promise<{
  result: RouteExecutionResult;
  updatedCircuitStore: CircuitStoreData;
}> {
  const {
    classification,
    prefs,
    executor,
    systemInstruction,
    dryRun = false,
    simulateError,
    simulateFailModels,
    sleepFn = sleep,
    acquireHalfOpenLease,
    releaseHalfOpenLease: releaseLeaseCb,
  } = options;

  let circuitStore: CircuitStoreData = { ...options.circuitStore };
  const startedAt = Date.now();
  const attempts: ExecutionAttempt[] = [];

  const candidateModels: GeminiModelId[] = [
    classification.selectedModel,
    ...classification.fallbackChain,
  ];

  const effectiveFailModels: GeminiModelId[] | undefined = simulateError
    ? simulateFailModels && simulateFailModels.length > 0
      ? simulateFailModels
      : [classification.selectedModel]
    : undefined;

  let eligibleQueue = candidateModels.filter((m) =>
    canAttemptModel(circuitStore, m)
  );
  let usedLastResort = false;

  // Last-resort safety net: if every candidate's circuit is open, try the final fallback anyway
  if (eligibleQueue.length === 0 && candidateModels.length > 0) {
    const lastResort = candidateModels[candidateModels.length - 1]!;
    eligibleQueue = [lastResort];
    usedLastResort = true;
  }

  const eligibleSet = new Set(eligibleQueue);
  for (const candidate of candidateModels) {
    if (!eligibleSet.has(candidate)) {
      attempts.push({
        model: candidate,
        attemptNumber: 0,
        status: "skipped",
        durationMs: 0,
        error: "Circuit breaker open (in cooldown)",
        errorType: "circuit_open",
      });
    }
  }

  let finalOutput = "";
  let executedModel: GeminiModelId = classification.selectedModel;
  let executedThinkingLevel: ThinkingLevel = classification.thinkingLevel;
  let interactionId: string | undefined;
  let usage: RouteExecutionResult["usage"];
  let succeeded = false;
  let minContextWindowRequired = 0;

  for (const model of eligibleQueue) {
    const modelWindow = getModelSpec(model)?.contextWindow ?? 1_048_576;
    if (
      minContextWindowRequired > 0 &&
      modelWindow <= minContextWindowRequired
    ) {
      attempts.push({
        model,
        attemptNumber: 0,
        status: "skipped",
        durationMs: 0,
        error: `Context window (${modelWindow}) is not larger than failed model (${minContextWindowRequired})`,
        errorType: "context_window_too_small",
      });
      continue;
    }

    let acquiredHalfOpen = false;
    if (!usedLastResort && circuitStore[model]) {
      const eff = getEffectiveCircuitState(circuitStore[model]);
      if (eff === "half-open") {
        if (acquireHalfOpenLease) {
          acquiredHalfOpen = acquireHalfOpenLease(model);
          if (!acquiredHalfOpen) {
            attempts.push({
              model,
              attemptNumber: 0,
              status: "skipped",
              durationMs: 0,
              error: "Half-open probe already in flight",
              errorType: "circuit_half_open_busy",
            });
            continue;
          }
          circuitStore = tryAcquireHalfOpenLease(circuitStore, model, 30_000).store;
        } else {
          const lease = tryAcquireHalfOpenLease(circuitStore, model, 30_000);
          if (!lease.acquired) {
            attempts.push({
              model,
              attemptNumber: 0,
              status: "skipped",
              durationMs: 0,
              error: "Half-open probe already in flight",
              errorType: "circuit_half_open_busy",
            });
            continue;
          }
          acquiredHalfOpen = true;
          circuitStore = lease.store;
        }
      }
    }

    const maxRetries = prefs.fallback.enabled
      ? prefs.fallback.maxRetriesPerModel
      : 0;
    const thinkingLevel = clampThinkingLevelForModel(
      model,
      classification.thinkingLevel
    );

    let lastClassified: ClassifiedApiError | undefined;
    let modelFailed = false;

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const attemptStart = Date.now();
      try {
        const response = await executor({
          model,
          prompt: classification.cleanedPrompt,
          systemInstruction,
          thinkingLevel,
          dryRun,
          simulateError,
          simulateErrorModels: effectiveFailModels,
        });

        attempts.push({
          model,
          attemptNumber: attempt,
          status: "success",
          durationMs: Date.now() - attemptStart,
          simulated: Boolean(dryRun || simulateError),
        });

        circuitStore = recordModelSuccess(circuitStore, model);
        finalOutput = response.outputText;
        executedModel = model;
        executedThinkingLevel = response.executedThinkingLevel ?? thinkingLevel;
        interactionId = response.interactionId;
        usage = response.usage;
        succeeded = true;
        break;
      } catch (err) {
        const classified = classifyApiError(err);
        lastClassified = classified;
        modelFailed = true;
        const simulated = Boolean(
          err &&
            typeof err === "object" &&
            "simulated" in err &&
            (err as { simulated?: boolean }).simulated
        );

        attempts.push({
          model,
          attemptNumber: attempt,
          status: "failed",
          durationMs: Date.now() - attemptStart,
          error: classified.message,
          errorType: classified.code,
          simulated,
        });

        if (!classified.shouldCascade) {
          break;
        }

        const canRetrySameModel =
          classified.retryable && attempt <= maxRetries;
        if (canRetrySameModel) {
          const capMs = Math.min(
            15_000,
            prefs.fallback.baseDelayMs * Math.pow(2, attempt - 1)
          );
          const delay =
            classified.retryAfterMs !== undefined
              ? Math.min(60_000, classified.retryAfterMs)
              : Math.random() * capMs;
          await sleepFn(delay);
          continue;
        }
        break;
      }
    }

    if (succeeded) {
      break;
    }

    // Record at most 1 circuit failure per exhausted model, and only for circuit-tripping errors
    if (modelFailed && lastClassified?.shouldTripCircuit) {
      circuitStore = recordModelFailure(
        circuitStore,
        model,
        lastClassified.message,
        {
          failureThreshold: prefs.fallback.circuitFailureThreshold,
          cooldownMs: prefs.fallback.circuitCooldownMs,
        }
      );
    } else if (acquiredHalfOpen) {
      // Clear any half-open lease immediately if the probe failed with a non-tripping error
      circuitStore = releaseHalfOpenLease(circuitStore, model);
      releaseLeaseCb?.(model);
    }

    if (lastClassified && !lastClassified.shouldCascade) {
      break;
    }

    if (lastClassified?.requireLargerContext) {
      minContextWindowRequired = Math.max(
        minContextWindowRequired,
        getModelSpec(model)?.contextWindow ?? 1_048_576
      );
    }
  }

  if (!succeeded) {
    const totalDurationMs = Date.now() - startedAt;
    const lastErr =
      attempts[attempts.length - 1]?.error ??
      "All candidate Gemini models failed";
    throw new FallbackExhaustedError(
      `Gemini Router execution failed across all fallbacks: ${lastErr}`,
      {
        updatedCircuitStore: circuitStore,
        attempts,
        totalDurationMs,
      }
    );
  }

  return {
    result: {
      classification,
      executedModel,
      executedThinkingLevel,
      fallbackTriggered: executedModel !== classification.selectedModel,
      dryRun,
      attempts,
      outputText: finalOutput,
      interactionId,
      usage,
      totalDurationMs: Date.now() - startedAt,
    },
    updatedCircuitStore: circuitStore,
  };
}
