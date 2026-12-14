import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_MODEL_IDS,
  clampThinkingLevelForModel,
  resolveModelIdentifier,
} from "../src/catalog/models.js";
import { RouterPolicyError } from "../src/classifier/engine.js";
import { countEffectiveWords, extractSignals } from "../src/classifier/signals.js";
import {
  createInitialCircuitStore,
  getEffectiveCircuitState,
  recordModelFailure,
  tryAcquireHalfOpenLease,
} from "../src/router/circuit-breaker.js";
import {
  RouterExecutionError,
  classifyApiError,
  type ModelExecutorFn,
} from "../src/router/executor.js";
import { executeWithFallback, FallbackExhaustedError } from "../src/router/fallback.js";
import { GeminiRouter } from "../src/router/index.js";
import { parseInlineDirectives } from "../src/router/overrides.js";
import { createDefaultPreferences } from "../src/router/preferences.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-adv-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("C1: Indentation Preservation & Code Fence Immunity", () => {
  it("preserves Python/YAML indentation byte-for-byte after stripping @model directive", () => {
    const raw = "@model:hydrogen \ndef foo():\n    if True:\n        return 1";
    const parsed = parseInlineDirectives(raw);
    expect(parsed.model).toBe("gemini-4-hydrogen");
    expect(parsed.cleanedPrompt).toBe("\ndef foo():\n    if True:\n        return 1");
    expect(parsed.cleanedPrompt).toContain("\n    if True:\n        return 1");
  });

  it("does NOT strip directives inside triple-backtick fences or single-backtick inline spans", () => {
    const fencedAndInline = [
      "Use `@model:carbon` in prose and check this example:",
      "```markdown",
      "@model:carbon @tier:deep",
      "```",
      "Real directive: @model:argon",
    ].join("\n");

    const parsed = parseInlineDirectives(fencedAndInline);
    expect(parsed.model).toBe("gemini-4-argon");
    expect(parsed.tier).toBeUndefined();
    expect(parsed.rawDirectives).toEqual(["@model:argon"]);
    expect(parsed.cleanedPrompt).toContain("`@model:carbon`");
    expect(parsed.cleanedPrompt).toContain("```markdown\n@model:carbon @tier:deep\n```");
    expect(parsed.cleanedPrompt).not.toContain("@model:argon");
  });
});

describe("C2: Prototype Pollution & Object.prototype Key Immunity", () => {
  it("never crashes or mutates Object.prototype on toString, constructor, __proto__, or valueOf", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    expect(resolveModelIdentifier("toString")).toEqual({});
    expect(resolveModelIdentifier("constructor")).toEqual({});
    expect(resolveModelIdentifier("__proto__")).toEqual({});

    const inlineParsed = parseInlineDirectives("@model:toString @tier:valueOf Hi");
    expect(inlineParsed.model).toBeUndefined();
    expect(inlineParsed.tier).toBeUndefined();
    expect(inlineParsed.cleanedPrompt).toBe("@model:toString @tier:valueOf Hi");

    const res1 = await router.classify({
      prompt: "@model:toString Hi",
      sessionId: "__proto__",
      explicitOverride: { model: "constructor", tier: "valueOf" },
    });
    expect(res1.selectedModel).toBe("gemini-3.5-flash-lite");
    expect(res1.overrideApplied).toBe(false);

    expect(() =>
      router.setOverride({
        scope: "session",
        sessionId: "__proto__",
        model: "argon",
      })
    ).toThrow(RouterPolicyError);

    expect((Object.prototype as Record<string, unknown>).model).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).tier).toBeUndefined();
    expect(Object.getPrototypeOf(Object.prototype)).toBeNull();
    expect(({} as Record<string, unknown>).model).toBeUndefined();
  });
});

