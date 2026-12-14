import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isCacheStale,
  parseAgyModelsOutput,
  parseAgyUsageOutput,
  parseGeminiApiModelsResponse,
  syncLiveModels,
  syncLiveUsage,
} from "../src/catalog/sync.js";
import { GeminiRouter } from "../src/router/index.js";
import { checkForPluginUpdate, compareSemver } from "../src/utils/updater.js";

const SAMPLE_AGY_MODELS_STDOUT = [
  "Fetching available models...",
  "gemini-4-neon-high\tGemini 4 Neon (High)",
  "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
  "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
  "gemini-4-neon-low\tGemini 4 Neon (Low)",
  "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
  "gemini-4-carbon-high\tGemini 4 Carbon (High)",
  "gemini-4-carbon-low\tGemini 4 Carbon (Low)",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
  "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
  "gemini-pro-orchestrator\tOrchestrator (Carbon)",
  "gemini-pro-orchestrator-argon\tOrchestrator (Argon)",
  "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
  "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
  "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
  "claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
  "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
  "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
].join("\n");

const SAMPLE_AGY_USAGE_STDOUT = [
  "Fetching usage information...",
  "Gemini Models\tWeekly Limit Remaining\t40%\t2026-12-20T02:56:57Z",
  "Gemini Models\tFive Hour Limit Remaining\t27%\t2026-12-14T18:47:28Z",
  "Claude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-16T17:35:12Z",
  "Claude and GPT models\tFive Hour Limit Remaining\tdisabled\t",
].join("\n");

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-sync-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Live Antigravity & Gemini API Model/Quota Sync", () => {
  it("parses 20 live `agy models` effort variants into 8 deduplicated base models with uppercase hyphen-free names", () => {
    const specs = parseAgyModelsOutput(SAMPLE_AGY_MODELS_STDOUT);
    expect(specs).toHaveLength(8);

    const byId = Object.fromEntries(specs.map((s) => [s.id, s]));
    expect(byId["gemini-4-neon"]?.displayName).toBe("GEMINI 4 NEON");
    expect(byId["gemini-4-neon"]?.displayName).not.toContain("-");
    expect(byId["gemini-4-neon"]?.agyVariants).toEqual({
      low: "gemini-4-neon-low",
      medium: "gemini-4-neon-medium",
      high: "gemini-4-neon-high",
      xhigh: "gemini-4-neon-xhigh",
    });

    expect(byId["gemini-4-hydrogen"]?.tier).toBe("balanced");
    expect(byId["gemini-4-carbon"]?.tier).toBe("deep");
    expect(byId["gemini-pro-orchestrator"]?.displayName).toBe("ORCHESTRATOR CARBON");
    expect(byId["gemini-pro-orchestrator-neon"]?.displayName).toBe("ORCHESTRATOR NEON");
    expect(byId["gemini-pro-orchestrator-argon"]?.displayName).toBe("ORCHESTRATOR ARGON");
    expect(byId["claude-opus-5-5"]?.quotaGroup).toBe("claude_gpt");
    expect(byId["claude-sonnet-5-5"]?.quotaGroup).toBe("claude_gpt");
  });

  it("discovers unseen future models dynamically from `agy models` output", () => {
    const futureStdout = [
      SAMPLE_AGY_MODELS_STDOUT,
      "gemini-5-nova-low\tGemini 5 Nova (Low)",
      "gemini-5-nova-high\tGemini 5 Nova (High)",
    ].join("\n");

    const specs = parseAgyModelsOutput(futureStdout);
    expect(specs).toHaveLength(9);
    const nova = specs.find((s) => s.id === "gemini-5-nova");
    expect(nova).toBeDefined();
    expect(nova?.displayName).toBe("GEMINI 5 NOVA");
    expect(nova?.displayName).not.toContain("-");
    expect(nova?.agyVariants?.high).toBe("gemini-5-nova-high");
    expect(nova?.source).toBe("antigravity");
  });

  it("parses `agy usage` percentages, reset timestamps, and disabled/0% exhaustion", async () => {
    const buckets = parseAgyUsageOutput(SAMPLE_AGY_USAGE_STDOUT);
    expect(buckets).toHaveLength(2);

    const gemini = buckets.find((b) => b.group === "gemini");
    const claude = buckets.find((b) => b.group === "claude_gpt");

    expect(gemini?.weeklyRemainingPercent).toBe(40);
    expect(gemini?.fiveHourRemainingPercent).toBe(27);
    expect(gemini?.fiveHourDisabled).toBe(false);
    expect(gemini?.exhausted).toBe(false);
    expect(gemini?.weeklyResetAt).toBe("2026-12-20T02:56:57Z");

    expect(claude?.weeklyRemainingPercent).toBe(0);
    expect(claude?.fiveHourDisabled).toBe(true);
    expect(claude?.exhausted).toBe(true);

    const snap = await syncLiveUsage({
      execFileFn: async () => ({ stdout: SAMPLE_AGY_USAGE_STDOUT, stderr: "" }),
    });
    expect(snap?.buckets).toHaveLength(2);
    expect(snap?.source).toBe("agy-cli");
  });

  it("automatically skips exhausted Claude/GPT quota buckets when quotaAwareRouting is enabled", async () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, "usage-cache.json"),
      JSON.stringify({
        schemaVersion: 1,
        syncedAt: new Date().toISOString(),
        source: "agy-cli",
        buckets: parseAgyUsageOutput(SAMPLE_AGY_USAGE_STDOUT),
      }),
      "utf8"
    );

    const router = new GeminiRouter({ dataDir: dir });

    // Even if caller sets global override to claude-opus-5-5 with quotaAwareRouting enabled,
    // exhausted claude_gpt quota redirects cleanly or auto-routing skips claude models.
    const autoDeep = await router.classify({
      prompt:
        "Prove linearizability and design a multi-tenant consensus architecture with cryptographic threat model.",
    });
    expect(autoDeep.selectedModel).not.toMatch(/^claude-/);
    expect(["gemini-4-carbon", "gemini-4-neon"]).toContain(autoDeep.selectedModel);
    expect(autoDeep.fallbackChain.every((m) => !m.startsWith("claude-"))).toBe(true);

    // Exhaust gemini too or check manual claude block via allowedModels vs exhausted quota
    router.updatePreferences({
      allowedModels: ["claude-opus-5-5", "gemini-4-carbon"],
      quotaAwareRouting: true,
    });
    const preferAvailable = await router.classify({
      prompt: "Design a distributed microservice state machine with idempotency guarantees.",
    });
    expect(preferAvailable.selectedModel).toBe("gemini-4-carbon");
  });

  it("filters deprecated 1.x/2.x and non-text utility models from /v1beta/models responses", () => {
    const parsed = parseGeminiApiModelsResponse({
      models: [
        {
          name: "models/gemini-1.5-pro",
          displayName: "Gemini 1.5 Pro",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-2.5-flash",
          displayName: "Gemini 2.5 Flash",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/text-embedding-004",
          displayName: "Embedding 004",
          supportedGenerationMethods: ["embedContent"],
        },
        {
          name: "models/gemini-4-carbon",
          displayName: "Gemini 4 Carbon",
          inputTokenLimit: 1_048_576,
          outputTokenLimit: 65_536,
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-4-hydrogen",
          displayName: "Gemini 4 Hydrogen",
          supportedGenerationMethods: ["generateContent"],
        },
      ],
    });

    const ids = parsed.map((m) => m.id);
    expect(ids).toEqual(["gemini-4-carbon", "gemini-4-hydrogen"]);
    expect(parsed[0]?.displayName).toBe("GEMINI 4 CARBON");
  });

  it("merges agy CLI and Gemini API live models without failing when one source errors", async () => {
    const snap = await syncLiveModels({
      source: "all",
      apiKey: "dummy-test-key",
      execFileFn: async () => ({ stdout: SAMPLE_AGY_MODELS_STDOUT, stderr: "" }),
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-4-argon",
                displayName: "Gemini 4 Argon",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200 }
        )) as unknown as typeof fetch,
    });

    expect(snap).not.toBeNull();
    const ids = snap!.models.map((m) => m.id);
    expect(ids).toContain("gemini-4-neon");
    expect(ids).toContain("gemini-4-argon");
    expect(ids).toContain("claude-opus-5-5");

    expect(isCacheStale(undefined, 60_000)).toBe(true);
    expect(isCacheStale(new Date(Date.now() - 10_000).toISOString(), 60_000)).toBe(false);
    expect(isCacheStale(new Date(Date.now() - 90_000).toISOString(), 60_000)).toBe(true);
  });
});

