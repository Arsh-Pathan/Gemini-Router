import { GoogleGenAI } from "@google/genai";
import type {
  GeminiModelId,
  SimulatedErrorType,
  ThinkingLevel,
} from "../types.js";
import { redactSecrets } from "../utils/logger.js";

export interface ModelCallRequest {
  model: GeminiModelId;
  prompt: string;
  systemInstruction?: string;
  thinkingLevel: ThinkingLevel;
  timeoutMs?: number;
  dryRun?: boolean;
  simulateError?: SimulatedErrorType;
  simulateErrorModels?: GeminiModelId[];
}

export interface ModelCallResponse {
  outputText: string;
  interactionId?: string;
  executedThinkingLevel?: ThinkingLevel;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export type ModelExecutorFn = (
  req: ModelCallRequest
) => Promise<ModelCallResponse>;

export interface ClassifiedApiError {
  code: string;
  retryable: boolean;
  shouldCascade: boolean;
  shouldTripCircuit: boolean;
  requireLargerContext: boolean;
  retryAfterMs?: number;
  message: string;
}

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

const MAX_CLIENT_CACHE = 4;
const clientCache = new Map<string, GoogleGenAI>();

function getOrCreateClient(apiKey: string): GoogleGenAI {
  const cached = clientCache.get(apiKey);
  if (cached) {
    // Refresh insertion order for LRU eviction
    clientCache.delete(apiKey);
    clientCache.set(apiKey, cached);
    return cached;
  }
  const client = new GoogleGenAI({ apiKey });
  if (clientCache.size >= MAX_CLIENT_CACHE) {
    const oldestKey = clientCache.keys().next().value;
    if (oldestKey !== undefined) {
      clientCache.delete(oldestKey);
    }
  }
  clientCache.set(apiKey, client);
  return client;
}

function getNumericStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const obj = error as Record<string, unknown>;
  const candidates = [obj.status, obj.statusCode, obj.httpStatus];
  for (const cand of candidates) {
    if (typeof cand === "number" && Number.isInteger(cand)) {
      return cand;
    }
  }
  return undefined;
}

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const obj = error as Record<string, unknown>;
  if (typeof obj.code === "string") return obj.code;
  if (obj.cause && typeof obj.cause === "object") {
    const causeCode = (obj.cause as Record<string, unknown>).code;
    if (typeof causeCode === "string") return causeCode;
  }
  return undefined;
}

function parseRetryAfterHeaderValue(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(60_000, Math.round(seconds * 1_000));
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.min(60_000, Math.max(0, parsedDate - Date.now()));
  }
  return undefined;
}

function extractRetryAfterMs(error: unknown, message: string): number | undefined {
  if (error && typeof error === "object") {
    const headers = (error as { headers?: unknown }).headers;
    if (headers && typeof headers === "object") {
      const maybeGet = (headers as { get?: (name: string) => string | null }).get;
      if (typeof maybeGet === "function") {
        const val = maybeGet.call(headers, "retry-after");
        if (typeof val === "string") {
          const ms = parseRetryAfterHeaderValue(val);
          if (ms !== undefined) return ms;
        }
      } else {
        for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
          if (k.toLowerCase() === "retry-after" && typeof v === "string") {
            const ms = parseRetryAfterHeaderValue(v);
            if (ms !== undefined) return ms;
          }
        }
      }
    }
  }

  const match =
    message.match(/retry[- ]after\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?\b/i) ??
    message.match(/retry in\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)\b/i);
  if (match) {
    const val = Number(match[1]);
    const unit = (match[2] ?? "s").toLowerCase();
    if (Number.isFinite(val) && val >= 0) {
      const ms = unit === "ms" ? val : val * 1_000;
      return Math.min(60_000, Math.round(ms));
    }
  }

  return undefined;
}

