import { GoogleGenAI } from "@google/genai";
import type {
  GeminiModelId,
  SimulatedErrorType,
  ThinkingLevel,
} from "../types.js";

export interface ModelCallRequest {
  model: GeminiModelId;
  prompt: string;
  systemInstruction?: string;
  thinkingLevel: ThinkingLevel;
  dryRun?: boolean;
  simulateError?: SimulatedErrorType;
  simulateErrorModels?: GeminiModelId[];
}

export interface ModelCallResponse {
  outputText: string;
  interactionId?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export type ModelExecutorFn = (
  req: ModelCallRequest
) => Promise<ModelCallResponse>;

export class RouterExecutionError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly simulated: boolean;

  constructor(
    message: string,
    options: { code: string; retryable: boolean; simulated?: boolean }
  ) {
    super(message);
    this.name = "RouterExecutionError";
    this.code = options.code;
    this.retryable = options.retryable;
    this.simulated = options.simulated ?? false;
  }
}

export function classifyApiError(error: unknown): {
  code: string;
  retryable: boolean;
  message: string;
} {
  if (error instanceof RouterExecutionError) {
    return {
      code: error.code,
      retryable: error.retryable,
      message: error.message,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (lower.includes("429") || lower.includes("rate limit") || lower.includes("resource_exhausted")) {
    return { code: "rate_limit_429", retryable: true, message };
  }
  if (lower.includes("503") || lower.includes("unavailable") || lower.includes("overloaded")) {
    return { code: "overloaded_503", retryable: true, message };
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("aborted")) {
    return { code: "timeout", retryable: true, message };
  }
  if (lower.includes("quota") || lower.includes("billing") || lower.includes("free tier")) {
    return { code: "quota_exceeded", retryable: false, message };
  }
  if (lower.includes("context") || lower.includes("token limit")) {
    return { code: "context_overflow", retryable: false, message };
  }
  return { code: "api_error", retryable: false, message };
}

function buildSimulatedError(type: SimulatedErrorType, model: GeminiModelId): RouterExecutionError {
  switch (type) {
    case "rate_limit_429":
      return new RouterExecutionError(
        `Simulated 429 RESOURCE_EXHAUSTED on ${model}`,
        { code: "rate_limit_429", retryable: true, simulated: true }
      );
    case "overloaded_503":
      return new RouterExecutionError(
        `Simulated 503 UNAVAILABLE model overloaded on ${model}`,
        { code: "overloaded_503", retryable: true, simulated: true }
      );
    case "timeout":
      return new RouterExecutionError(
        `Simulated request timeout after 30000ms on ${model}`,
        { code: "timeout", retryable: true, simulated: true }
      );
    case "quota_exceeded":
      return new RouterExecutionError(
        `Simulated paid tier quota exceeded on ${model}`,
        { code: "quota_exceeded", retryable: false, simulated: true }
      );
    case "tier_unavailable":
      return new RouterExecutionError(
        `Simulated model ${model} not enabled for current account tier`,
        { code: "tier_unavailable", retryable: false, simulated: true }
      );
    case "context_overflow":
      return new RouterExecutionError(
        `Simulated context overflow for ${model}`,
        { code: "context_overflow", retryable: false, simulated: true }
      );
  }
}

function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== "object") return "";
  const obj = interaction as Record<string, unknown>;
  if (typeof obj.output_text === "string" && obj.output_text.length > 0) {
    return obj.output_text;
  }
  if (Array.isArray(obj.outputs)) {
    const texts: string[] = [];
    for (const block of obj.outputs) {
      if (
        block &&
        typeof block === "object" &&
        (block as Record<string, unknown>).type === "text" &&
        typeof (block as Record<string, unknown>).text === "string"
      ) {
        texts.push((block as Record<string, unknown>).text as string);
      }
    }
    if (texts.length > 0) return texts.join("\n");
  }
  return "";
}

export function createInteractionsExecutor(
  apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
): ModelExecutorFn {
  return async (req: ModelCallRequest): Promise<ModelCallResponse> => {
    const shouldSimulateFail =
      req.simulateError &&
      (!req.simulateErrorModels ||
        req.simulateErrorModels.length === 0 ||
        req.simulateErrorModels.includes(req.model));

    if (shouldSimulateFail && req.simulateError) {
      throw buildSimulatedError(req.simulateError, req.model);
    }

    if (req.dryRun || !apiKey) {
      const modeNote = req.dryRun
        ? "dry-run simulation"
        : "local offline simulation (no GEMINI_API_KEY configured)";
      return {
        outputText: `[Gemini Router ${modeNote}] Routed to ${req.model} (thinking_level=${req.thinkingLevel}). Prompt preview: "${req.prompt.slice(0, 120)}${req.prompt.length > 120 ? "..." : ""}"`,
        interactionId: `dryrun-${Date.now()}`,
        usage: {
          inputTokens: Math.max(12, Math.ceil(req.prompt.length / 4)),
          outputTokens: 48,
          totalTokens: Math.max(60, Math.ceil(req.prompt.length / 4) + 48),
        },
      };
    }

    const client = new GoogleGenAI({ apiKey });
    const thinkingForSdk =
      req.thinkingLevel === "xhigh" ? "high" : req.thinkingLevel;

    const interaction = await client.interactions.create({
      model: req.model,
      input: req.prompt,
      system_instruction: req.systemInstruction,
      generation_config: {
        thinking_level: thinkingForSdk,
      },
    });

    const usageObj = (interaction as unknown as {
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        total_tokens?: number;
      };
    }).usage;

    return {
      outputText: extractInteractionText(interaction),
      interactionId: interaction.id,
      usage: usageObj
        ? {
            inputTokens: usageObj.total_input_tokens,
            outputTokens: usageObj.total_output_tokens,
            totalTokens: usageObj.total_tokens,
          }
        : undefined,
    };
  };
}