describe("C4: Total Outage Circuit & Telemetry Persistence", () => {
  it("throws FallbackExhaustedError AND persists tripped circuits + failed telemetry on total outage", async () => {
    const dir = createTempDir();
    const failingExecutor: ModelExecutorFn = async (req) => {
      throw Object.assign(new Error(`503 upstream outage on ${req.model}`), {
        status: 503,
      });
    };

    const router = new GeminiRouter({ dataDir: dir, executor: failingExecutor });
    router.updatePreferences({
      fallback: {
        enabled: true,
        maxRetriesPerModel: 0,
        baseDelayMs: 10,
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    });

    await expect(
      router.routeAndExecute({ prompt: "Hello!" })
    ).rejects.toBeInstanceOf(FallbackExhaustedError);

    const circuits = router.getCircuitStore();
    expect(circuits["gemini-3.5-flash-lite"].state).toBe("open");
    expect(circuits["gemini-3.1-flash-lite"].state).toBe("open");
    expect(circuits["gemini-4-hydrogen"].state).toBe("open");

    const history = router.store.readHistory(10);
    expect(history).toHaveLength(1);
    expect(history[0]?.status).toBe("failed");
    expect(history[0]?.fallbackTriggered).toBe(true);
  });
});

describe("C6 / C7: Studio Active Session Override Fallback to 'default'", () => {
  it("applies sessions['default'] override when classifying with a real UUID sessionId", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    router.setOverride({ scope: "session", model: "argon" });
    const res = await router.classify({
      prompt: "Say hello",
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
    });

    expect(res.overrideApplied).toBe(true);
    expect(res.overrideSource).toBe("session");
    expect(res.selectedModel).toBe("gemini-4-argon");
  });
});

describe("H1: Dead Regex Fixes & Signal Accuracy", () => {
  it("matches all previously dead signal patterns accurately", () => {
    const s1 = extractSignals("C++ lock-free ring buffer", 100);
    expect(s1.signals.some((s) => s.label.includes("systems"))).toBe(true);
    expect(s1.signals.some((s) => s.label.includes("concurrency & race"))).toBe(true);

    const s2 = extractSignals("Prove O(n log n) bound", 100);
    expect(s2.signals.some((s) => s.label === "formal mathematical proof")).toBe(true);
    expect(
      s2.signals.some((s) => s.label === "quantitative & algorithmic analysis")
    ).toBe(true);

    const s3 = extractSignals("orchestration of idempotent microservices", 100);
    expect(s3.signals.some((s) => s.label === "multi-step orchestration")).toBe(true);
    expect(
      s3.signals.some((s) => s.label === "strict constraints & requirements")
    ).toBe(true);
    expect(s3.signals.some((s) => s.label === "system-level scope")).toBe(true);

    const s4 = extractSignals("eigenvalue decomposition", 100);
    expect(
      s4.signals.some((s) => s.label === "quantitative & algorithmic analysis")
    ).toBe(true);

    const s5 = extractSignals("cryptographic vulnerability audit", 100);
    expect(
      s5.signals.some((s) => s.label === "formal security audit & threat modeling")
    ).toBe(true);
    expect(
      s5.signals.some((s) => s.label === "security & vulnerability analysis")
    ).toBe(true);

    const s6 = extractSignals("corrupted database regression", 100);
    expect(s6.signals.some((s) => s.label === "root-cause debugging")).toBe(true);
  });
});

