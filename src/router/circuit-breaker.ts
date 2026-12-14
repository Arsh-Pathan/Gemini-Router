import { ALL_MODEL_IDS } from "../catalog/models.js";
import type {
  CircuitState,
  CircuitStoreData,
  GeminiModelId,
  ModelCircuitRecord,
} from "../types.js";

export function createInitialCircuitStore(): CircuitStoreData {
  const store = {} as CircuitStoreData;
  for (const id of ALL_MODEL_IDS) {
    store[id] = {
      state: "closed",
      consecutiveFailures: 0,
      totalSuccesses: 0,
      totalFailures: 0,
    };
  }
  return store;
}

export function getEffectiveCircuitState(
  record: ModelCircuitRecord,
  now = Date.now()
): CircuitState {
  if (record.state !== "open") {
    return record.state;
  }
  if (record.cooldownUntil) {
    const cooldownTime = Date.parse(record.cooldownUntil);
    if (Number.isFinite(cooldownTime) && now >= cooldownTime) {
      return "half-open";
    }
  }
  return "open";
}

export function canAttemptModel(
  store: CircuitStoreData,
  modelId: GeminiModelId,
  now = Date.now()
): boolean {
  const record = store[modelId];
  if (!record) return true;
  const effective = getEffectiveCircuitState(record, now);
  return effective === "closed" || effective === "half-open";
}

export function recordModelSuccess(
  store: CircuitStoreData,
  modelId: GeminiModelId
): CircuitStoreData {
  const prev = store[modelId] ?? {
    state: "closed",
    consecutiveFailures: 0,
    totalSuccesses: 0,
    totalFailures: 0,
  };
  return {
    ...store,
    [modelId]: {
      ...prev,
      state: "closed",
      consecutiveFailures: 0,
      openedAt: undefined,
      cooldownUntil: undefined,
      totalSuccesses: prev.totalSuccesses + 1,
    },
  };
}

export function recordModelFailure(
  store: CircuitStoreData,
  modelId: GeminiModelId,
  errorMessage: string,
  options: { failureThreshold: number; cooldownMs: number; now?: number }
): CircuitStoreData {
  const now = options.now ?? Date.now();
  const prev = store[modelId] ?? {
    state: "closed",
    consecutiveFailures: 0,
    totalSuccesses: 0,
    totalFailures: 0,
  };

  const consecutiveFailures = prev.consecutiveFailures + 1;
  const shouldOpen =
    prev.state === "half-open" ||
    consecutiveFailures >= options.failureThreshold;

  return {
    ...store,
    [modelId]: {
      ...prev,
      state: shouldOpen ? "open" : "closed",
      consecutiveFailures,
      lastFailureAt: new Date(now).toISOString(),
      lastError: errorMessage,
      openedAt: shouldOpen ? new Date(now).toISOString() : prev.openedAt,
      cooldownUntil: shouldOpen
        ? new Date(now + options.cooldownMs).toISOString()
        : prev.cooldownUntil,
      totalFailures: prev.totalFailures + 1,
    },
  };
}
