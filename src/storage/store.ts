import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { ALL_MODEL_IDS, ANTIGRAVITY_MODEL_IDS } from "../catalog/models.js";
import {
  applyBudgetSpend,
  createInitialBudgetLedger,
  rolloverBudgetLedger,
} from "../router/budget.js";
import { createInitialCircuitStore } from "../router/circuit-breaker.js";
import {
  createDefaultPreferences,
  safeParsePreferences,
} from "../router/preferences.js";
import type {
  BudgetLedger,
  CircuitStoreData,
  GeminiModelId,
  LiveUsageSnapshot,
  ModelCacheSnapshot,
  OverrideRule,
  OverrideStoreData,
  PluginUpdateStatus,
  RouterPreferences,
  RoutingAnalyticsSummary,
  RoutingTier,
  SessionMomentumEntry,
  TelemetryEntry,
} from "../types.js";
import { redactSecrets } from "../utils/logger.js";
import {
  isSafeKey,
  rejectUnexpandedEnvPath,
  sanitizeSessionId,
} from "../utils/security.js";
import {
  TRANSIENT_FS_CODES,
  atomicWriteJsonSync,
  ensurePrivateDirSync,
  renameWithRetrySync,
  safeReadJsonWithQuarantine,
  syncSleepMs,
  withFileLockSync,
} from "./lock.js";

const MAX_HISTORY_ENTRIES = 1000;
const HISTORY_COMPACT_THRESHOLD_BYTES = 512_000;
const MAX_SESSION_OVERRIDES = 200;
const MAX_SESSION_MOMENTUM = 200;
const SESSION_MOMENTUM_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const ModelIdSchema = z
  .string()
  .min(2)
  .max(80)
  .regex(/^[a-zA-Z0-9._-]+$/)
  .refine((v) => isSafeKey(v), "Unsafe model identifier");

const TierSchema = z.enum(["lite", "balanced", "frontier", "deep"]);
const ThinkingLevelSchema = z.enum(["minimal", "low", "medium", "high", "xhigh"]);
const OverrideSourceSchema = z.enum([
  "inline",
  "request",
  "session",
  "global",
  "auto",
]);

const OverrideRuleSchema = z.object({
  model: ModelIdSchema.optional(),
  tier: TierSchema.optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
  updatedAt: z.string().min(1),
  expiresAt: z.string().optional(),
  reason: z.string().optional(),
});

const CircuitRecordSchema = z.object({
  state: z.enum(["closed", "open", "half-open"]),
  consecutiveFailures: z.number().int().min(0),
  lastFailureAt: z.string().optional(),
  lastError: z.string().optional(),
  openedAt: z.string().optional(),
  cooldownUntil: z.string().optional(),
  halfOpenProbeUntil: z.string().optional(),
  totalSuccesses: z.number().int().min(0),
  totalFailures: z.number().int().min(0),
});

const BudgetLedgerSchema = z.object({
  schemaVersion: z.number().int().min(1),
  dailyDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dailySpendUsd: z.number().finite().min(0),
  dailyTokens: z.number().finite().min(0),
  monthlyKey: z.string().regex(/^\d{4}-\d{2}$/),
  monthlySpendUsd: z.number().finite().min(0),
  monthlyTokens: z.number().finite().min(0),
  updatedAt: z.string().min(1),
});

const SessionMomentumSchema = z.object({
  lastTier: TierSchema,
  lastModel: ModelIdSchema,
  lastScore: z.number().finite().min(0).max(100),
  stickyRemaining: z.number().int().min(0).max(100),
  updatedAt: z.string().min(1),
});

const HookStateEntrySchema = z.object({
  lastPromptHash: z.string(),
  updatedAt: z.string(),
});

