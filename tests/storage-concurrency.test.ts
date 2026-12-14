import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import { createInitialCircuitStore } from "../src/router/circuit-breaker.js";
import { withFileLockSync } from "../src/storage/lock.js";
import { resolveDefaultDataDir, RouterStore } from "../src/storage/store.js";
import type { TelemetryEntry } from "../src/types.js";
import { redactSecrets } from "../src/utils/logger.js";

const tempDirs: string[] = [];
const originalPluginData = process.env.PLUGIN_DATA;

function createTempDir(prefix = "gemini-router-storage-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTelemetryEntry(
  idx: number,
  overrides?: Partial<TelemetryEntry>
): TelemetryEntry {
  return {
    id: `tel-${idx}`,
    timestamp: new Date(1_700_000_000_000 + idx * 1000).toISOString(),
    promptPreview: `Prompt #${idx}`,
    selectedModel: "gemini-3.5-flash-lite",
    executedModel: "gemini-3.5-flash-lite",
    tier: "lite",
    thinkingLevel: "minimal",
    weightedScore: 10,
    dimensions: { complexity: 10, reasoning: 10, coding: 8, context: 2 },
    overrideApplied: false,
    overrideSource: "auto",
    fallbackTriggered: false,
    savingsPercent: 88,
    savingsUsd: 0.005,
    totalContextTokens: 120,
    source: "mcp_classify",
    status: "success",
    ...overrides,
  };
}