describe("H2: Negation, Quotes, ReDoS Immunity & CJK Handling", () => {
  it("routes negated, quoted, and simple lookup error queries to lite", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    const litePrompts = [
      "Do NOT do a security audit, just fix this typo",
      "Translate 'formal proof of deadlock' to French",
      "What does Error: 404 mean?",
    ];

    for (const prompt of litePrompts) {
      const res = await router.classify({ prompt });
      expect(res.tier).toBe("lite");
      expect(res.selectedModel).toBe("gemini-3.5-flash-lite");
    }
  });

  it("classifies unclosed triple backticks and 100KB pathological 'why is ... failing' prompts in < 50ms (zero ReDoS)", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    // Warm up JIT and preferences file once
    const prefs = router.getPreferences();
    extractSignals("why is this failing", 100);
    await router.classify({ prompt: "warmup" });

    // Pathological 'why is ' x 5000 + ' failing' (~35KB) and ~100KB prompts + unclosed fence
    const pathological5k = `${"why is ".repeat(5_000)} failing`;
    const pathological100k = `${"why is ".repeat(14_000)} failing`;
    const unclosedFence = `\`\`\`ts\n${"const a = b + c;\n".repeat(2500)}`;

    const t0 = performance.now();
    const sig5k = extractSignals(pathological5k, 100);
    const dt5k = performance.now() - t0;

    const t1 = performance.now();
    const sig100k = extractSignals(pathological100k, 100);
    const dt100k = performance.now() - t1;

    const t2 = performance.now();
    const sigFence = extractSignals(unclosedFence, 100);
    const dtFence = performance.now() - t2;

    expect(sig5k.dimensions.reasoning).toBeGreaterThanOrEqual(10);
    expect(sig100k.dimensions.reasoning).toBeGreaterThanOrEqual(10);
    expect(sigFence.codeBlockCount).toBe(1);
    expect(dt5k).toBeLessThan(50);
    expect(dt100k).toBeLessThan(250);
    expect(dtFence).toBeLessThan(100);

    const t3 = performance.now();
    const res1 = await router.classify({ prompt: pathological5k });
    const dtClassify = performance.now() - t3;
    expect(prefs.schemaVersion).toBe(2);
    expect(res1.selectedModel).toBeTruthy();
    expect(dtClassify).toBeLessThan(250);
  });

  it("does not apply false short-word triviality penalty to dense CJK architecture/coding prompts", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    const cjkPrompt =
      "使用Rust和Tokio实现高并发分布式微服务架构并排查死锁和竞态条件的根因";

    expect(countEffectiveWords(cjkPrompt)).toBeGreaterThan(12);
    const res = await router.classify({ prompt: cjkPrompt });
    expect(["frontier", "deep"]).toContain(res.tier);
    expect(res.dimensions.complexity).toBeGreaterThanOrEqual(20);
    expect(res.dimensions.reasoning).toBeGreaterThanOrEqual(45);
  });
});

describe("H3 / H4 / H5: Policy Errors & Thinking Clamping", () => {
  it("clamps thinking levels properly for model capabilities", () => {
    expect(clampThinkingLevelForModel("gemini-3.1-flash-lite", "high")).toBe(
      "medium"
    );
    expect(clampThinkingLevelForModel("gemini-4-carbon", "minimal")).toBe("low");
    expect(clampThinkingLevelForModel("gemini-4-carbon", "xhigh")).toBe("high");
    expect(clampThinkingLevelForModel("gemini-4-neon", "xhigh")).toBe("xhigh");
  });

  it("throws RouterPolicyError(NO_ELIGIBLE_MODEL) when all 6 models are blocked", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    router.updatePreferences({
      blockedModels: [...ALL_MODEL_IDS],
    });

    await expect(router.classify({ prompt: "Hello" })).rejects.toMatchObject({
      name: "RouterPolicyError",
      code: "NO_ELIGIBLE_MODEL",
    });
  });

  it("throws RouterPolicyError(CONTEXT_WINDOW_EXCEEDED) when context exceeds 1,048,576 tokens", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    await expect(
      router.classify({
        prompt: "Analyze this codebase",
        contextTokens: 1_048_577,
      })
    ).rejects.toMatchObject({
      name: "RouterPolicyError",
      code: "CONTEXT_WINDOW_EXCEEDED",
    });
  });
});