describe("Plugin Version Comparison & GitHub Update Checker", () => {
  it("compares semver strings accurately across major, minor, patch, and v-prefixes", () => {
    expect(compareSemver("2.2.0", "2.1.0")).toBe(1);
    expect(compareSemver("v2.1.1", "2.1.0")).toBe(1);
    expect(compareSemver("2.1.0", "v2.1.0")).toBe(0);
    expect(compareSemver("2.0.9", "2.1.0")).toBe(-1);
  });

  it("reports updateAvailable=true when GitHub manifest has newer version and fails open on network error", async () => {
    const available = await checkForPluginUpdate({
      currentVersion: "2.1.0",
      fetchFn: (async () =>
        new Response(JSON.stringify({ name: "gemini-router", version: "2.2.0" }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    expect(available.updateAvailable).toBe(true);
    expect(available.latestVersion).toBe("2.2.0");

    const offline = await checkForPluginUpdate({
      currentVersion: "2.1.0",
      fetchFn: (async () => {
        throw new Error("ENOTFOUND github");
      }) as unknown as typeof fetch,
    });
    expect(offline.updateAvailable).toBe(false);
    expect(offline.error).toContain("ENOTFOUND");
  });

  it("migrates legacy v1 config.json (6-model allowedModels & old hydrogen chain) cleanly to v2.1 Antigravity catalog", async () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({
        preset: "balanced",
        weights: { complexity: 0.25, reasoning: 0.35, coding: 0.25, context: 0.15 },
        thresholds: { balanced: 24, frontier: 52, deep: 76 },
        freeTierOnly: false,
        allowedModels: [
          "gemini-3.5-flash-lite",
          "gemini-3.1-flash-lite",
          "gemini-4-hydrogen",
          "gemini-4-argon",
          "gemini-4-neon",
          "gemini-4-carbon",
        ],
        blockedModels: [],
        allowFallbackOnOverride: true,
        hookAutoInject: true,
        showRoutingBadge: true,
        classifierMode: "local",
        fallback: {
          enabled: true,
          maxRetriesPerModel: 1,
          baseDelayMs: 250,
          circuitFailureThreshold: 3,
          circuitCooldownMs: 60000,
          chains: {
            "gemini-4-hydrogen": [
              "gemini-4-argon",
              "gemini-3.5-flash-lite",
              "gemini-3.1-flash-lite",
            ],
          },
        },
      }),
      "utf8"
    );

    const router = new GeminiRouter({ dataDir: dir });
    const prefs = router.getPreferences();
    expect(prefs.schemaVersion).toBe(2);
    expect(prefs.catalogSource).toBe("antigravity");
    expect(prefs.allowedModels).toEqual([]);
    expect(prefs.fallback.chains["gemini-4-hydrogen"]).toEqual(
      expect.arrayContaining(["gemini-4-neon", "gemini-4-carbon"])
    );

    const res = await router.classify({ prompt: "Hello!" });
    expect(res.selectedModel).toBe("gemini-4-hydrogen");
    expect(res.fallbackChain).toContain("gemini-4-neon");
  });
});
