import { ALL_MODEL_IDS } from "../catalog/models.js";
import type {
  CircuitState,
  CircuitStoreData,
  GeminiModelId,
  ModelCircuitRecord,
} from "../types.js";
import { redactSecrets } from "../utils/logger.js";

function toEpochMs(now: number | Date): number {
  return now instanceof Date ? now.getTime() : now;
}

function createDefaultRecord(): ModelCircuitRecord {
  return {
    state: "closed",
    consecutiveFailures: 0,
    totalSuccesses: 0,
    totalFailures: 0,
  };
}

export function createInitialCircuitStore(
  modelIds: string[] = ALL_MODEL_IDS
): CircuitStoreData {
  const store = {} as CircuitStoreData;
  for (const id of modelIds) {
    store[id] = createDefaultRecord();
  }
  return store;
}

export function getEffectiveCircuitState(
  record: ModelCircuitRecord,
  now: number | Date = Date.now()
): CircuitState {
  if (record.state !== "open") {
    return record.state;
  }
  const nowMs = toEpochMs(now);
  if (record.cooldownUntil) {
    const cooldownTime = Date.parse(record.cooldownUntil);
    if (Number.isFinite(cooldownTime) && nowMs >= cooldownTime) {
      return "half-open";
    }
  }
  return "open";
}

function hasActiveHalfOpenLease(
  record: ModelCircuitRecord,
  nowMs: number
): boolean {
  if (!record.halfOpenProbeUntil) return false;
  const leaseUntil = Date.parse(record.halfOpenProbeUntil);
  return Number.isFinite(leaseUntil) && nowMs < leaseUntil;
}

export function canAttemptModel(
  store: CircuitStoreData,
  modelId: GeminiModelId,
  now: number | Date = Date.now()
): boolean {
  const record = store[modelId];
  if (!record) return true;
  const nowMs = toEpochMs(now);
  const effective = getEffectiveCircuitState(record, nowMs);
  if (effective === "closed") {
    return true;
  }
  if (effective === "half-open") {
    return !hasActiveHalfOpenLease(record, nowMs);
  }
  return false;
}

export function tryAcquireHalfOpenLease(
  store: CircuitStoreData,
  model: GeminiModelId,
  leaseMs = 30_000,
  now: number | Date = new Date()
): { acquired: boolean; store: CircuitStoreData } {
  const nowMs = toEpochMs(now);
  const prev = store[model] ?? createDefaultRecord();
  const effective = getEffectiveCircuitState(prev, nowMs);

  if (effective === "open") {
    return { acquired: false, store };
  }
  if (effective === "closed") {
    return { acquired: true, store };
  }
  if (hasActiveHalfOpenLease(prev, nowMs)) {
    return { acquired: false, store };
  }

  return {
    acquired: true,
    store: {
      ...store,
      [model]: {
        ...prev,
        state: "half-open",
        halfOpenProbeUntil: new Date(nowMs + Math.max(100, leaseMs)).toISOString(),
      },
    },
  };
}

export function releaseHalfOpenLease(
  store: CircuitStoreData,
  model: GeminiModelId
): CircuitStoreData {
  const prev = store[model];
  if (!prev || !prev.halfOpenProbeUntil) {
    return store;
  }
  return {
    ...store,
    [model]: {
      ...prev,
      halfOpenProbeUntil: undefined,
    },
  };
}

export function projectEffectiveCircuitStore(
  store: CircuitStoreData,
  now: number | Date = new Date(),
  modelIds?: string[]
): CircuitStoreData {
  const nowMs = toEpochMs(now);
  const projected = {} as CircuitStoreData;
  const ids =
    modelIds && modelIds.length > 0
      ? modelIds
      : Object.keys(store).length > 0
        ? Object.keys(store)
        : ALL_MODEL_IDS;
  for (const id of ids) {
    const rec = store[id] ?? createDefaultRecord();
    projected[id] = {
      ...rec,
      state: getEffectiveCircuitState(rec, nowMs),
    };
  }
  return projected;
}

export function recordModelSuccess(
  store: CircuitStoreData,
  modelId: GeminiModelId
): CircuitStoreData {
  const prev = store[modelId] ?? createDefaultRecord();
  return {
    ...store,
    [modelId]: {
      ...prev,
      state: "closed",
      consecutiveFailures: 0,
      openedAt: undefined,
      cooldownUntil: undefined,
      halfOpenProbeUntil: undefined,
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
  const prev = store[modelId] ?? createDefaultRecord();
  const effState = getEffectiveCircuitState(prev, now);

  const consecutiveFailures = prev.consecutiveFailures + 1;
  const shouldOpen =
    effState === "half-open" ||
    consecutiveFailures >= options.failureThreshold;

  return {
    ...store,
    [modelId]: {
      ...prev,
      state: shouldOpen ? "open" : "closed",
      consecutiveFailures,
      lastFailureAt: new Date(now).toISOString(),
      lastError: redactSecrets(errorMessage),
      openedAt: shouldOpen ? new Date(now).toISOString() : prev.openedAt,
      cooldownUntil: shouldOpen
        ? new Date(now + options.cooldownMs).toISOString()
        : prev.cooldownUntil,
      halfOpenProbeUntil: undefined,
      totalFailures: prev.totalFailures + 1,
    },
  };
}