const CONTEXT_OVERFLOW_REGEX =
  /context[_\s-]*(?:length|window|limit)[_\s-]*(?:exceeded|overflow)|context[_\s-]*overflow|maximum context length|exceeds? (?:the )?(?:maximum )?(?:context|token) (?:limit|window|length)|too many tokens|prompt is too long|input token limit/i;

const QUOTA_REGEX =
  /quota|billing|free tier|insufficient_quota|exceeded your current quota|spending cap/i;

const AUTH_REGEX =
  /(?:http|status|code|error)?\s*(?:401|403)(?!\s*ms\b)|unauthorized|unauthenticated|invalid api key|api key not valid|api_key_invalid|permission_denied|permission denied/i;

const INVALID_REQUEST_REGEX =
  /(?:http|status|code|error)\s*[:=]?\s*400\b|invalid_argument|invalid argument|bad request|malformed/i;

const RATE_LIMIT_REGEX =
  /(?:http|status|code|error)?\s*\b429\b|rate[_\s-]*limit|resource_exhausted|too many requests/i;

const OVERLOADED_REGEX =
  /(?:http|status|code|error)?\s*\b(500|502|503|504)\b|unavailable|overloaded|service unavailable|bad gateway|gateway timeout|internal server error/i;

const TIMEOUT_NETWORK_REGEX =
  /timeout|timed out|aborted|abort_err|econnreset|etimedout|econnrefused|fetch failed|socket hang up|network error/i;