function runChildProcess(
  scriptPath: string,
  args: string[]
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

afterEach(() => {
  if (originalPluginData === undefined) {
    delete process.env.PLUGIN_DATA;
  } else {
    process.env.PLUGIN_DATA = originalPluginData;
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Storage Concurrency, Migration, Quarantine & Redaction", () => {
  it("handles 20 concurrent parallel Promise.all writes across circuits, telemetry, and budget with zero lost updates", async () => {
    const dir = createTempDir();
    const store = new RouterStore(dir);
    const fixedNow = new Date("2026-06-15T12:00:00.000Z");

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        Promise.resolve().then(() => {
          store.updateCircuitStoreAtomic((current) => {
            const rec = current["gemini-4-hydrogen"];
            return {
              ...current,
              "gemini-4-hydrogen": {
                ...rec,
                totalSuccesses: rec.totalSuccesses + 1,
              },
            };
          });
          store.appendTelemetry(makeTelemetryEntry(i));
          store.recordBudgetSpend(0.01, 100, fixedNow);
        })
      )
    );

    const circuits = store.getCircuitStore();
    expect(circuits["gemini-4-hydrogen"].totalSuccesses).toBe(20);

    const history = store.readHistory(100);
    expect(history).toHaveLength(20);
    const ids = new Set(history.map((e) => e.id));
    expect(ids.size).toBe(20);

    const ledger = store.getBudgetLedger(fixedNow);
    expect(ledger.dailySpendUsd).toBeCloseTo(0.2, 6);
    expect(ledger.dailyTokens).toBe(2000);
    expect(ledger.monthlySpendUsd).toBeCloseTo(0.2, 6);
    expect(ledger.monthlyTokens).toBe(2000);
  });

  it("enforces advisory lock contention across multiple child processes via withFileLockSync with zero lost updates or ENOENT/EPERM crashes", async () => {
    const dir = createTempDir("gemini-router-multiproc-");
    const storeEntry = path.resolve(process.cwd(), "src/storage/store.ts");
    const lockEntry = path.resolve(process.cwd(), "src/storage/lock.ts");
    const workerEntry = path.join(dir, "worker-entry.ts");
    const workerBundle = path.join(dir, "worker.mjs");

    fs.writeFileSync(
      workerEntry,
      `
import fs from "node:fs";
import path from "node:path";
import { RouterStore } from ${JSON.stringify(storeEntry)};
import { withFileLockSync } from ${JSON.stringify(lockEntry)};

const dataDir = process.argv[2];
const workerId = Number(process.argv[3]);
const iterations = Number(process.argv[4]);
const counterPath = path.join(dataDir, "counter.json");
const store = new RouterStore(dataDir);
const fixedNow = new Date("2026-06-15T12:00:00.000Z");

for (let i = 0; i < iterations; i++) {
  withFileLockSync(counterPath, () => {
    let count = 0;
    if (fs.existsSync(counterPath)) {
      count = JSON.parse(fs.readFileSync(counterPath, "utf8")).count;
    }
    fs.writeFileSync(counterPath, JSON.stringify({ count: count + 1 }), "utf8");
  });

  store.updateCircuitStoreAtomic((c) => ({
    ...c,
    "gemini-4-argon": {
      ...c["gemini-4-argon"],
      totalSuccesses: c["gemini-4-argon"].totalSuccesses + 1,
    },
  }));

  store.recordBudgetSpend(0.005, 50, fixedNow);

  store.appendTelemetry({
    id: "proc-" + workerId + "-" + i,
    timestamp: fixedNow.toISOString(),
    promptPreview: "Worker " + workerId + " item " + i,
    selectedModel: "gemini-4-argon",
    executedModel: "gemini-4-argon",
    tier: "frontier",
    thinkingLevel: "medium",
    weightedScore: 55,
    dimensions: { complexity: 50, reasoning: 55, coding: 55, context: 10 },
    overrideApplied: false,
    overrideSource: "auto",
    fallbackTriggered: false,
    savingsPercent: 37.5,
    savingsUsd: 0.003,
    totalContextTokens: 200,
    source: "mcp_execute",
    status: "success",
  });
}
      `,
      "utf8"
    );

    await build({
      entryPoints: [workerEntry],
      outfile: workerBundle,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node20",
      logLevel: "silent",
    });

    const workers = 4;
    const iterationsPerWorker = 8;
    const results = await Promise.all(
      Array.from({ length: workers }, (_, idx) =>
        runChildProcess(workerBundle, [dir, String(idx), String(iterationsPerWorker)])
      )
    );

    for (const res of results) {
      expect(res.code).toBe(0);
    }

    const totalExpected = workers * iterationsPerWorker;
    const counter = JSON.parse(
      fs.readFileSync(path.join(dir, "counter.json"), "utf8")
    ) as { count: number };
    expect(counter.count).toBe(totalExpected);

    const store = new RouterStore(dir);
    expect(store.getCircuitStore()["gemini-4-argon"].totalSuccesses).toBe(
      totalExpected
    );
    expect(store.readHistory(200)).toHaveLength(totalExpected);
    const ledger = store.getBudgetLedger(new Date("2026-06-15T12:00:00.000Z"));
    expect(ledger.dailyTokens).toBe(totalExpected * 50);
    expect(ledger.dailySpendUsd).toBeCloseTo(totalExpected * 0.005, 6);
  }, 20_000);

  it("reaps stale dead-PID lockfiles in withFileLockSync", () => {
    const dir = createTempDir();
    const targetPath = path.join(dir, "locked.json");
    const lockPath = `${targetPath}.lock`;
    // Write a lock owned by a non-existent PID and an old timestamp
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999999, ts: Date.now() - 60_000 }),
      "utf8"
    );

    const result = withFileLockSync(
      targetPath,
      () => "acquired-after-reap",
      { timeoutMs: 1000, staleMs: 5000 }
    );
    expect(result).toBe("acquired-after-reap");
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it("quarantines corrupt config.json with original broken bytes preserved and returns safe defaults", () => {
    const dir = createTempDir();
    const store = new RouterStore(dir);
    const brokenBytes = "{ broken: json [not valid\n";
    fs.writeFileSync(store.configPath, brokenBytes, "utf8");

    const prefs = store.getPreferences();
    expect(prefs.preset).toBe("balanced");
    expect(prefs.schemaVersion).toBe(2);
    expect(prefs.fallback.enabled).toBe(true);

    const files = fs.readdirSync(dir);
    const corruptBackup = files.find((f) => f.startsWith("config.json.corrupt."));
    expect(corruptBackup).toBeDefined();

    const backupContent = fs.readFileSync(
      path.join(dir, corruptBackup!),
      "utf8"
    );
    expect(backupContent).toBe(brokenBytes);
  });

  it("migrates a v1 config (missing schemaVersion, hysteresis, budget, rules) to v2 while preserving settings", () => {
    const dir = createTempDir();
    const store = new RouterStore(dir);
    const v1Config = {
      preset: "quality-first",
      weights: { complexity: 0.3, reasoning: 0.4, coding: 0.2, context: 0.1 },
      thresholds: { balanced: 16, frontier: 40, deep: 66 },
      freeTierOnly: true,
      allowedModels: ["gemini-3.5-flash-lite", "gemini-4-hydrogen"],
      blockedModels: ["gemini-4-carbon"],
      allowFallbackOnOverride: false,
      hookAutoInject: false,
      showRoutingBadge: false,
      classifierMode: "hybrid",
      fallback: {
        enabled: true,
        maxRetriesPerModel: 2,
        baseDelayMs: 150,
        circuitFailureThreshold: 5,
        circuitCooldownMs: 45_000,
        chains: {
          "gemini-4-hydrogen": ["gemini-3.5-flash-lite"],
        },
      },
    };
    fs.writeFileSync(store.configPath, JSON.stringify(v1Config, null, 2), "utf8");

    const migrated = store.getPreferences();
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.preset).toBe("quality-first");
    expect(migrated.freeTierOnly).toBe(true);
    expect(migrated.allowFallbackOnOverride).toBe(false);
    expect(migrated.hookAutoInject).toBe(false);
    expect(migrated.showRoutingBadge).toBe(false);
    expect(migrated.classifierMode).toBe("hybrid");
    expect(migrated.weights).toEqual(v1Config.weights);
    expect(migrated.thresholds).toEqual(v1Config.thresholds);
    expect(migrated.allowedModels).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-4-hydrogen",
    ]);
    expect(migrated.blockedModels).toEqual(["gemini-4-carbon"]);
    expect(migrated.fallback.maxRetriesPerModel).toBe(2);
    expect(migrated.fallback.chains["gemini-4-hydrogen"]).toEqual([
      "gemini-3.5-flash-lite",
    ]);

    // Verify migrated schemaVersion: 2 was persisted on disk
    const persisted = JSON.parse(
      fs.readFileSync(store.configPath, "utf8")
    ) as { schemaVersion?: number; longContextThreshold?: number };
    expect(persisted.schemaVersion).toBe(2);
    expect(persisted.longContextThreshold).toBe(60_000);
  });

  it("rejects literal uninterpolated PLUGIN_DATA='${PLUGIN_DATA}' in resolveDefaultDataDir()", () => {
    const fallbackExpected = path.join(
      os.homedir(),
      ".gemini",
      "config",
      "plugin-data",
      "gemini-router"
    );

    process.env.PLUGIN_DATA = "${PLUGIN_DATA}";
    expect(resolveDefaultDataDir()).toBe(fallbackExpected);
    expect(resolveDefaultDataDir()).not.toContain("${PLUGIN_DATA}");

    process.env.PLUGIN_DATA = "   ";
    expect(resolveDefaultDataDir()).toBe(fallbackExpected);

    const customDir = createTempDir("gemini-router-env-");
    process.env.PLUGIN_DATA = customDir;
    expect(resolveDefaultDataDir()).toBe(customDir);
  });

  it("scrubs API keys, Bearer tokens, and query secrets in redactSecrets(), history.jsonl, and circuit-state.json", () => {
    const dir = createTempDir();
    const store = new RouterStore(dir);

    const googleKey = "AIzaSyDummyGoogleKey1234567890abcd";
    const openAiKey = "sk-proj-DummySecretKey1234567890";
    const bearerJwt = "Bearer eyJheader.payload.sig12345";
    const rawText = `key=${googleKey} auth=${openAiKey} header=${bearerJwt}`;

    const scrubbed = redactSecrets(rawText);
    expect(scrubbed).not.toContain(googleKey);
    expect(scrubbed).not.toContain(openAiKey);
    expect(scrubbed).not.toContain("eyJheader.payload.sig12345");
    expect(scrubbed).toContain("[REDACTED_GOOGLE_KEY]");
    expect(scrubbed).toContain("[REDACTED_API_KEY]");
    expect(scrubbed).toContain("Bearer [REDACTED_TOKEN]");

    store.appendTelemetry(
      makeTelemetryEntry(1, {
        promptPreview: `Debug with ${googleKey}, ${openAiKey}, and ${bearerJwt}`,
      })
    );
    const historyRaw = fs.readFileSync(store.historyPath, "utf8");
    expect(historyRaw).not.toContain(googleKey);
    expect(historyRaw).not.toContain(openAiKey);
    expect(historyRaw).not.toContain("eyJheader.payload.sig12345");

    const baseCircuits = createInitialCircuitStore();
    baseCircuits["gemini-4-carbon"].lastError = redactSecrets(
      `POST https://generativelanguage.googleapis.com/v1beta/interactions?key=${googleKey} failed 503`
    );
    store.saveCircuitStore(baseCircuits);

    const circuitRaw = fs.readFileSync(store.circuitPath, "utf8");
    expect(circuitRaw).not.toContain(googleKey);
    expect(circuitRaw).toContain("[REDACTED]");
  });

  it("resists NaN and malformed lines in history.jsonl so getAnalytics() never returns NaN", () => {
    const dir = createTempDir();
    const store = new RouterStore(dir);

    const validLine = JSON.stringify(
      makeTelemetryEntry(1, {
        weightedScore: 40,
        totalContextTokens: 500,
        savingsUsd: 0.01,
        savingsPercent: 80,
      })
    );
    const corruptNumericLine = JSON.stringify({
      ...makeTelemetryEntry(2),
      weightedScore: "NaN",
      savingsUsd: null,
      totalContextTokens: -5,
    });
    const nonFiniteRawLine =
      '{"id":"bad3","timestamp":"2026-01-01T00:00:00Z","promptPreview":"x","selectedModel":"gemini-4-hydrogen","executedModel":"gemini-4-hydrogen","tier":"balanced","thinkingLevel":"medium","weightedScore":NaN}';

    fs.writeFileSync(
      store.historyPath,
      [
        validLine,
        "{ broken json line",
        corruptNumericLine,
        nonFiniteRawLine,
        "",
      ].join("\n"),
      "utf8"
    );

    const history = store.readHistory(50);
    expect(history).toHaveLength(1);
    expect(history[0]?.id).toBe("tel-1");

    const analytics = store.getAnalytics(10);
    expect(analytics.totalRouted).toBe(1);
    expect(Number.isFinite(analytics.averageScore)).toBe(true);
    expect(Number.isFinite(analytics.averageContextTokens)).toBe(true);
    expect(Number.isFinite(analytics.fallbackRatePercent)).toBe(true);
    expect(Number.isFinite(analytics.overrideRatePercent)).toBe(true);
    expect(Number.isFinite(analytics.totalEstimatedSavingsUsd)).toBe(true);
    expect(Number.isFinite(analytics.averageSavingsPercent)).toBe(true);
    expect(analytics.averageScore).toBe(40);
    expect(analytics.averageContextTokens).toBe(500);
    expect(analytics.totalEstimatedSavingsUsd).toBe(0.01);
    expect(analytics.averageSavingsPercent).toBe(80);
  });
});