const TelemetryEntrySchema = z.object({
  id: z.string().min(1),
  timestamp: z.string().min(1),
  sessionId: z.string().optional(),
  promptPreview: z.string(),
  selectedModel: ModelIdSchema,
  executedModel: ModelIdSchema,
  tier: TierSchema,
  thinkingLevel: ThinkingLevelSchema,
  weightedScore: z.number().finite(),
  dimensions: z.object({
    complexity: z.number().finite(),
    reasoning: z.number().finite(),
    coding: z.number().finite(),
    context: z.number().finite(),
  }),
  overrideApplied: z.boolean(),
  overrideSource: OverrideSourceSchema,
  fallbackTriggered: z.boolean(),
  savingsPercent: z.number().finite(),
  savingsUsd: z.number().finite(),
  totalContextTokens: z.number().finite().min(0),
  source: z.enum(["hook", "mcp_classify", "mcp_execute", "ui", "proxy"]),
  status: z.enum(["success", "failed"]).optional(),
  actualCostUsd: z.number().finite().min(0).optional(),
  routeCategory: z
    .enum(["default", "background", "think", "longContext", "webSearch", "code"])
    .optional(),
  budgetAction: z.string().optional(),
});

export function resolveDefaultDataDir(): string {
  const envDir = rejectUnexpandedEnvPath(process.env.PLUGIN_DATA);
  if (envDir) {
    return envDir;
  }
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "gemini-router");
}

function isRuleExpired(rule: OverrideRule, nowMs: number): boolean {
  if (!rule.expiresAt) return false;
  const exp = Date.parse(rule.expiresAt);
  return Number.isFinite(exp) && exp <= nowMs;
}

function sanitizeOverridesData(raw: unknown, nowMs = Date.now()): OverrideStoreData {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { schemaVersion: 2, global: null, sessions: {} };
  }

  const obj = raw as Record<string, unknown>;
  let globalRule: OverrideRule | null = null;
  if (obj.global && typeof obj.global === "object") {
    const parsedGlobal = OverrideRuleSchema.safeParse(obj.global);
    if (parsedGlobal.success && !isRuleExpired(parsedGlobal.data, nowMs)) {
      globalRule = parsedGlobal.data;
    }
  }

  const validSessions: Array<[string, OverrideRule]> = [];
  if (obj.sessions && typeof obj.sessions === "object" && !Array.isArray(obj.sessions)) {
    for (const [sid, rawRule] of Object.entries(
      obj.sessions as Record<string, unknown>
    )) {
      if (!isSafeKey(sid)) continue;
      const safeSid = sanitizeSessionId(sid);
      if (!safeSid) continue;
      const parsed = OverrideRuleSchema.safeParse(rawRule);
      if (parsed.success && !isRuleExpired(parsed.data, nowMs)) {
        validSessions.push([safeSid, parsed.data]);
      }
    }
  }

  // Keep the 200 most recently updated sessions
  validSessions.sort((a, b) => {
    const ta = Date.parse(a[1].updatedAt) || 0;
    const tb = Date.parse(b[1].updatedAt) || 0;
    return tb - ta;
  });

  const sessions: Record<string, OverrideRule> = {};
  for (const [sid, rule] of validSessions.slice(0, MAX_SESSION_OVERRIDES)) {
    sessions[sid] = rule;
  }

  return {
    schemaVersion: 2,
    global: globalRule,
    sessions,
  };
}

function sanitizeCircuitStoreData(
  raw: unknown,
  modelIds: string[] = ALL_MODEL_IDS
): CircuitStoreData {
  const initial = createInitialCircuitStore(modelIds);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return initial;
  }

  const rawObj = raw as Record<string, unknown>;
  const keys = new Set([...modelIds, ...Object.keys(rawObj)]);
  for (const id of keys) {
    if (!isSafeKey(id)) continue;
    const candidate = rawObj[id];
    if (!candidate || typeof candidate !== "object") continue;
    const parsed = CircuitRecordSchema.safeParse(candidate);
    if (parsed.success) {
      initial[id] = parsed.data;
    }
  }
  return initial;
}

