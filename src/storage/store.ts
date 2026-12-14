import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALL_MODEL_IDS } from "../catalog/models.js";
import { createInitialCircuitStore } from "../router/circuit-breaker.js";
import {
  createDefaultPreferences,
  safeParsePreferences,
} from "../router/preferences.js";
import type {
  CircuitStoreData,
  GeminiModelId,
  OverrideStoreData,
  RouterPreferences,
  RoutingAnalyticsSummary,
  RoutingTier,
  TelemetryEntry,
} from "../types.js";

const MAX_HISTORY_ENTRIES = 1000;

export function resolveDefaultDataDir(): string {
  if (process.env.PLUGIN_DATA && process.env.PLUGIN_DATA.trim()) {
    return process.env.PLUGIN_DATA.trim();
  }
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "gemini-router");
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tempPath, filePath);
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class RouterStore {
  readonly dataDir: string;
  readonly configPath: string;
  readonly overridesPath: string;
  readonly circuitPath: string;
  readonly historyPath: string;
  readonly hookStatePath: string;

  constructor(dataDir = resolveDefaultDataDir()) {
    this.dataDir = dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.configPath = path.join(this.dataDir, "config.json");
    this.overridesPath = path.join(this.dataDir, "overrides.json");
    this.circuitPath = path.join(this.dataDir, "circuit-state.json");
    this.historyPath = path.join(this.dataDir, "history.jsonl");
    this.hookStatePath = path.join(this.dataDir, "hook-state.json");
  }

  getPreferences(): RouterPreferences {
    const raw = safeReadJson<unknown>(this.configPath);
    if (!raw) {
      const defaults = createDefaultPreferences("balanced");
      atomicWriteJson(this.configPath, defaults);
      return defaults;
    }
    return safeParsePreferences(raw);
  }

  savePreferences(prefs: RouterPreferences): RouterPreferences {
    const validated = safeParsePreferences(prefs);
    atomicWriteJson(this.configPath, validated);
    return validated;
  }

  getOverrides(): OverrideStoreData {
    const raw = safeReadJson<OverrideStoreData>(this.overridesPath);
    if (!raw || typeof raw !== "object") {
      return { global: null, sessions: {} };
    }
    return {
      global: raw.global ?? null,
      sessions: raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {},
    };
  }

  saveOverrides(data: OverrideStoreData): OverrideStoreData {
    atomicWriteJson(this.overridesPath, data);
    return data;
  }

  getCircuitStore(): CircuitStoreData {
    const raw = safeReadJson<Partial<CircuitStoreData>>(this.circuitPath);
    const initial = createInitialCircuitStore();
    if (!raw || typeof raw !== "object") {
      return initial;
    }
    for (const id of ALL_MODEL_IDS) {
      if (raw[id]) {
        initial[id] = { ...initial[id], ...raw[id] };
      }
    }
    return initial;
  }

  saveCircuitStore(store: CircuitStoreData): CircuitStoreData {
    atomicWriteJson(this.circuitPath, store);
    return store;
  }

  appendTelemetry(entry: TelemetryEntry): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.appendFileSync(this.historyPath, `${JSON.stringify(entry)}\n`, "utf8");

    // Trim cleanly if history exceeds cap
    const entries = this.readHistory(MAX_HISTORY_ENTRIES + 200);
    if (entries.length > MAX_HISTORY_ENTRIES) {
      const trimmed = entries.slice(entries.length - MAX_HISTORY_ENTRIES);
      const content = trimmed.map((e) => JSON.stringify(e)).join("\n") + "\n";
      const tempPath = `${this.historyPath}.${process.pid}.tmp`;
      fs.writeFileSync(tempPath, content, "utf8");
      fs.renameSync(tempPath, this.historyPath);
    }
  }

  readHistory(limit = 200): TelemetryEntry[] {
    try {
      if (!fs.existsSync(this.historyPath)) return [];
      const lines = fs
        .readFileSync(this.historyPath, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      const sliced = lines.slice(Math.max(0, lines.length - limit));
      const items: TelemetryEntry[] = [];
      for (const line of sliced) {
        try {
          items.push(JSON.parse(line) as TelemetryEntry);
        } catch {
          // Skip malformed line without breaking telemetry
        }
      }
      return items;
    } catch {
      return [];
    }
  }

  clearHistory(): void {
    if (fs.existsSync(this.historyPath)) {
      fs.unlinkSync(this.historyPath);
    }
  }

  getAnalytics(recentLimit = 25): RoutingAnalyticsSummary {
    const entries = this.readHistory(MAX_HISTORY_ENTRIES);
    const modelDistribution: Record<GeminiModelId, number> = {
      "gemini-3.5-flash-lite": 0,
      "gemini-3.1-flash-lite": 0,
      "gemini-4-hydrogen": 0,
      "gemini-4-argon": 0,
      "gemini-4-neon": 0,
      "gemini-4-carbon": 0,
    };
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
      scoreSum += entry.weightedScore;
      contextSum += entry.totalContextTokens;
      if (entry.fallbackTriggered) fallbackCount += 1;
      if (entry.overrideApplied) overrideCount += 1;
      savingsUsdSum += entry.savingsUsd;
      savingsPctSum += entry.savingsPercent;
      if (entry.executedModel in modelDistribution) {
        modelDistribution[entry.executedModel] += 1;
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
    return (
      safeReadJson<Record<string, { lastPromptHash: string; updatedAt: string }>>(
        this.hookStatePath
      ) ?? {}
    );
  }

  saveHookState(
    state: Record<string, { lastPromptHash: string; updatedAt: string }>
  ): void {
    // Keep at most 100 recent conversations to stay tiny
    const entries = Object.entries(state).slice(-100);
    atomicWriteJson(this.hookStatePath, Object.fromEntries(entries));
  }
}