export function classifyApiError(error: unknown): ClassifiedApiError {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = redactSecrets(rawMessage);
  const retryAfterMs = extractRetryAfterMs(error, message);

  if (error instanceof RouterExecutionError) {
    switch (error.code) {
      case "auth_error":
        return {
          code: "auth_error",
          retryable: false,
          shouldCascade: false,
          shouldTripCircuit: false,
          requireLargerContext: false,
          message,
        };
      case "invalid_request":
        return {
          code: "invalid_request",
          retryable: false,
          shouldCascade: false,
          shouldTripCircuit: false,
          requireLargerContext: false,
          message,
        };
      case "context_overflow":
        return {
          code: "context_overflow",
          retryable: false,
          shouldCascade: true,
          shouldTripCircuit: false,
          requireLargerContext: true,
          message,
        };
      case "quota_exceeded":
        return {
          code: "quota_exceeded",
          retryable: false,
          shouldCascade: true,
          shouldTripCircuit: true,
          requireLargerContext: false,
          retryAfterMs,
          message,
        };
      case "tier_unavailable":
      case "interaction_failed":
      case "interaction_cancelled":
        return {
          code: error.code,
          retryable: error.retryable,
          shouldCascade: true,
          shouldTripCircuit: true,
          requireLargerContext: false,
          retryAfterMs,
          message,
        };
      default:
        return {
          code: error.code,
          retryable: error.retryable,
          shouldCascade: true,
          shouldTripCircuit: true,
          requireLargerContext: false,
          retryAfterMs,
          message,
        };
    }
  }

  const status = getNumericStatus(error);
  const errCode = getErrorCode(error)?.toUpperCase();
  const lower = message.toLowerCase();

  // Explicit HTTP status checks take strict precedence over heuristic message regexes
  if (status === 401 || status === 403) {
    return {
      code: "auth_error",
      retryable: false,
      shouldCascade: false,
      shouldTripCircuit: false,
      requireLargerContext: false,
      message,
    };
  }
  if (status === 400) {
    if (CONTEXT_OVERFLOW_REGEX.test(lower)) {
      return {
        code: "context_overflow",
        retryable: false,
        shouldCascade: true,
        shouldTripCircuit: false,
        requireLargerContext: true,
        message,
      };
    }
    return {
      code: "invalid_request",
      retryable: false,
      shouldCascade: false,
      shouldTripCircuit: false,
      requireLargerContext: false,
      message,
    };
  }
  if (status === 429) {
    if (QUOTA_REGEX.test(lower)) {
      return {
        code: "quota_exceeded",
        retryable: false,
        shouldCascade: true,
        shouldTripCircuit: true,
        requireLargerContext: false,
        retryAfterMs,
        message,
      };
    }
    return {
      code: "rate_limit_429",
      retryable: true,
      shouldCascade: true,
      shouldTripCircuit: true,
      requireLargerContext: false,
      retryAfterMs,
      message,
    };
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return {
      code: "overloaded_503",
      retryable: true,
      shouldCascade: true,
      shouldTripCircuit: true,
      requireLargerContext: false,
      retryAfterMs,
      message,
    };
  }

  // 1. Quota/billing exhaustion — check BEFORE generic 429
  if (QUOTA_REGEX.test(lower)) {
    return {
      code: "quota_exceeded",
      retryable: false,
      shouldCascade: true,
      shouldTripCircuit: true,
      requireLargerContext: false,
      retryAfterMs,
      message,
    };
  }

  // 2. Context overflow — precise phrase checks; cascade only to larger context window, don't trip circuit
  if (CONTEXT_OVERFLOW_REGEX.test(lower)) {
    return {
      code: "context_overflow",
      retryable: false,
      shouldCascade: true,
      shouldTripCircuit: false,
      requireLargerContext: true,
      message,
    };
  }

  // 3. Auth failures (401/403) — fail fast, do not cascade or trip circuit
  if (AUTH_REGEX.test(lower)) {
    return {
      code: "auth_error",
      retryable: false,
      shouldCascade: false,
      shouldTripCircuit: false,
      requireLargerContext: false,
      message,
    };
  }

  // 4. Rate limiting (429) & Server overload (5xx) checked BEFORE loose 400 fallback
  if (RATE_LIMIT_REGEX.test(lower)) {
    return {
      code: "rate_limit_429",
      retryable: true,
      shouldCascade: true,
      shouldTripCircuit: true,
      requireLargerContext: false,
      retryAfterMs,
      message,
    };
  }

  if (OVERLOADED_REGEX.test(lower)) {
    return {
      code: "overloaded_503",
      retryable: true,
      shouldCascade: true,
      shouldTripCircuit: true,
      requireLargerContext: false,
      retryAfterMs,
      message,
    };
  }

  // 5. Invalid request (400) — fail fast, do not cascade or trip circuit
  if (INVALID_REQUEST_REGEX.test(lower)) {
    return {
      code: "invalid_request",
      retryable: false,
      shouldCascade: false,
      shouldTripCircuit: false,
      requireLargerContext: false,
      message,
    };
  }

  // 7. Timeouts and transient network failures
  if (
    errCode === "ECONNRESET" ||
    errCode === "ETIMEDOUT" ||
    errCode === "ECONNREFUSED" ||
    errCode === "EAI_AGAIN" ||
    errCode === "UND_ERR_CONNECT_TIMEOUT" ||
    (error instanceof Error && error.name === "AbortError") ||
    TIMEOUT_NETWORK_REGEX.test(lower)
  ) {
    return {
      code: "timeout",
      retryable: true,
      shouldCascade: true,
      shouldTripCircuit: true,
      requireLargerContext: false,
      retryAfterMs,
      message,
    };
  }

  return {
    code: "api_error",
    retryable: false,
    shouldCascade: true,
    shouldTripCircuit: true,
    requireLargerContext: false,
    retryAfterMs,
    message,
  };
}