function sanitizeSessionMomentumMap(
  raw: unknown,
  nowMs = Date.now()
): Record<string, SessionMomentumEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }

  const entries: Array<[string, SessionMomentumEntry]> = [];
  for (const [sid, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeKey(sid)) continue;
    const safeSid = sanitizeSessionId(sid);
    if (!safeSid) continue;
    const parsed = SessionMomentumSchema.safeParse(val);
    if (!parsed.success) continue;
    const updatedMs = Date.parse(parsed.data.updatedAt);
    if (Number.isFinite(updatedMs) && nowMs - updatedMs > SESSION_MOMENTUM_MAX_AGE_MS) {
      continue;
    }
    entries.push([safeSid, parsed.data]);
  }

  entries.sort((a, b) => {
    const ta = Date.parse(a[1].updatedAt) || 0;
    const tb = Date.parse(b[1].updatedAt) || 0;
    return tb - ta;
  });

  const out: Record<string, SessionMomentumEntry> = {};
  for (const [sid, entry] of entries.slice(0, MAX_SESSION_MOMENTUM)) {
    out[sid] = entry;
  }
  return out;
}

function parseValidTelemetryLines(content: string): TelemetryEntry[] {
  const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const items: TelemetryEntry[] = [];
  for (const line of lines) {
    try {
      const raw = JSON.parse(line) as unknown;
      const parsed = TelemetryEntrySchema.safeParse(raw);
      if (parsed.success) {
        items.push(parsed.data as TelemetryEntry);
      }
    } catch {
      // Skip malformed line without breaking telemetry
    }
  }
  return items;
}

export class RouterStore {
  readonly dataDir: string;
  readonly configPath: string;
  readonly overridesPath: string;
  readonly circuitPath: string;
  readonly historyPath: string;
  readonly hookStatePath: string;
  readonly budgetPath: string;
  readonly sessionStatePath: string;
  readonly modelCachePath: string;
  readonly usageCachePath: string;
  readonly updateCachePath: string;

  constructor(dataDir = resolveDefaultDataDir()) {
    this.dataDir = dataDir;
    ensurePrivateDirSync(this.dataDir);
    this.configPath = path.join(this.dataDir, "config.json");
    this.overridesPath = path.join(this.dataDir, "overrides.json");
    this.circuitPath = path.join(this.dataDir, "circuit-state.json");
    this.historyPath = path.join(this.dataDir, "history.jsonl");
    this.hookStatePath = path.join(this.dataDir, "hook-state.json");
    this.budgetPath = path.join(this.dataDir, "budget.json");
    this.sessionStatePath = path.join(this.dataDir, "session-state.json");
    this.modelCachePath = path.join(this.dataDir, "models-cache.json");
    this.usageCachePath = path.join(this.dataDir, "usage-cache.json");
    this.updateCachePath = path.join(this.dataDir, "update-cache.json");
  }

