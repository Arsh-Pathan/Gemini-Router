import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyBudgetSpend,
  createInitialBudgetLedger,
  evaluateBudget,
  rolloverBudgetLedger,
  RouterBudgetExceededError,
} from "../src/router/budget.js";
import { applySessionHysteresis } from "../src/router/hysteresis.js";
import { GeminiRouter } from "../src/router/index.js";
import { createDefaultPreferences } from "../src/router/preferences.js";
import {
  evaluateCustomRouterHook,
  evaluateDeclarativeRules,
} from "../src/router/rules.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "gemini-router-hrb-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Session Hysteresis & Momentum", () => {
  it("retains higher tier on short follow-up ('Now fix line 42') after deep/frontier turn", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    const sessionId = "sess-momentum-1";

    const turn1 = await router.classify({
      sessionId,
      prompt:
        "Prove linearizability and perform a security audit with threat modeling for a Raft distributed consensus protocol.",
    });
    expect(["frontier", "deep"]).toContain(turn1.tier);

    const turn2 = await router.classify({
      sessionId,
      prompt: "Now fix line 42",
    });
    expect(turn2.hysteresisApplied).toBe(true);
    expect(turn2.tier).toBe(turn1.tier);
    expect(turn2.selectedModel).toBe(turn1.selectedModel);
  });

  it("breaks momentum cleanly to lite on explicit trivial interrupt ('Thanks!')", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    const sessionId = "sess-trivial-break";

    const turn1 = await router.classify({
      sessionId,
      prompt:
        "Prove theorem by induction and analyze cryptographic threat model invariants.",
    });
    expect(["frontier", "deep"]).toContain(turn1.tier);

    const interrupt = await router.classify({
      sessionId,
      prompt: "Thanks!",
    });
    expect(interrupt.hysteresisApplied).toBe(false);
    expect(interrupt.tier).toBe("lite");
    expect(interrupt.selectedModel).toBe("gemini-4-hydrogen");

    // In a fresh/lite-momentum session, 'Translate hello to Spanish' also routes to lite
    const translate = await router.classify({
      sessionId,
      prompt: "Translate hello to Spanish",
    });
    expect(translate.tier).toBe("lite");
  });

  it("decays sticky turns after configured stickyTurns", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    router.updatePreferences({
      hysteresis: {
        enabled: true,
        stickyTurns: 1,
        scoreMargin: 6,
        shortFollowUpMaxWords: 18,
        sessionTtlMs: 600_000,
      },
    });
    const sessionId = "sess-decay";

    const t1 = await router.classify({
      sessionId,
      prompt:
        "Prove linearizability and perform a comprehensive security audit of our distributed lock protocol.",
    });
    expect(t1.tier).toBe("deep");

    // Turn 2: stickyRemaining was 1 -> retained, decrements to 0
    const t2 = await router.classify({
      sessionId,
      prompt: "Now fix line 42",
    });
    expect(t2.hysteresisApplied).toBe(true);
    expect(t2.tier).toBe("deep");

    // Turn 3: stickyRemaining is now 0 -> decays cleanly to lite
    const t3 = await router.classify({
      sessionId,
      prompt: "Now check line 43",
    });
    expect(t3.hysteresisApplied).toBe(false);
    expect(t3.tier).toBe("lite");
  });

  it("ignores expired session momentum beyond sessionTtlMs", () => {
    const nowMs = 2_000_000;
    const expiredRes = applySessionHysteresis({
      computedTier: "lite",
      weightedScore: 10,
      thresholds: { balanced: 24, frontier: 52, deep: 76 },
      config: {
        enabled: true,
        scoreMargin: 6,
        stickyTurns: 2,
        shortFollowUpMaxWords: 18,
        sessionTtlMs: 60_000,
      },
      previous: {
        lastTier: "deep",
        lastModel: "gemini-4-carbon",
        lastScore: 85,
        stickyRemaining: 2,
        updatedAt: new Date(nowMs - 65_000).toISOString(),
      },
      wordCount: 4,
      isExplicitTrivial: false,
      nowMs,
    });
    expect(expiredRes.applied).toBe(false);
    expect(expiredRes.tier).toBe("lite");
  });

  it("applies dead-zone boundary score margin hysteresis around tier thresholds", () => {
    const nowMs = 3_000_000;
    const baseParams = {
      computedTier: "lite" as const,
      thresholds: { balanced: 24, frontier: 52, deep: 76 },
      config: {
        enabled: true,
        scoreMargin: 6,
        stickyTurns: 2,
        shortFollowUpMaxWords: 16,
        sessionTtlMs: 600_000,
      },
      previous: {
        lastTier: "balanced" as const,
        lastModel: "gemini-4-hydrogen" as const,
        lastScore: 30,
        stickyRemaining: 2,
        updatedAt: new Date(nowMs - 5_000).toISOString(),
      },
      wordCount: 30, // > shortFollowUpMaxWords so only score margin can trigger
      isExplicitTrivial: false,
      nowMs,
    };

    // Score 21 is within +/- 6 of balanced=24 -> holds balanced
    const insideMargin = applySessionHysteresis({
      ...baseParams,
      weightedScore: 21,
    });
    expect(insideMargin.applied).toBe(true);
    expect(insideMargin.tier).toBe("balanced");

    // Score 15 is 9 points below 24 (> 6) -> drops to lite
    const outsideMargin = applySessionHysteresis({
      ...baseParams,
      weightedScore: 15,
    });
    expect(outsideMargin.applied).toBe(false);
    expect(outsideMargin.tier).toBe("lite");
  });

  it("never holds back upward escalation from lite to balanced inside the boundary margin", async () => {
    const nowMs = 4_000_000;
    const upward = applySessionHysteresis({
      computedTier: "balanced",
      weightedScore: 25,
      thresholds: { balanced: 24, frontier: 52, deep: 76 },
      config: {
        enabled: true,
        scoreMargin: 6,
        stickyTurns: 2,
        shortFollowUpMaxWords: 18,
        sessionTtlMs: 600_000,
      },
      previous: {
        lastTier: "lite",
        lastModel: "gemini-4-hydrogen",
        lastScore: 4,
        stickyRemaining: 2,
        updatedAt: new Date(nowMs - 1_000).toISOString(),
      },
      wordCount: 1,
      isExplicitTrivial: false,
      nowMs,
    });
    expect(upward.applied).toBe(false);
    expect(upward.tier).toBe("balanced");

    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    const sessionId = "sess-upward-after-lite";
    const technicalContext = [
      "Refactor the TypeScript rate limiter middleware and circuit breaker state machine with Vitest unit tests.",
      "Updated concurrency edge-case tests for race conditions.",
    ].join("\n\n");

    const turn1 = await router.classify({
      sessionId,
      prompt: "make it shoter",
      transcriptContextTokens: 150_000,
      recentContextText: technicalContext,
    });
    expect(turn1.tier).toBe("lite");

    const turn2 = await router.classify({
      sessionId,
      prompt: "continue",
      transcriptContextTokens: 150_000,
      recentContextText: technicalContext,
    });
    expect(turn2.hysteresisApplied).toBe(false);
    expect(turn2.tier).toBe("balanced");
  });
});

