import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { interactionsCreateMock } = vi.hoisted(() => ({
  interactionsCreateMock: vi.fn(),
}));

vi.mock("@google/genai", () => {
  return {
    GoogleGenAI: class MockGoogleGenAI {
      interactions = {
        create: interactionsCreateMock,
      };
    },
  };
});

import { refineWithDecisionApi } from "../src/classifier/decision-api.js";
import { classifyPromptCore } from "../src/classifier/engine.js";
import {
  classifyApiError,
  createInteractionsExecutor,
  RouterExecutionError,
} from "../src/router/executor.js";
import { createDefaultPreferences } from "../src/router/preferences.js";

let apiKeyCounter = 0;
function nextTestApiKey(): string {
  apiKeyCounter += 1;
  return `test-key-${apiKeyCounter}`;
}

beforeEach(() => {
  interactionsCreateMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Interactions Executor (@google/genai mocked)", () => {
  it("passes { maxRetries: 0, signal: AbortSignal, timeout } to client.interactions.create", async () => {
    interactionsCreateMock.mockResolvedValueOnce({
      id: "int-ok-1",
      status: "completed",
      output_text: "Hello from Gemini",
      usage: {
        total_input_tokens: 10,
        total_output_tokens: 5,
        total_tokens: 15,
      },
    });

    const executor = createInteractionsExecutor(nextTestApiKey());
    const res = await executor({
      model: "gemini-4-hydrogen",
      prompt: "Say hello",
      systemInstruction: "Be concise",
      thinkingLevel: "medium",
      timeoutMs: 12_345,
    });

    expect(res.outputText).toBe("Hello from Gemini");
    expect(res.interactionId).toBe("int-ok-1");
    expect(res.executedThinkingLevel).toBe("medium");
    expect(res.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });

    expect(interactionsCreateMock).toHaveBeenCalledTimes(1);
    expect(interactionsCreateMock).toHaveBeenCalledWith(
      {
        model: "gemini-4-hydrogen",
        input: "Say hello",
        system_instruction: "Be concise",
        generation_config: {
          thinking_level: "medium",
        },
      },
      {
        maxRetries: 0,
        timeout: 12_345,
        signal: expect.any(AbortSignal),
      }
    );
  });

  it("throws structured RouterExecutionError on interaction.status === 'failed' or 'incomplete'", async () => {
    interactionsCreateMock.mockResolvedValueOnce({
      id: "int-fail",
      status: "failed",
      output_text: "",
    });

    const executor = createInteractionsExecutor(nextTestApiKey());
    let failedErr: unknown;
    try {
      await executor({
        model: "gemini-4-carbon",
        prompt: "Test",
        thinkingLevel: "high",
      });
    } catch (err) {
      failedErr = err;
    }

    expect(failedErr).toBeInstanceOf(RouterExecutionError);
    expect((failedErr as RouterExecutionError).code).toBe("interaction_failed");
    expect((failedErr as RouterExecutionError).retryable).toBe(false);

    interactionsCreateMock.mockResolvedValueOnce({
      id: "int-inc",
      status: "incomplete",
      output_text: "",
    });

    let incompleteErr: unknown;
    try {
      await executor({
        model: "gemini-4-carbon",
        prompt: "Test",
        thinkingLevel: "high",
      });
    } catch (err) {
      incompleteErr = err;
    }

    expect(incompleteErr).toBeInstanceOf(RouterExecutionError);
    expect((incompleteErr as RouterExecutionError).code).toBe(
      "interaction_incomplete"
    );
    expect((incompleteErr as RouterExecutionError).retryable).toBe(true);
  });

  it("throws retryable empty_response when status is completed with empty text and no tool outputs", async () => {
    interactionsCreateMock.mockResolvedValueOnce({
      id: "int-empty",
      status: "completed",
      output_text: "   ",
      outputs: [{ type: "thought", text: "internal" }],
    });

    const executor = createInteractionsExecutor(nextTestApiKey());
    let caught: unknown;
    try {
      await executor({
        model: "gemini-4-argon",
        prompt: "Test",
        thinkingLevel: "medium",
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RouterExecutionError);
    expect((caught as RouterExecutionError).code).toBe("empty_response");
    expect((caught as RouterExecutionError).retryable).toBe(true);
  });

  it("retries with thinking_level='high' when 'xhigh' is rejected as invalid_argument and reports executedThinkingLevel='high'", async () => {
    const invalidThinkingErr = Object.assign(
      new Error("400 INVALID_ARGUMENT: thinking_level xhigh is not supported"),
      { status: 400 }
    );
    interactionsCreateMock
      .mockRejectedValueOnce(invalidThinkingErr)
      .mockResolvedValueOnce({
        id: "int-fallback-thinking",
        status: "completed",
        outputs: [{ type: "text", text: "Recovered at high thinking" }],
      });

    const executor = createInteractionsExecutor(nextTestApiKey());
    const res = await executor({
      model: "gemini-4-neon",
      prompt: "Prove soundness",
      thinkingLevel: "xhigh",
    });

    expect(interactionsCreateMock).toHaveBeenCalledTimes(2);
    expect(interactionsCreateMock.mock.calls[0]?.[0]).toMatchObject({
      generation_config: { thinking_level: "xhigh" },
    });
    expect(interactionsCreateMock.mock.calls[1]?.[0]).toMatchObject({
      generation_config: { thinking_level: "high" },
    });
    expect(res.executedThinkingLevel).toBe("high");
    expect(res.outputText).toBe("Recovered at high thinking");
  });
});

describe("classifyApiError", () => {
  it("classifies 401/403 auth_error as fail-fast without cascade or circuit trip", () => {
    for (const status of [401, 403]) {
      const err = Object.assign(new Error(`HTTP ${status} Unauthorized`), {
        status,
      });
      const classified = classifyApiError(err);
      expect(classified.code).toBe("auth_error");
      expect(classified.retryable).toBe(false);
      expect(classified.shouldCascade).toBe(false);
      expect(classified.shouldTripCircuit).toBe(false);
    }
  });

  it("classifies 400 invalid_request as fail-fast without cascade or circuit trip", () => {
    const err = Object.assign(new Error("400 INVALID_ARGUMENT: malformed payload"), {
      status: 400,
    });
    const classified = classifyApiError(err);
    expect(classified.code).toBe("invalid_request");
    expect(classified.retryable).toBe(false);
    expect(classified.shouldCascade).toBe(false);
    expect(classified.shouldTripCircuit).toBe(false);
  });

  it("classifies 429 quota exceeded before generic 429 rate limit", () => {
    const err = Object.assign(
      new Error("429 Quota exceeded for quota metric 'Requests'"),
      { status: 429 }
    );
    const classified = classifyApiError(err);
    expect(classified.code).toBe("quota_exceeded");
    expect(classified.retryable).toBe(false);
    expect(classified.shouldCascade).toBe(true);
    expect(classified.shouldTripCircuit).toBe(true);
  });

  it("does NOT misclassify 'SSL context init failed' as context_overflow", () => {
    const classified = classifyApiError(new Error("SSL context init failed"));
    expect(classified.code).not.toBe("context_overflow");
    expect(classified.requireLargerContext).toBe(false);
    expect(classified.code).toBe("api_error");
  });

  it("classifies context length/token limit errors as context_overflow requiring larger context without tripping circuit", () => {
    const classified = classifyApiError(
      new Error("Prompt exceeds token limit / context length exceeded")
    );
    expect(classified.code).toBe("context_overflow");
    expect(classified.requireLargerContext).toBe(true);
    expect(classified.shouldCascade).toBe(true);
    expect(classified.shouldTripCircuit).toBe(false);
  });

  it("classifies ECONNRESET, ETIMEDOUT, 500, 502, 504, and fetch failed as retryable and cascading", () => {
    const networkCases: unknown[] = [
      Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
      Object.assign(new Error("connect timeout"), { code: "ETIMEDOUT" }),
      Object.assign(new Error("Internal Server Error"), { status: 500 }),
      Object.assign(new Error("Bad Gateway"), { status: 502 }),
      Object.assign(new Error("Gateway Timeout"), { status: 504 }),
      new Error("TypeError: fetch failed"),
    ];

    for (const err of networkCases) {
      const classified = classifyApiError(err);
      expect(classified.retryable).toBe(true);
      expect(classified.shouldCascade).toBe(true);
      expect(classified.shouldTripCircuit).toBe(true);
    }
  });

  it("parses Retry-After from Headers, plain header object, and error message", () => {
    const withHeadersObj = Object.assign(new Error("429 Too Many Requests"), {
      status: 429,
      headers: new Headers({ "Retry-After": "3" }),
    });
    expect(classifyApiError(withHeadersObj).retryAfterMs).toBe(3000);

    const withPlainHeaders = Object.assign(new Error("503 Unavailable"), {
      status: 503,
      headers: { "retry-after": "1.5" },
    });
    expect(classifyApiError(withPlainHeaders).retryAfterMs).toBe(1500);

    const withMessage = Object.assign(
      new Error("429 rate limit exceeded, retry after 4s"),
      { status: 429 }
    );
    expect(classifyApiError(withMessage).retryAfterMs).toBe(4000);
  });
});

describe("refineWithDecisionApi", () => {
  function makeBorderlineLiteResult(prefs = createDefaultPreferences("balanced")) {
    prefs.classifierMode = "hybrid";
    const base = classifyPromptCore({
      input: { prompt: "Summarize this" },
      cleanedPrompt: "Summarize this",
      prefs,
    });
    return {
      prefs,
      localResult: {
        ...base,
        tier: "lite" as const,
        selectedModel: "gemini-3.5-flash-lite" as const,
        thinkingLevel: "minimal" as const,
        confidence: 0.62,
        overrideApplied: false,
      },
    };
  }

  it("rejects malformed JSON and out-of-range/NaN confidence via Zod without corrupting local result", async () => {
    const { prefs, localResult } = makeBorderlineLiteResult();

    // Case 1: malformed JSON body
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("{ invalid json", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

    const resMalformed = await refineWithDecisionApi(
      localResult,
      prefs,
      "fake-api-key"
    );
    expect(resMalformed.classifierUsed).toBe("local");
    expect(resMalformed.selectedModel).toBe("gemini-3.5-flash-lite");
    expect(resMalformed.hybridFailureReason).toBeTruthy();

    // Case 2: confidence > 1 (2.5)
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          answers: { routing_tier: { choice: "deep", confidence: 2.5 } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const resHighConf = await refineWithDecisionApi(
      localResult,
      prefs,
      "fake-api-key"
    );
    expect(resHighConf.classifierUsed).toBe("local");
    expect(resHighConf.selectedModel).toBe("gemini-3.5-flash-lite");
    expect(resHighConf.hybridFailureReason).toContain("schema validation");

    // Case 3: non-numeric / NaN confidence (JSON null or string "NaN")
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          answers: { routing_tier: { choice: "deep", confidence: "NaN" } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const resNaN = await refineWithDecisionApi(
      localResult,
      prefs,
      "fake-api-key"
    );
    expect(resNaN.classifierUsed).toBe("local");
    expect(resNaN.hybridFailureReason).toContain("schema validation");
  });

  it("recomputes and clamps thinkingLevel when upgrading lite (minimal) -> gemini-4-carbon", async () => {
    const { prefs, localResult } = makeBorderlineLiteResult();

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          answers: {
            routing_tier: {
              type: "choice",
              choice: "deep",
              confidence: 0.89,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const upgraded = await refineWithDecisionApi(
      localResult,
      prefs,
      "fake-api-key"
    );

    expect(upgraded.classifierUsed).toBe("hybrid-decision-1");
    expect(upgraded.selectedModel).toBe("gemini-4-carbon");
    expect(upgraded.tier).toBe("deep");
    expect(["medium", "high"]).toContain(upgraded.thinkingLevel);
    expect(upgraded.thinkingLevel).not.toBe("minimal");
  });

  it("respects blockedModels and freeTierOnly constraints during refinement", async () => {
    // Test blockedModels: block gemini-4-carbon -> deep choice picks gemini-4-neon
    const { prefs: prefsBlocked, localResult: localBlocked } =
      makeBorderlineLiteResult();
    prefsBlocked.blockedModels = ["gemini-4-carbon"];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            answers: { routing_tier: { choice: "deep", confidence: 0.9 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    const resBlocked = await refineWithDecisionApi(
      localBlocked,
      prefsBlocked,
      "fake-api-key"
    );
    expect(resBlocked.classifierUsed).toBe("hybrid-decision-1");
    expect(resBlocked.selectedModel).toBe("gemini-4-neon");
    expect(resBlocked.fallbackChain).not.toContain("gemini-4-carbon");

    // Test freeTierOnly: deep choice must stay on free-tier model (gemini-4-hydrogen)
    const { prefs: prefsFree, localResult: localFree } =
      makeBorderlineLiteResult();
    prefsFree.freeTierOnly = true;

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          answers: { routing_tier: { choice: "deep", confidence: 0.92 } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const resFree = await refineWithDecisionApi(
      localFree,
      prefsFree,
      "fake-api-key"
    );
    expect(resFree.classifierUsed).toBe("hybrid-decision-1");
    expect(resFree.selectedModel).toBe("gemini-4-hydrogen");
  });
});