  getPreferences(): RouterPreferences {
    return withFileLockSync(this.configPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.configPath);
      if (res.status === "missing") {
        const defaults = createDefaultPreferences("balanced");
        atomicWriteJsonSync(this.configPath, defaults);
        return defaults;
      }
      if (res.status === "corrupt") {
        // Preserve the quarantined .corrupt.* file; return safe defaults without overwriting
        return createDefaultPreferences("balanced");
      }

      const raw = res.data;
      const isV1 =
        raw !== null &&
        typeof raw === "object" &&
        !Array.isArray(raw) &&
        (!("schemaVersion" in raw) ||
          (raw as { schemaVersion?: unknown }).schemaVersion === 1);

      const parsed = safeParsePreferences(raw);
      if (isV1) {
        atomicWriteJsonSync(this.configPath, parsed);
      }
      return parsed;
    });
  }

  savePreferences(prefs: RouterPreferences): RouterPreferences {
    return withFileLockSync(this.configPath, () => {
      const validated = safeParsePreferences(prefs);
      atomicWriteJsonSync(this.configPath, validated);
      return validated;
    });
  }

  updatePreferencesAtomic(
    updater: (current: RouterPreferences) => RouterPreferences
  ): RouterPreferences {
    return withFileLockSync(this.configPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.configPath);
      const current =
        res.status === "ok"
          ? safeParsePreferences(res.data)
          : createDefaultPreferences("balanced");
      const next = safeParsePreferences(updater(current));
      atomicWriteJsonSync(this.configPath, next);
      return next;
    });
  }

  getOverrides(): OverrideStoreData {
    const res = safeReadJsonWithQuarantine<unknown>(this.overridesPath);
    if (res.status !== "ok") {
      return { schemaVersion: 2, global: null, sessions: {} };
    }
    return sanitizeOverridesData(res.data);
  }

  saveOverrides(data: OverrideStoreData): OverrideStoreData {
    return withFileLockSync(this.overridesPath, () => {
      const sanitized = sanitizeOverridesData(data);
      atomicWriteJsonSync(this.overridesPath, sanitized);
      return sanitized;
    });
  }

  updateOverridesAtomic(
    updater: (current: OverrideStoreData) => OverrideStoreData
  ): OverrideStoreData {
    return withFileLockSync(this.overridesPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.overridesPath);
      const current =
        res.status === "ok"
          ? sanitizeOverridesData(res.data)
          : { schemaVersion: 2, global: null, sessions: {} };
      const next = sanitizeOverridesData(updater(current));
      atomicWriteJsonSync(this.overridesPath, next);
      return next;
    });
  }

  getCircuitStore(modelIds?: string[]): CircuitStoreData {
    const res = safeReadJsonWithQuarantine<unknown>(this.circuitPath);
    if (res.status !== "ok") {
      return createInitialCircuitStore(modelIds);
    }
    return sanitizeCircuitStoreData(res.data, modelIds);
  }

  saveCircuitStore(store: CircuitStoreData): CircuitStoreData {
    return withFileLockSync(this.circuitPath, () => {
      const sanitized = sanitizeCircuitStoreData(store);
      atomicWriteJsonSync(this.circuitPath, sanitized);
      return sanitized;
    });
  }

  updateCircuitStoreAtomic(
    updater: (current: CircuitStoreData) => CircuitStoreData
  ): CircuitStoreData {
    return withFileLockSync(this.circuitPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.circuitPath);
      const current =
        res.status === "ok"
          ? sanitizeCircuitStoreData(res.data)
          : createInitialCircuitStore();
      const next = sanitizeCircuitStoreData(updater(current));
      atomicWriteJsonSync(this.circuitPath, next);
      return next;
    });
  }

  appendTelemetry(entry: TelemetryEntry): void {
    const sanitizedEntry: TelemetryEntry = {
      ...entry,
      promptPreview: redactSecrets(entry.promptPreview),
    };

    withFileLockSync(this.historyPath, () => {
      ensurePrivateDirSync(this.dataDir);
      fs.appendFileSync(
        this.historyPath,
        `${JSON.stringify(sanitizedEntry)}\n`,
        { encoding: "utf8", mode: 0o600 }
      );

      let fileSize = 0;
      try {
        fileSize = fs.statSync(this.historyPath).size;
      } catch {
        fileSize = 0;
      }

      if (fileSize > HISTORY_COMPACT_THRESHOLD_BYTES) {
        const raw = fs.readFileSync(this.historyPath, "utf8");
        const valid = parseValidTelemetryLines(raw);
        const trimmed = valid.slice(Math.max(0, valid.length - MAX_HISTORY_ENTRIES));
        const content =
          trimmed.length > 0
            ? trimmed.map((e) => JSON.stringify(e)).join("\n") + "\n"
            : "";
        const tempPath = `${this.historyPath}.${process.pid}.${crypto
          .randomBytes(6)
          .toString("hex")}.tmp`;
        try {
          fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
          renameWithRetrySync(tempPath, this.historyPath);
        } finally {
          try {
            fs.unlinkSync(tempPath);
          } catch {
            // Ignore cleanup ENOENT
          }
        }
      }
    });
  }

  readHistory(limit = 200): TelemetryEntry[] {
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        if (!fs.existsSync(this.historyPath)) return [];
        const content = fs.readFileSync(this.historyPath, "utf8");
        const valid = parseValidTelemetryLines(content);
        return valid.slice(Math.max(0, valid.length - limit));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code && TRANSIENT_FS_CODES.has(code) && attempt < 4) {
          syncSleepMs(8 * attempt);
          continue;
        }
        return [];
      }
    }
    return [];
  }

  clearHistory(): void {
    withFileLockSync(this.historyPath, () => {
      try {
        fs.unlinkSync(this.historyPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code !== "ENOENT") {
          throw err;
        }
      }
    });
  }

  getAnalytics(
    recentLimit = 25,
    activeModelIds: string[] = ANTIGRAVITY_MODEL_IDS
  ): RoutingAnalyticsSummary {
    const entries = this.readHistory(MAX_HISTORY_ENTRIES);
    const modelDistribution: Record<GeminiModelId, number> = {};
    for (const id of activeModelIds) {
      if (isSafeKey(id)) {
        modelDistribution[id] = 0;
      }
    }
    const tierDistribution: Record<RoutingTier, number> = {
      lite: 0,
      balanced: 0,
      frontier: 0,
      deep: 0,
    };

    if (entries.length === 0) {
      return {
        totalRouted: 0,
        averageScore: 0,
        averageContextTokens: 0,
        fallbackRatePercent: 0,
        overrideRatePercent: 0,
        totalEstimatedSavingsUsd: 0,
        averageSavingsPercent: 0,
        modelDistribution,
        tierDistribution,
        recentDecisions: [],
      };
    }

    let scoreSum = 0;
    let contextSum = 0;
    let fallbackCount = 0;
    let overrideCount = 0;
    let savingsUsdSum = 0;
    let savingsPctSum = 0;

    for (const entry of entries) {
      scoreSum += Number.isFinite(entry.weightedScore) ? entry.weightedScore : 0;
      contextSum += Number.isFinite(entry.totalContextTokens)
        ? entry.totalContextTokens
        : 0;
      if (entry.fallbackTriggered) fallbackCount += 1;
      if (entry.overrideApplied) overrideCount += 1;
      savingsUsdSum += Number.isFinite(entry.savingsUsd) ? entry.savingsUsd : 0;
      savingsPctSum += Number.isFinite(entry.savingsPercent)
        ? entry.savingsPercent
        : 0;
      if (isSafeKey(entry.executedModel)) {
        modelDistribution[entry.executedModel] =
          (modelDistribution[entry.executedModel] ?? 0) + 1;
      }
      if (entry.tier in tierDistribution) {
        tierDistribution[entry.tier] += 1;
      }
    }

    const n = entries.length;
    return {
      totalRouted: n,
      averageScore: Math.round((scoreSum / n) * 10) / 10,
      averageContextTokens: Math.round(contextSum / n),
      fallbackRatePercent: Math.round((fallbackCount / n) * 1000) / 10,
      overrideRatePercent: Math.round((overrideCount / n) * 1000) / 10,
      totalEstimatedSavingsUsd: Number(savingsUsdSum.toFixed(6)),
      averageSavingsPercent: Math.round((savingsPctSum / n) * 10) / 10,
      modelDistribution,
      tierDistribution,
      recentDecisions: entries.slice(-recentLimit).reverse(),
    };
  }

  getHookState(): Record<string, { lastPromptHash: string; updatedAt: string }> {
    const res = safeReadJsonWithQuarantine<unknown>(this.hookStatePath);
    if (res.status !== "ok" || !res.data || typeof res.data !== "object" || Array.isArray(res.data)) {
      return {};
    }
    const out: Record<string, { lastPromptHash: string; updatedAt: string }> = {};
    for (const [k, v] of Object.entries(res.data as Record<string, unknown>)) {
      if (!isSafeKey(k)) continue;
      const parsed = HookStateEntrySchema.safeParse(v);
      if (parsed.success) {
        out[k] = parsed.data;
      }
    }
    return out;
  }

  saveHookState(
    state: Record<string, { lastPromptHash: string; updatedAt: string }>
  ): void {
    withFileLockSync(this.hookStatePath, () => {
      const validEntries: Array<[string, { lastPromptHash: string; updatedAt: string }]> = [];
      for (const [k, v] of Object.entries(state)) {
        if (!isSafeKey(k)) continue;
        const parsed = HookStateEntrySchema.safeParse(v);
        if (parsed.success) {
          validEntries.push([k, parsed.data]);
        }
      }
      const trimmed = validEntries.slice(-100);
      atomicWriteJsonSync(this.hookStatePath, Object.fromEntries(trimmed));
    });
  }

  updateHookStateAtomic(
    updater: (
      current: Record<string, { lastPromptHash: string; updatedAt: string }>
    ) => Record<string, { lastPromptHash: string; updatedAt: string }>
  ): Record<string, { lastPromptHash: string; updatedAt: string }> {
    return withFileLockSync(this.hookStatePath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.hookStatePath);
      const current: Record<string, { lastPromptHash: string; updatedAt: string }> = {};
      if (
        res.status === "ok" &&
        res.data &&
        typeof res.data === "object" &&
        !Array.isArray(res.data)
      ) {
        for (const [k, v] of Object.entries(res.data as Record<string, unknown>)) {
          if (!isSafeKey(k)) continue;
          const parsed = HookStateEntrySchema.safeParse(v);
          if (parsed.success) {
            current[k] = parsed.data;
          }
        }
      }
      const updated = updater(current);
      const validEntries: Array<[string, { lastPromptHash: string; updatedAt: string }]> = [];
      for (const [k, v] of Object.entries(updated)) {
        if (!isSafeKey(k)) continue;
        const parsed = HookStateEntrySchema.safeParse(v);
        if (parsed.success) {
          validEntries.push([k, parsed.data]);
        }
      }
      const trimmed = validEntries.slice(-100);
      const result = Object.fromEntries(trimmed);
      atomicWriteJsonSync(this.hookStatePath, result);
      return result;
    });
  }

  getBudgetLedger(now: Date = new Date()): BudgetLedger {
    const res = safeReadJsonWithQuarantine<unknown>(this.budgetPath);
    if (res.status !== "ok") {
      return createInitialBudgetLedger(now);
    }
    const parsed = BudgetLedgerSchema.safeParse(res.data);
    if (!parsed.success) {
      return createInitialBudgetLedger(now);
    }
    return rolloverBudgetLedger(parsed.data, now);
  }

  recordBudgetSpend(
    deltaUsd: number,
    deltaTokens: number,
    now: Date = new Date()
  ): BudgetLedger {
    return withFileLockSync(this.budgetPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.budgetPath);
      const currentParsed =
        res.status === "ok" ? BudgetLedgerSchema.safeParse(res.data) : null;
      const current =
        currentParsed && currentParsed.success
          ? currentParsed.data
          : createInitialBudgetLedger(now);
      const next = applyBudgetSpend(current, deltaUsd, deltaTokens, now);
      atomicWriteJsonSync(this.budgetPath, next);
      return next;
    });
  }

  getSessionMomentum(sessionId: string): SessionMomentumEntry | null {
    const safeSid = sanitizeSessionId(sessionId);
    if (!safeSid) return null;
    const res = safeReadJsonWithQuarantine<unknown>(this.sessionStatePath);
    if (res.status !== "ok") {
      return null;
    }
    const map = sanitizeSessionMomentumMap(res.data);
    return map[safeSid] ?? null;
  }

  saveSessionMomentum(sessionId: string, entry: SessionMomentumEntry): void {
    const safeSid = sanitizeSessionId(sessionId);
    if (!safeSid) return;
    const parsedEntry = SessionMomentumSchema.safeParse(entry);
    if (!parsedEntry.success) return;

    withFileLockSync(this.sessionStatePath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.sessionStatePath);
      const map =
        res.status === "ok" ? sanitizeSessionMomentumMap(res.data) : {};
      map[safeSid] = parsedEntry.data;
      const finalized = sanitizeSessionMomentumMap(map);
      atomicWriteJsonSync(this.sessionStatePath, finalized);
    });
  }

  getModelCache(): ModelCacheSnapshot | null {
    const res = safeReadJsonWithQuarantine<unknown>(this.modelCachePath);
    if (res.status !== "ok" || !res.data || typeof res.data !== "object") {
      return null;
    }
    const obj = res.data as ModelCacheSnapshot;
    if (!Array.isArray(obj.models) || typeof obj.fetchedAt !== "string") {
      return null;
    }
    return obj;
  }

  saveModelCache(snapshot: ModelCacheSnapshot): ModelCacheSnapshot {
    return withFileLockSync(this.modelCachePath, () => {
      atomicWriteJsonSync(this.modelCachePath, snapshot);
      return snapshot;
    });
  }

  getUsageSnapshot(): LiveUsageSnapshot | null {
    const res = safeReadJsonWithQuarantine<unknown>(this.usageCachePath);
    if (res.status !== "ok" || !res.data || typeof res.data !== "object") {
      return null;
    }
    const obj = res.data as LiveUsageSnapshot;
    if (!Array.isArray(obj.buckets) || typeof obj.fetchedAt !== "string") {
      return null;
    }
    return obj;
  }

  saveUsageSnapshot(snapshot: LiveUsageSnapshot): LiveUsageSnapshot {
    return withFileLockSync(this.usageCachePath, () => {
      atomicWriteJsonSync(this.usageCachePath, snapshot);
      return snapshot;
    });
  }

  getUpdateStatus(): PluginUpdateStatus | null {
    const res = safeReadJsonWithQuarantine<unknown>(this.updateCachePath);
    if (res.status !== "ok" || !res.data || typeof res.data !== "object") {
      return null;
    }
    const obj = res.data as PluginUpdateStatus;
    if (typeof obj.checkedAt !== "string" || typeof obj.currentVersion !== "string") {
      return null;
    }
    return obj;
  }

  saveUpdateStatus(status: PluginUpdateStatus): PluginUpdateStatus {
    return withFileLockSync(this.updateCachePath, () => {
      atomicWriteJsonSync(this.updateCachePath, status);
      return status;
    });
  }

  pruneExpiredState(now: Date = new Date()): void {
    const nowMs = now.getTime();

    withFileLockSync(this.overridesPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.overridesPath);
      if (res.status === "ok") {
        const sanitized = sanitizeOverridesData(res.data, nowMs);
        atomicWriteJsonSync(this.overridesPath, sanitized);
      }
    });

    withFileLockSync(this.sessionStatePath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.sessionStatePath);
      if (res.status === "ok") {
        const sanitized = sanitizeSessionMomentumMap(res.data, nowMs);
        atomicWriteJsonSync(this.sessionStatePath, sanitized);
      }
    });

    withFileLockSync(this.budgetPath, () => {
      const res = safeReadJsonWithQuarantine<unknown>(this.budgetPath);
      if (res.status === "ok") {
        const parsed = BudgetLedgerSchema.safeParse(res.data);
        if (parsed.success) {
          const rolled = rolloverBudgetLedger(parsed.data, now);
          if (
            rolled.dailyDate !== parsed.data.dailyDate ||
            rolled.monthlyKey !== parsed.data.monthlyKey
          ) {
            atomicWriteJsonSync(this.budgetPath, rolled);
          }
        }
      }
    });
  }
}