describe("Declarative Rules, Category Routes & Custom JS Hooks", () => {
  it("evaluates declarative rules by priority descending, matching regex, minContextTokens, and maxWords while safely rejecting ReDoS patterns", () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    router.upsertRule({
      id: "low-prio",
      name: "Low priority incident match",
      enabled: true,
      priority: 10,
      match: { pattern: "incident", maxWords: 20 },
      action: { model: "gemini-4-hydrogen", thinkingLevel: "low" },
      reason: "Low priority rule",
    });

    expect(() =>
      router.upsertRule({
        id: "unsafe-redos",
        name: "Unsafe nested quantifier rule",
        enabled: true,
        priority: 999,
        match: { pattern: "(a+)+$" },
        action: { model: "gemini-4-carbon" },
      })
    ).toThrow();

    router.upsertRule({
      id: "high-prio",
      name: "High priority production incident",
      enabled: true,
      priority: 50,
      match: {
        pattern: "\\bincident\\b",
        minContextTokens: 1000,
        maxWords: 20,
      },
      action: { model: "gemini-4-carbon", thinkingLevel: "high" },
      reason: "Escalated critical incident",
    });

    const prefs = router.getPreferences();
    // Even if an unsafe rule exists in raw preferences, evaluateDeclarativeRules skips it safely
    const prefsWithInjectedUnsafe = {
      ...prefs,
      rules: [
        ...(prefs.rules ?? []),
        {
          id: "unsafe-redos",
          name: "Unsafe nested quantifier rule",
          enabled: true,
          priority: 999,
          match: { pattern: "(a+)+$" },
          action: { model: "gemini-4-carbon" as const },
        },
      ],
    };
    const matchedHigh = evaluateDeclarativeRules({
      prompt: "Triage payment incident aaaaaaaaaaaaaaaaaaaaa!",
      cleanedPrompt: "Triage payment incident aaaaaaaaaaaaaaaaaaaaa!",
      routeCategory: "default",
      totalContextTokens: 2000,
      wordCount: 4,
      prefs: prefsWithInjectedUnsafe,
    });
    expect(matchedHigh?.ruleId).toBe("high-prio");
    expect(matchedHigh?.model).toBe("gemini-4-carbon");
    expect(matchedHigh?.thinkingLevel).toBe("high");

    // When context < 1000, high-prio doesn't match, falls through to low-prio
    const matchedLow = evaluateDeclarativeRules({
      prompt: "Triage payment incident",
      cleanedPrompt: "Triage payment incident",
      routeCategory: "default",
      totalContextTokens: 200,
      wordCount: 3,
      prefs,
    });
    expect(matchedLow?.ruleId).toBe("low-prio");
    expect(matchedLow?.model).toBe("gemini-4-hydrogen");

    // Deleting rule removes it
    const remaining = router.deleteRule("high-prio");
    expect(remaining.some((r) => r.id === "high-prio")).toBe(false);
  });

  it("supports CCR-style categoryRoutes including longContextThreshold", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    router.updatePreferences({
      catalogSource: "all",
      longContextThreshold: 40_000,
      categoryRoutes: {
        background: "gemini-3.1-flash-lite",
        think: "gemini-4-carbon",
        longContext: "gemini-4-neon",
      },
    });

    const bgRes = await router.classify({
      prompt: "Summarize the following release notes briefly.",
    });
    expect(bgRes.matchedRuleId).toBe("category:background");
    expect(bgRes.selectedModel).toBe("gemini-3.1-flash-lite");

    const thinkRes = await router.classify({
      prompt: "Explain the trade-offs of Raft consensus vs Paxos.",
    });
    expect(thinkRes.matchedRuleId).toBe("category:think");
    expect(thinkRes.selectedModel).toBe("gemini-4-carbon");

    const longRes = await router.classify({
      prompt: "Hello there",
      contextTokens: 45_000,
    });
    expect(longRes.matchedRuleId).toBe("category:longContext");
    expect(longRes.selectedModel).toBe("gemini-4-neon");
  });

  it("executes valid custom JS router hook (.mjs) and fails open on slow hook timeout", async () => {
    const dir = createTempDir();
    const fastHookPath = path.join(dir, "fast-hook.mjs");
    const slowHookPath = path.join(dir, "slow-hook.mjs");

    fs.writeFileSync(
      fastHookPath,
      `export default function route(ctx) {
        return { model: "argon", thinkingLevel: "high", reason: "Custom argon hook for " + ctx.routeCategory };
      }\n`,
      "utf8"
    );

    fs.writeFileSync(
      slowHookPath,
      `export default function route() {
        return new Promise((resolve) => {
          const t = setTimeout(() => resolve({ model: "carbon" }), 200);
          t.unref();
        });
      }\n`,
      "utf8"
    );

    const prefs = createDefaultPreferences("balanced");
    const baseContext = {
      prompt: "Say hi",
      cleanedPrompt: "Say hi",
      routeCategory: "default" as const,
      totalContextTokens: 20,
      wordCount: 2,
      prefs,
    };

    const fastRes = await evaluateCustomRouterHook({
      customRouterPath: fastHookPath,
      context: baseContext,
      timeoutMs: 500,
    });
    expect(fastRes).toEqual({
      model: "gemini-4-argon",
      tier: undefined,
      thinkingLevel: "high",
      ruleId: "custom-hook",
      reason: "Custom argon hook for default",
    });

    const slowRes = await evaluateCustomRouterHook({
      customRouterPath: slowHookPath,
      context: baseContext,
      timeoutMs: 25,
    });
    expect(slowRes).toBeNull();
  });
});

