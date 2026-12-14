import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canAttemptModel,
  createInitialCircuitStore,
  getEffectiveCircuitState,
  recordModelFailure,
  recordModelSuccess,
} from "../src/router/circuit-breaker.js";
import { RouterExecutionError, type ModelExecutorFn } from "../src/router/executor.js";
import { GeminiRouter } from "../src/router/index.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-fb-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Fallback Cascades & Circuit Breakers", () => {
  it("retries transient 429 errors once and then cascades to next fallback model", async () => {
    const dir = createTempDir();
    const calls: string[] = [];

    const mockExecutor: ModelExecutorFn = async (req) => {
      calls.push(req.model);
      if (req.model === "gemini-4-carbon") {
        throw new RouterExecutionError("429 RESOURCE_EXHAUSTED", {
          code: "rate_limit_429",
          retryable: true,
        });
      }
      return {
        outputText: `Answered by ${req.model}`,
        interactionId: "int-123",
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      };
    };

    const router = new GeminiRouter({ dataDir: dir, executor: mockExecutor });
    router.updatePreferences({
      fallback: {
        enabled: true,
        maxRetriesPerModel: 1,
        baseDelayMs: 10,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 60_000,
      },
    });

    const result = await router.routeAndExecute({
      prompt: "@model:carbon Explain distributed consensus.",
    });

    // Primary tried twice (1 initial + 1 retry), then cascaded to gemini-4-neon
    expect(calls).toEqual([
      "gemini-4-carbon",
      "gemini-4-carbon",
      "gemini-4-neon",
    ]);
    expect(result.executedModel).toBe("gemini-4-neon");
    expect(result.fallbackTriggered).toBe(true);
    expect(result.outputText).toBe("Answered by gemini-4-neon");
    expect(result.attempts).toHaveLength(3);
  });

  it("skips retries on non-retryable quota_exceeded and cascades immediately", async () => {
    const dir = createTempDir();
    const calls: string[] = [];

    const mockExecutor: ModelExecutorFn = async (req) => {
      calls.push(req.model);
      if (req.model === "gemini-4-neon" || req.model === "gemini-4-argon") {
        throw new RouterExecutionError("quota exceeded", {
          code: "quota_exceeded",
          retryable: false,
        });
      }
      return { outputText: `Fallback OK: ${req.model}` };
    };

    const router = new GeminiRouter({ dataDir: dir, executor: mockExecutor });
    router.updatePreferences({ catalogSource: "gemini-api" });
    const result = await router.routeAndExecute({
      prompt: "@model:neon Solve this concurrency bug",
    });

    // neon -> argon -> carbon (since carbon is next in neon's default fallback chain)
    expect(calls).toEqual(["gemini-4-neon", "gemini-4-argon", "gemini-4-carbon"]);
    expect(result.executedModel).toBe("gemini-4-carbon");
    expect(result.fallbackTriggered).toBe(true);
  });

  it("opens circuit breaker after threshold failures and transitions to half-open after cooldown", () => {
    let store = createInitialCircuitStore();
    const t0 = 1_000_000;

    store = recordModelFailure(store, "gemini-4-carbon", "503", {
      failureThreshold: 2,
      cooldownMs: 30_000,
      now: t0,
    });
    expect(store["gemini-4-carbon"].state).toBe("closed");

    store = recordModelFailure(store, "gemini-4-carbon", "503", {
      failureThreshold: 2,
      cooldownMs: 30_000,
      now: t0 + 100,
    });
    expect(store["gemini-4-carbon"].state).toBe("open");
    expect(canAttemptModel(store, "gemini-4-carbon", t0 + 5_000)).toBe(false);

    // After cooldown expires -> half-open -> allowed
    expect(getEffectiveCircuitState(store["gemini-4-carbon"], t0 + 35_000)).toBe(
      "half-open"
    );
    expect(canAttemptModel(store, "gemini-4-carbon", t0 + 35_000)).toBe(true);

    // Success closes circuit again
    store = recordModelSuccess(store, "gemini-4-carbon");
    expect(store["gemini-4-carbon"].state).toBe("closed");
    expect(store["gemini-4-carbon"].consecutiveFailures).toBe(0);
  });

  it("skips open-circuit primary model on subsequent calls", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    let circuits = router.getCircuitStore();
    circuits = recordModelFailure(circuits, "gemini-4-carbon", "503", {
      failureThreshold: 1,
      cooldownMs: 60_000,
    });
    router.store.saveCircuitStore(circuits);

    const res = await router.routeAndExecute(
      { prompt: "@model:carbon Audit this auth code" },
      { dryRun: true }
    );

    expect(res.attempts[0]?.model).toBe("gemini-4-carbon");
    expect(res.attempts[0]?.status).toBe("skipped");
    expect(res.executedModel).toBe("gemini-4-neon");
    expect(res.fallbackTriggered).toBe(true);
  });

  it("supports built-in dryRun + simulateError fault drills without an API key", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    // Default Antigravity live catalog: lite -> gemini-4-hydrogen -> gemini-4-neon
    const agyRes = await router.routeAndExecute(
      { prompt: "Summarize this JSON payload." },
      { dryRun: true, simulateError: "rate_limit_429" }
    );
    expect(agyRes.classification.selectedModel).toBe("gemini-4-hydrogen");
    expect(agyRes.executedModel).toBe("gemini-4-neon");
    expect(agyRes.fallbackTriggered).toBe(true);
    expect(agyRes.dryRun).toBe(true);

    // Gemini API catalog: 3.5-flash-lite -> 3.1-flash-lite
    router.updatePreferences({ catalogSource: "gemini-api" });
    const apiRes = await router.routeAndExecute(
      { prompt: "Summarize this JSON payload." },
      { dryRun: true, simulateError: "rate_limit_429" }
    );
    expect(apiRes.classification.selectedModel).toBe("gemini-3.5-flash-lite");
    expect(apiRes.executedModel).toBe("gemini-3.1-flash-lite");
    expect(apiRes.fallbackTriggered).toBe(true);
    expect(apiRes.outputText).toContain("gemini-3.1-flash-lite");
  });
});