function buildSimulatedError(
  type: SimulatedErrorType,
  model: GeminiModelId
): RouterExecutionError {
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

function hasToolOutputs(interaction: unknown): boolean {
  if (!interaction || typeof interaction !== "object") return false;
  const outputs = (interaction as Record<string, unknown>).outputs;
  if (!Array.isArray(outputs)) return false;
  return outputs.some((block) => {
    if (!block || typeof block !== "object") return false;
    const type = (block as Record<string, unknown>).type;
    return (
      typeof type === "string" &&
      type !== "text" &&
      type !== "thought" &&
      type !== "thought_signature"
    );
  });
}

function isThinkingInvalidArgumentError(err: unknown): boolean {
  const status = getNumericStatus(err);
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const isInvalidArg =
    status === 400 ||
    message.includes("invalid_argument") ||
    message.includes("invalid argument") ||
    message.includes("400");
  if (!isInvalidArg) return false;
  return (
    message.includes("thinking") ||
    message.includes("xhigh") ||
    message.includes("generation_config")
  );
}

export function createInteractionsExecutor(explicitApiKey?: string): ModelExecutorFn {
  return async (req: ModelCallRequest): Promise<ModelCallResponse> => {
    const shouldSimulateFail =
      req.simulateError &&
      (!req.simulateErrorModels ||
        req.simulateErrorModels.length === 0 ||
        req.simulateErrorModels.includes(req.model));

    if (shouldSimulateFail && req.simulateError) {
      throw buildSimulatedError(req.simulateError, req.model);
    }

    const effectiveApiKey =
      explicitApiKey !== undefined
        ? explicitApiKey
        : process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

    if (req.dryRun || !effectiveApiKey) {
      const modeNote = req.dryRun
        ? "dry-run simulation"
        : "local offline simulation (no GEMINI_API_KEY configured)";
      return {
        outputText: `[Gemini Router ${modeNote}] Routed to ${req.model} (thinking_level=${req.thinkingLevel}). Prompt preview: "${req.prompt.slice(0, 120)}${req.prompt.length > 120 ? "..." : ""}"`,
        interactionId: `dryrun-${Date.now()}`,
        executedThinkingLevel: req.thinkingLevel,
        usage: {
          inputTokens: Math.max(12, Math.ceil(req.prompt.length / 4)),
          outputTokens: 48,
          totalTokens: Math.max(60, Math.ceil(req.prompt.length / 4) + 48),
        },
      };
    }

    const client = getOrCreateClient(effectiveApiKey);
    const timeoutMs = req.timeoutMs ?? 60_000;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const requestOptions = {
        maxRetries: 0,
        timeout: timeoutMs,
        signal: controller.signal,
      };

      let executedThinkingLevel: ThinkingLevel = req.thinkingLevel;
      let interaction;

      try {
        interaction = await client.interactions.create(
          {
            model: req.model,
            input: req.prompt,
            system_instruction: req.systemInstruction,
            generation_config: {
              thinking_level: req.thinkingLevel as unknown as
                | "minimal"
                | "low"
                | "medium"
                | "high",
            },
          },
          requestOptions
        );
      } catch (err) {
        if (req.thinkingLevel === "xhigh" && isThinkingInvalidArgumentError(err)) {
          executedThinkingLevel = "high";
          interaction = await client.interactions.create(
            {
              model: req.model,
              input: req.prompt,
              system_instruction: req.systemInstruction,
              generation_config: {
                thinking_level: "high",
              },
            },
            requestOptions
          );
        } else {
          throw err;
        }
      }

      if (
        interaction.status === "failed" ||
        interaction.status === "cancelled" ||
        interaction.status === "incomplete"
      ) {
        throw new RouterExecutionError(
          `Interaction ${interaction.status} on ${req.model}`,
          {
            code: `interaction_${interaction.status}`,
            retryable: interaction.status === "incomplete",
          }
        );
      }

      const outputText = extractInteractionText(interaction);
      if (outputText.trim().length === 0 && !hasToolOutputs(interaction)) {
        throw new RouterExecutionError(
          `Model ${req.model} returned an empty response`,
          {
            code: "empty_response",
            retryable: true,
          }
        );
      }

      const usageObj = interaction.usage;

      return {
        outputText,
        interactionId: interaction.id,
        executedThinkingLevel,
        usage: usageObj
          ? {
              inputTokens: usageObj.total_input_tokens,
              outputTokens: usageObj.total_output_tokens,
              totalTokens: usageObj.total_tokens,
            }
          : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
