import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { estimateContextTokens } from "../src/classifier/tokenizer.js";
import { GeminiRouter } from "../src/router/index.js";

const tempDirs: string[] = [];

function createTempRouter(): GeminiRouter {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-cls-"));
  tempDirs.push(dir);
  return new GeminiRouter({ dataDir: dir });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Dynamic Prompt Classifier", () => {
  it("routes simple greetings and quick lookups to lite tier (Antigravity gemini-4-hydrogen-low & API gemini-3.5-flash-lite)", async () => {
    const router = createTempRouter();
    const prompts = [
      "Hi, how are you?",
      "What is the HTTP status code for Not Found?",
      "Translate 'Good morning' to Japanese.",
      "Format these 3 names as a JSON array: Alice, Bob, Charlie.",
      "Summarize briefly what DNS does.",
    ];

    for (const prompt of prompts) {
      const res = await router.classify({ prompt });
      expect(res.tier).toBe("lite");
      expect(res.selectedModel).toBe("gemini-4-hydrogen");
      expect(res.agyVariantId).toBe("gemini-4-hydrogen-low");
      expect(res.selectedModelDisplay).toBe("GEMINI 4 HYDROGEN");
      expect(res.selectedModelDisplay).not.toContain("-");
      expect(["minimal", "low"]).toContain(res.thinkingLevel);
      expect(res.subagentTarget).toBe("router-balanced");
      expect(res.costEstimate.savingsPercent).toBeGreaterThan(50);
    }

    router.updatePreferences({ catalogSource: "gemini-api" });
    for (const prompt of prompts) {
      const res = await router.classify({ prompt });
      expect(res.tier).toBe("lite");
      expect(res.selectedModel).toBe("gemini-3.5-flash-lite");
      expect(res.selectedModelDisplay).toBe("GEMINI 3.5 FLASH LITE");
      expect(res.subagentTarget).toBe("router-fast");
      expect(res.costEstimate.savingsPercent).toBeGreaterThan(80);
    }
  });

  it("routes standard coding and refactoring tasks to balanced tier (gemini-4-hydrogen)", async () => {
    const router = createTempRouter();
    const prompts = [
      "Implement a TypeScript rate limiter middleware with unit tests in Vitest.",
      "Refactor this Express route handler to validate query parameters with Zod and return 400 on invalid input.",
      "Write a SQL migration and Postgres index for a users table with email lookup and pagination.",
    ];

    for (const prompt of prompts) {
      const res = await router.classify({ prompt });
      expect(["balanced", "frontier"]).toContain(res.tier);
      expect(res.dimensions.coding).toBeGreaterThanOrEqual(25);
      expect(res.costEstimate.savingsPercent).toBeGreaterThan(0);
    }
  });

  it("routes complex architecture, concurrency, and formal proofs to frontier/deep tier", async () => {
    const router = createTempRouter();
    const proofPrompt =
      "Prove linearizability and diagnose subtle race conditions and memory barriers in a Raft consensus state machine, including a formal threat model.";
    const resProof = await router.classify({ prompt: proofPrompt });
    expect(["frontier", "deep"]).toContain(resProof.tier);
    expect(["gemini-4-neon", "gemini-4-carbon"]).toContain(resProof.selectedModel);
    expect(resProof.dimensions.reasoning).toBeGreaterThanOrEqual(68);
    expect(resProof.subagentTarget).toBe("router-reasoning");

    const securityPrompt = [
      "Perform an exhaustive security audit and architectural design for a multi-tenant OAuth + WebAssembly plugin sandbox.",
      "Requirements:",
      "1. Prevent SSRF, XSS, CSRF, and privilege escalation across tenants.",
      "2. Guarantee idempotent event delivery with distributed lock invariants.",
      "3. Analyze cryptographic key rotation edge cases and trade-offs.",
      "4. Provide step-by-step migration plan and acceptance criteria.",
    ].join("\n");
    const resSec = await router.classify({ prompt: securityPrompt });
    expect(resSec.tier).toBe("deep");
    expect(resSec.selectedModel).toBe("gemini-4-carbon");
    expect(["medium", "high"]).toContain(resSec.thinkingLevel);
  });

  it("applies Peak-Escalation Guard for short-but-hard mathematical/concurrency prompts", async () => {
    const router = createTempRouter();
    const res = await router.classify({
      prompt:
        "Prove by induction that this lock-free atomic ring buffer has no deadlock or race condition.",
    });
    expect(["frontier", "deep"]).toContain(res.tier);
    expect(res.peakEscalationReason).toBeTruthy();
    expect(["gemini-4-neon", "gemini-4-carbon"]).toContain(res.selectedModel);
  });

  it("scales context dimension and model suitability with large token counts", async () => {
    const router = createTempRouter();
    const lowCtx = await router.classify({
      prompt: "Summarize this log line.",
      contextTokens: 300,
    });
    const highCtx = await router.classify({
      prompt: "Synthesize all findings across the entire codebase and check every module.",
      contextTokens: 250_000,
    });

    expect(lowCtx.dimensions.context).toBeLessThan(20);
    expect(highCtx.dimensions.context).toBeGreaterThanOrEqual(80);
    expect(highCtx.totalContextTokens).toBe(250_000);
    expect(["balanced", "frontier", "deep"]).toContain(highCtx.tier);
  });

  it("elevates coding difficulty when stack traces or multi-line code blocks are present", async () => {
    const router = createTempRouter();
    const codePrompt = [
      "Why does this Rust async worker deadlock under contention? Diagnose root cause:",
      "```rust",
      "async fn process(lock: Arc<Mutex<State>>) {",
      "  let guard = lock.lock().await;",
      "  tokio::time::sleep(Duration::from_millis(50)).await;",
      "  nested_call(lock.clone()).await;",
      "}",
      "```",
      "Error: panic: deadlock detected at src/worker.rs:42:10",
    ].join("\n");

    const res = await router.classify({ prompt: codePrompt });
    expect(res.dimensions.coding).toBeGreaterThanOrEqual(60);
    expect(res.dimensions.reasoning).toBeGreaterThanOrEqual(45);
    expect(["frontier", "deep"]).toContain(res.tier);
  });

  it("estimates tokens higher for dense code than plain prose", () => {
    const prose = estimateContextTokens({
      prompt: "Please explain how caching improves web performance.",
    });
    const code = estimateContextTokens({
      prompt: "```ts\nconst map = new Map<string, Array<{ id: number; ok: boolean }>>();\n```",
    });
    expect(prose.promptTokens).toBeGreaterThan(5);
    expect(code.promptTokens).toBeGreaterThan(15);
  });

  it("records telemetry accurately into analytics summary", async () => {
    const router = createTempRouter();
    await router.classify({ prompt: "Hello!" }, { recordTelemetry: true });
    await router.classify(
      { prompt: "Prove theorem and design a distributed consensus protocol." },
      { recordTelemetry: true }
    );

    const analytics = router.getAnalytics(10);
    expect(analytics.totalRouted).toBe(2);
    expect(analytics.recentDecisions).toHaveLength(2);
    expect(analytics.averageSavingsPercent).toBeGreaterThan(0);
  });
});