describe("Budget Governance & Ledger Rollover", () => {
  it("applies soft_downgrade (>= 80% utilization) to step down deep/frontier tiers", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    router.updateBudget({
      enabled: true,
      dailyLimitUsd: 10,
      monthlyLimitUsd: 100,
      softLimitRatio: 0.8,
      hardAction: "downgrade",
    });
    router.store.recordBudgetSpend(8.5, 10_000); // 85% daily utilization

    const res = await router.classify({
      prompt:
        "Prove linearizability and perform a security audit with formal threat model for distributed consensus.",
    });
    expect(res.budgetAction).toBe("soft_downgrade");
    // Deep tier stepped down to frontier
    expect(res.tier).toBe("frontier");
    expect(["gemini-4-neon", "gemini-4-argon"]).toContain(res.selectedModel);
  });

  it("forces cheapest eligible model on hard_downgrade (>= 100%, hardAction: 'downgrade')", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    router.updateBudget({
      enabled: true,
      dailyLimitUsd: 5,
      monthlyLimitUsd: 50,
      softLimitRatio: 0.8,
      hardAction: "downgrade",
    });
    router.store.recordBudgetSpend(5.0, 25_000); // 100%

    const res = await router.classify({
      prompt:
        "Prove theorem and design a distributed microservice architecture with cryptographic threat model.",
    });
    expect(res.budgetAction).toBe("hard_downgrade");
    expect(res.tier).toBe("lite");
    expect(res.selectedModel).toBe("gemini-4-hydrogen");
  });

  it("throws RouterBudgetExceededError in auto mode when blocked, but allows manual @model override", async () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });

    router.updateBudget({
      enabled: true,
      dailyLimitUsd: 2,
      monthlyLimitUsd: 20,
      softLimitRatio: 0.8,
      hardAction: "block",
    });
    router.store.recordBudgetSpend(2.5, 10_000); // > 100%

    await expect(
      router.classify({ prompt: "Hello" })
    ).rejects.toBeInstanceOf(RouterBudgetExceededError);

    const manualRes = await router.classify({
      prompt: "@model:carbon Explain Paxos",
    });
    expect(manualRes.overrideApplied).toBe(true);
    expect(manualRes.selectedModel).toBe("gemini-4-carbon");
    expect(manualRes.budgetAction).toBe("none");
  });

  it("rolls over dailySpendUsd on UTC day boundary and monthlySpendUsd on UTC month boundary", () => {
    const day1 = new Date("2026-06-30T23:55:00.000Z");
    const day2SameMonth = new Date("2026-06-30T23:59:00.000Z");
    const nextMonth = new Date("2026-07-01T00:05:00.000Z");

    let ledger = createInitialBudgetLedger(day1);
    ledger = applyBudgetSpend(ledger, 3.25, 1200, day1);
    expect(ledger.dailyDate).toBe("2026-06-30");
    expect(ledger.monthlyKey).toBe("2026-06");
    expect(ledger.dailySpendUsd).toBe(3.25);
    expect(ledger.monthlySpendUsd).toBe(3.25);

    // Same UTC day
    const sameDay = rolloverBudgetLedger(ledger, day2SameMonth);
    expect(sameDay.dailySpendUsd).toBe(3.25);
    expect(sameDay.monthlySpendUsd).toBe(3.25);

    // Rollover to next day within same month (test via June 1 -> June 2)
    const june1 = new Date("2026-06-01T10:00:00.000Z");
    const june2 = new Date("2026-06-02T00:01:00.000Z");
    let juneLedger = createInitialBudgetLedger(june1);
    juneLedger = applyBudgetSpend(juneLedger, 1.5, 500, june1);

    const rolledDay = rolloverBudgetLedger(juneLedger, june2);
    expect(rolledDay.dailyDate).toBe("2026-06-02");
    expect(rolledDay.dailySpendUsd).toBe(0);
    expect(rolledDay.dailyTokens).toBe(0);
    expect(rolledDay.monthlyKey).toBe("2026-06");
    expect(rolledDay.monthlySpendUsd).toBe(1.5);
    expect(rolledDay.monthlyTokens).toBe(500);

    // Rollover across UTC month boundary
    const rolledMonth = rolloverBudgetLedger(ledger, nextMonth);
    expect(rolledMonth.dailyDate).toBe("2026-07-01");
    expect(rolledMonth.monthlyKey).toBe("2026-07");
    expect(rolledMonth.dailySpendUsd).toBe(0);
    expect(rolledMonth.monthlySpendUsd).toBe(0);
    expect(rolledMonth.dailyTokens).toBe(0);
    expect(rolledMonth.monthlyTokens).toBe(0);

    // evaluateBudget respects rollover automatically
    const evalRolled = evaluateBudget(
      {
        enabled: true,
        dailyLimitUsd: 2,
        monthlyLimitUsd: 20,
        softLimitRatio: 0.8,
        hardAction: "block",
      },
      ledger,
      0,
      nextMonth
    );
    expect(evalRolled.action).toBe("none");
    expect(evalRolled.dailyUtilization).toBe(0);
  });

  it("wires attachedFiles and lowered longContextThreshold accurately into router.classify and custom hook", async () => {
    const dir = createTempDir();
    const hookFile = path.join(dir, "inspect-hook.mjs");
    fs.writeFileSync(
      hookFile,
      `export default function route(ctx) {
        if (ctx.routeCategory === "longContext" && ctx.dimensions.context < 40) {
          return { model: "argon", reason: "low_threshold_long_context" };
        }
        return null;
      }`,
      "utf8"
    );

    const router = new GeminiRouter({ dataDir: dir });
    router.updatePreferences({
      catalogSource: "all",
      longContextThreshold: 2_000,
      customRouterPath: hookFile,
    });

    const res = await router.classify({
      prompt: "Summarize this module",
      contextTokens: 3_000,
      attachedFiles: 0,
    });
    expect(res.selectedModel).toBe("gemini-4-argon");
    expect(res.matchedRuleId).toBe("custom-hook");
    // Ensure longContextThreshold (2000) was NOT passed as attachedFiles (no false +25 context bonus)
    expect(res.dimensions.context).toBeLessThan(20);
  });

  it("rejects counted nested quantifier ReDoS patterns in preference validation", () => {
    const dir = createTempDir();
    const router = new GeminiRouter({ dataDir: dir });
    expect(() =>
      router.upsertRule({
        id: "redos-counted",
        name: "Unsafe Counted Quantifier",
        enabled: true,
        priority: 10,
        match: { pattern: "(a+){2,}" },
        action: { model: "gemini-4-argon" },
      })
    ).toThrow();
  });
});