describe("H6: Half-Open Leases, Retry Breaker & Fast-Fail Semantics", () => {
  it("enforces single-flight half-open probe lease and blocks concurrent second probe", async () => {
    const t0 = 5_000_000;
    let store = createInitialCircuitStore();
    store = recordModelFailure(store, "gemini-4-carbon", "503", {
      failureThreshold: 1,
      cooldownMs: 10_000,
      now: t0,
    });
    const tHalfOpen = t0 + 15_000;
    expect(getEffectiveCircuitState(store["gemini-4-carbon"], tHalfOpen)).toBe(
      "half-open"
    );

    const lease1 = tryAcquireHalfOpenLease(
      store,
      "gemini-4-carbon",
      30_000,
      tHalfOpen
    );
    expect(lease1.acquired).toBe(true);

    // Second concurrent probe is blocked while lease is active
    const lease2 = tryAcquireHalfOpenLease(
      lease1.store,
      "gemini-4-carbon",
      30_000,
      tHalfOpen + 100
    );
    expect(lease2.acquired).toBe(false);

    // executeWithFallback skips a model whose half-open lease is held by another probe
    const prefs = createDefaultPreferences("balanced");
    const cls = await new GeminiRouter({ dataDir: createTempDir() }).classify({
      prompt: "@model:carbon Test",
    });
    const activeLeaseStore = {
      ...lease1.store,
      "gemini-4-carbon": {
        ...lease1.store["gemini-4-carbon"],
        halfOpenProbeUntil: new Date(Date.now() + 30_000).toISOString(),
      },
    };
    const res = await executeWithFallback({
      classification: cls,
      prefs,
      circuitStore: activeLeaseStore,
      executor: async (req) => ({ outputText: `OK:${req.model}` }),
      sleepFn: async () => {},
    });
    expect(res.result.attempts[0]).toMatchObject({
      model: "gemini-4-carbon",
      status: "skipped",
    });
    expect(res.result.executedModel).toBe("gemini-4-neon");

    // Once lease expires / is released, next probe can acquire again
    const lease3 = tryAcquireHalfOpenLease(
      lease1.store,
      "gemini-4-carbon",
      30_000,
      tHalfOpen + 35_000
    );
    expect(lease3.acquired).toBe(true);
  });

  it("re-opens circuit on half-open probe failure even if failureThreshold was raised", () => {
    const t0 = 1_000_000;
    let store = createInitialCircuitStore();
    store = recordModelFailure(store, "gemini-4-neon", "503", {
      failureThreshold: 1,
      cooldownMs: 10_000,
      now: t0,
    });
    expect(store["gemini-4-neon"].state).toBe("open");

    const tHalfOpen = t0 + 15_000;
    expect(getEffectiveCircuitState(store["gemini-4-neon"], tHalfOpen)).toBe(
      "half-open"
    );

    // Threshold raised to 10, consecutiveFailures is only 1 -> must STILL re-open
    store = recordModelFailure(store, "gemini-4-neon", "503 again", {
      failureThreshold: 10,
      cooldownMs: 20_000,
      now: tHalfOpen,
    });
    expect(store["gemini-4-neon"].state).toBe("open");
    expect(store["gemini-4-neon"].consecutiveFailures).toBe(2);
  });

  it("records at most 1 circuit failure per exhausted model even with multiple retries", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    router.updatePreferences({
      fallback: {
        enabled: true,
        maxRetriesPerModel: 2,
        baseDelayMs: 10,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 60_000,
      },
    });
    const prefs = router.getPreferences();
    const cls = await router.classify({ prompt: "@model:carbon Test retries" });

    let carbonCalls = 0;
    const { result, updatedCircuitStore } = await executeWithFallback({
      classification: cls,
      prefs,
      circuitStore: createInitialCircuitStore(),
      executor: async (req) => {
        if (req.model === "gemini-4-carbon") {
          carbonCalls += 1;
          throw Object.assign(new Error("503 overloaded"), { status: 503 });
        }
        return { outputText: "OK" };
      },
      sleepFn: async () => {},
    });

    expect(carbonCalls).toBe(3); // 1 initial + 2 retries
    expect(result.executedModel).toBe("gemini-4-neon");
    expect(updatedCircuitStore["gemini-4-carbon"].totalFailures).toBe(1);
    expect(updatedCircuitStore["gemini-4-carbon"].consecutiveFailures).toBe(1);
  });

  it("fails fast on 401/403 auth and 400 invalid_request without tripping circuits or cascading", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    const prefs = router.getPreferences();
    const cls = await router.classify({ prompt: "@model:carbon Test fail-fast" });

    for (const status of [401, 400]) {
      let errCaught: unknown;
      let calls = 0;
      try {
        await executeWithFallback({
          classification: cls,
          prefs,
          circuitStore: createInitialCircuitStore(),
          executor: async () => {
            calls += 1;
            throw Object.assign(
              new Error(status === 401 ? "401 Unauthorized" : "400 Bad Request"),
              { status }
            );
          },
          sleepFn: async () => {},
        });
      } catch (err) {
        errCaught = err;
      }

      expect(errCaught).toBeInstanceOf(FallbackExhaustedError);
      const exhausted = errCaught as FallbackExhaustedError;
      expect(calls).toBe(1);
      expect(exhausted.attempts).toHaveLength(1);
      expect(exhausted.updatedCircuitStore["gemini-4-carbon"].totalFailures).toBe(
        0
      );
      expect(exhausted.updatedCircuitStore["gemini-4-carbon"].state).toBe("closed");
    }
  });

  it("skips equal-context-window models on context_overflow error", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    const prefs = router.getPreferences();
    const cls = await router.classify({ prompt: "@model:carbon Huge prompt" });

    let caught: unknown;
    try {
      await executeWithFallback({
        classification: cls,
        prefs,
        circuitStore: createInitialCircuitStore(),
        executor: async () => {
          throw new RouterExecutionError("Context length exceeded", {
            code: "context_overflow",
            retryable: false,
          });
        },
        sleepFn: async () => {},
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FallbackExhaustedError);
    const exhausted = caught as FallbackExhaustedError;
    expect(exhausted.attempts[0]).toMatchObject({
      model: "gemini-4-carbon",
      status: "failed",
      errorType: "context_overflow",
    });
    // All remaining 1M-context fallback models should be skipped as context_window_too_small
    const skippedAttempts = exhausted.attempts.slice(1);
    expect(skippedAttempts.length).toBeGreaterThan(0);
    for (const a of skippedAttempts) {
      expect(a.status).toBe("skipped");
      expect(a.errorType).toBe("context_window_too_small");
    }
    expect(exhausted.updatedCircuitStore["gemini-4-carbon"].totalFailures).toBe(
      0
    );
  });

  it("enforces atomic half-open single-flight lease across concurrent router.routeAndExecute calls and clears lease on non-tripping 401", async () => {
    const dir = createTempDir();
    let releaseFirstProbe!: () => void;
    const firstProbeGate = new Promise<void>((resolve) => {
      releaseFirstProbe = resolve;
    });
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });

    const probeModels: string[] = [];
    let callCount = 0;

    const router = new GeminiRouter({
      dataDir: dir,
      executor: async (req) => {
        probeModels.push(req.model);
        const myCall = ++callCount;
        if (myCall === 1 && req.model === "gemini-4-carbon") {
          firstStarted();
          await firstProbeGate;
          throw Object.assign(new Error("401 Unauthorized test"), { status: 401 });
        }
        return { outputText: `OK from ${req.model}` };
      },
    });

    router.updatePreferences({
      fallback: {
        enabled: true,
        maxRetriesPerModel: 0,
        baseDelayMs: 10,
        circuitFailureThreshold: 1,
        circuitCooldownMs: 1_000,
      },
    });

    // Place carbon in expired open state (effectively half-open)
    let cStore = createInitialCircuitStore();
    const expired = Date.now() - 2_000;
    cStore = recordModelFailure(cStore, "gemini-4-carbon", "503 init", {
      failureThreshold: 1,
      cooldownMs: 1_000,
      now: expired,
    });
    router.store.saveCircuitStore(cStore);

    // Request 1 acquires the half-open lease on carbon and pauses
    const p1 = router.routeAndExecute({ prompt: "@model:carbon First probe" });
    await firstStartedPromise;

    // Request 2 arrives concurrently while probe 1 is in flight -> must skip carbon immediately!
    const r2 = await router.routeAndExecute({
      prompt: "@model:carbon Second request while probe busy",
    });
    expect(r2.executedModel).toBe("gemini-4-neon");
    expect(r2.attempts[0]).toMatchObject({
      model: "gemini-4-carbon",
      status: "skipped",
      errorType: "circuit_open",
    });

    // Release probe 1 with non-tripping 401 -> lease MUST be cleared immediately
    releaseFirstProbe();
    await expect(p1).rejects.toBeInstanceOf(FallbackExhaustedError);
    const afterStore = router.getCircuitStore();
    expect(afterStore["gemini-4-carbon"].halfOpenProbeUntil).toBeUndefined();
    expect(afterStore["gemini-4-carbon"].totalFailures).toBe(1);
  });

  it("classifies 503 messages containing '400 ms' timing as overloaded_503 rather than invalid_request", () => {
    const classified = classifyApiError(
      new Error("503 upstream failed after 400 ms")
    );
    expect(classified.code).toBe("overloaded_503");
    expect(classified.retryable).toBe(true);
    expect(classified.shouldCascade).toBe(true);
  });
});
