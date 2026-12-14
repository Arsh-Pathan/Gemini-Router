import type {
  CircuitStoreData,
  ClassificationResult,
  ExecutionAttempt,
  GeminiModelId,
  RouteExecutionResult,
  RouterPreferences,
  SimulatedErrorType,
} from "../types.js";
import {
  canAttemptModel,
  recordModelFailure,
  recordModelSuccess,
} from "./circuit-breaker.js";
import {
  classifyApiError,
  type ModelExecutorFn,
} from "./executor.js";
import { clampThinkingLevelForModel } from "../catalog/models.js";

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
  } = options;

  let circuitStore = { ...options.circuitStore };
  const startedAt = Date.now();
  const attempts: ExecutionAttempt[] = [];

  const candidateModels: GeminiModelId[] = [
    classification.selectedModel,
    ...classification.fallbackChain,
  ];

  // Determine which models to simulate failure on (if simulateError is set without explicit list, fail ONLY primary model so cascade proves recovery!)
  const effectiveFailModels: GeminiModelId[] | undefined = simulateError
    ? simulateFailModels && simulateFailModels.length > 0
      ? simulateFailModels
      : [classification.selectedModel]
    : undefined;

  let eligibleQueue = candidateModels.filter((m) => canAttemptModel(circuitStore, m));
  const skippedModels = candidateModels.filter((m) => !eligibleQueue.includes(m));

  for (const skipped of skippedModels) {
    attempts.push({
      model: skipped,
      attemptNumber: 0,
      status: "skipped",
      durationMs: 0,
      error: "Circuit breaker open (in cooldown)",
      errorType: "circuit_open",
    });
  }

  // Last-resort safety net: if every candidate's circuit is open, try the final fallback anyway
  if (eligibleQueue.length === 0 && candidateModels.length > 0) {
    const lastResort = candidateModels[candidateModels.length - 1]!;
    eligibleQueue = [lastResort];
  }

  let finalOutput = "";
  let executedModel: GeminiModelId = classification.selectedModel;
  let interactionId: string | undefined;
  let usage: RouteExecutionResult["usage"];
  let succeeded = false;

  for (const model of eligibleQueue) {
    const maxRetries = prefs.fallback.enabled
      ? prefs.fallback.maxRetriesPerModel
      : 0;
    const thinkingLevel = clampThinkingLevelForModel(
      model,
      classification.thinkingLevel
    );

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
        interactionId = response.interactionId;
        usage = response.usage;
        succeeded = true;
        break;
      } catch (err) {
        const classified = classifyApiError(err);
        const simulated = Boolean(
          err && typeof err === "object" && "simulated" in err && (err as { simulated?: boolean }).simulated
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

        // Do not trip persistent circuit breaker for simulated chaos tests unless explicitly desired — actually recording simulated failures in normal mode? Better: keep real circuit state clean during simulated fault drills if dryRun, OR record on a transient copy?
        // If someone runs a simulation in the UI or tests, returning the updatedCircuitStore lets tests verify circuit breaker behavior when simulateError is used. Let's record failures normally!
        circuitStore = recordModelFailure(circuitStore, model, classified.message, {
          failureThreshold: prefs.fallback.circuitFailureThreshold,
          cooldownMs: prefs.fallback.circuitCooldownMs,
        });

        const canRetrySameModel =
          classified.retryable && attempt <= maxRetries;
        if (canRetrySameModel) {
          const delay = prefs.fallback.baseDelayMs * Math.pow(2, attempt - 1);
          await sleepFn(delay);
          continue;
        }
        break;
      }
    }

    if (succeeded) break;
  }

  if (!succeeded) {
    const lastErr =
      attempts[attempts.length - 1]?.error ?? "All candidate Gemini models failed";
    throw new Error(`Gemini Router execution failed across all fallbacks: ${lastErr}`);
  }

  return {
    result: {
      classification,
      executedModel,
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
