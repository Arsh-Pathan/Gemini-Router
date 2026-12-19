import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_MODEL_IDS,
  getCatalogForSource,
  getModelSpec,
} from "../catalog/models.js";
import {
  canAttemptModel,
  getEffectiveCircuitState,
  recordModelFailure,
  recordModelSuccess,
  releaseHalfOpenLease,
  tryAcquireHalfOpenLease,
} from "../router/circuit-breaker.js";
import { GeminiRouter } from "../router/index.js";
import type {
  BudgetLedger,
  CircuitStoreData,
  ClassificationResult,
  GeminiModelId,
  RouterPreferences,
  TelemetryEntry,
} from "../types.js";
import { log, redactSecrets } from "../utils/logger.js";
import { sanitizeSessionId } from "../utils/security.js";

const DEFAULT_UPSTREAM_URL = "https://generativelanguage.googleapis.com";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
const DEFAULT_PROXY_HOST = "127.0.0.1";
const DEFAULT_PROXY_PORT = 8787;
const PROXY_VERSION = "2.2.1";

const RETRYABLE_UPSTREAM_STATUSES = new Set([429, 500, 502, 503, 504]);

export interface ProxyServerOptions {
  router?: GeminiRouter;
  dataDir?: string;
  upstreamBaseUrl?: string;
  upstreamTimeoutMs?: number;
  maxBodyBytes?: number;
  apiKey?: string;
  fetchFn?: typeof fetch;
}

export interface ProxyMetricsSnapshot {
  requestsTotal: number;
  fallbacksTotal: number;
  errorsTotal: number;
  savingsUsdTotal: number;
  requestsByModel: Record<GeminiModelId, number>;
  uptimeSec: number;
}

interface StoreExtensions {
  getBudgetLedger?: () => BudgetLedger;
  recordBudgetSpend?: (usd: number, tokens: number) => BudgetLedger;
  updateCircuitStoreAtomic?: (
    updater: (store: CircuitStoreData) => CircuitStoreData
  ) => CircuitStoreData;
}

interface ParsedUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

class RequestBodyError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "RequestBodyError";
    this.statusCode = statusCode;
  }
}

function createEmptyModelCounts(): Record<GeminiModelId, number> {
  const counts = {} as Record<GeminiModelId, number>;
  for (const modelId of ALL_MODEL_IDS) {
    counts[modelId] = 0;
  }
  return counts;
}

function projectEffectiveCircuits(
  store: CircuitStoreData,
  now = Date.now()
): CircuitStoreData {
  const projected = {} as CircuitStoreData;
  for (const modelId of ALL_MODEL_IDS) {
    const record = store[modelId];
    if (record) {
      projected[modelId] = {
        ...record,
        state: getEffectiveCircuitState(record, now),
      };
    }
  }
  return projected;
}

function readBudgetLedger(router: GeminiRouter): BudgetLedger {
  const storeExt = router.store as unknown as StoreExtensions;
  if (typeof storeExt.getBudgetLedger === "function") {
    return storeExt.getBudgetLedger();
  }
  const now = new Date();
  return {
    schemaVersion: 1,
    dailyDate: now.toISOString().slice(0, 10),
    dailySpendUsd: 0,
    dailyTokens: 0,
    monthlyKey: now.toISOString().slice(0, 7),
    monthlySpendUsd: 0,
    monthlyTokens: 0,
    updatedAt: now.toISOString(),
  };
}

function recordBudgetSpendSafe(
  router: GeminiRouter,
  usd: number,
  tokens: number
): void {
  const storeExt = router.store as unknown as StoreExtensions;
  if (typeof storeExt.recordBudgetSpend === "function") {
    storeExt.recordBudgetSpend(usd, tokens);
  }
}

function updateCircuitStore(
  router: GeminiRouter,
  updater: (store: CircuitStoreData) => CircuitStoreData
): CircuitStoreData {
  const storeExt = router.store as unknown as StoreExtensions;
  if (typeof storeExt.updateCircuitStoreAtomic === "function") {
    return storeExt.updateCircuitStoreAtomic(updater);
  }
  const current = router.store.getCircuitStore();
  const next = updater(current);
  return router.store.saveCircuitStore(next);
}

function calculateModelCostUsd(
  modelId: GeminiModelId,
  inputTokens: number,
  outputTokens: number
): number {
  const spec = getModelSpec(modelId);
  if (!spec) return 0;
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * spec.inputPricePer1M +
    (Math.max(0, outputTokens) / 1_000_000) * spec.outputPricePer1M;
  return Number(cost.toFixed(6));
}

function isBudgetExceededError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return (
    err.name === "RouterBudgetExceededError" ||
    code === "BUDGET_EXCEEDED" ||
    code === "budget_exceeded"
  );
}

function isPolicyError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return (
    err.name === "RouterPolicyError" ||
    err.name === "RouterValidationError" ||
    code === "policy_violation"
  );
}

function getHeaderString(
  req: http.IncomingMessage,
  headerName: string
): string | undefined {
  const value = req.headers[headerName.toLowerCase()];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && value.length > 0) {
    const trimmed = value[0]?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(payload);
}

function sendGeminiError(
  res: http.ServerResponse,
  statusCode: number,
  statusText: string,
  message: string
): void {
  sendJson(res, statusCode, {
    error: {
      code: statusCode,
      message: redactSecrets(message),
      status: statusText,
    },
  });
}

async function readJsonRequestBody(
  req: http.IncomingMessage,
  maxBodyBytes: number
): Promise<{ parsed: Record<string, unknown>; rawText: string }> {
  const contentLengthHeader = getHeaderString(req, "content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
      req.resume();
      throw new RequestBodyError(
        413,
        `Request body exceeds maximum allowed size (${maxBodyBytes} bytes)`
      );
    }
  }

  const rawText = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBodyBytes) {
        req.destroy();
        fail(
          new RequestBodyError(
            413,
            `Request body exceeds maximum allowed size (${maxBodyBytes} bytes)`
          )
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const onError = (err: Error) => {
      fail(new RequestBodyError(400, `Failed to read request body: ${err.message}`));
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });

  if (!rawText.trim()) {
    throw new RequestBodyError(400, "Request body must be a non-empty JSON object");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new RequestBodyError(400, "Invalid JSON in request body");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RequestBodyError(400, "Request body must be a JSON object");
  }

  return { parsed: parsed as Record<string, unknown>, rawText };
}

function collectPartsText(parts: unknown, out: string[]): void {
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (
      part &&
      typeof part === "object" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      const text = (part as { text: string }).text;
      if (text.length > 0) {
        out.push(text);
      }
    }
  }
}

function extractTextFromGenericValue(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      extractTextFromGenericValue(item, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string" && obj.text.length > 0) {
      out.push(obj.text);
    }
    if (typeof obj.content === "string" && obj.content.length > 0) {
      out.push(obj.content);
    } else if (obj.content !== undefined) {
      extractTextFromGenericValue(obj.content, out);
    }
    if (obj.parts !== undefined) {
      collectPartsText(obj.parts, out);
    }
  }
}

function extractPromptFromGenerateContentBody(
  body: Record<string, unknown>
): string {
  const segments: string[] = [];

  const systemInstruction = body.systemInstruction ?? body.system_instruction;
  if (typeof systemInstruction === "string" && systemInstruction.length > 0) {
    segments.push(systemInstruction);
  } else if (systemInstruction && typeof systemInstruction === "object") {
    const sysObj = systemInstruction as Record<string, unknown>;
    collectPartsText(sysObj.parts, segments);
    if (typeof sysObj.text === "string" && sysObj.text.length > 0) {
      segments.push(sysObj.text);
    }
  }

  if (Array.isArray(body.contents)) {
    for (const item of body.contents) {
      if (typeof item === "string" && item.length > 0) {
        segments.push(item);
      } else if (item && typeof item === "object") {
        const contentObj = item as Record<string, unknown>;
        collectPartsText(contentObj.parts, segments);
        if (typeof contentObj.text === "string" && contentObj.text.length > 0) {
          segments.push(contentObj.text);
        }
      }
    }
  } else if (body.contents && typeof body.contents === "object") {
    collectPartsText((body.contents as Record<string, unknown>).parts, segments);
  }

  return segments.join("\n").trim();
}

function extractPromptFromInteractionsBody(
  body: Record<string, unknown>
): string {
  const segments: string[] = [];
  if (body.system_instruction !== undefined) {
    extractTextFromGenericValue(body.system_instruction, segments);
  }
  if (body.input !== undefined) {
    extractTextFromGenericValue(body.input, segments);
  }
  return segments.join("\n").trim();
}

function extractRoutingContext(req: http.IncomingMessage) {
  const sessionId = sanitizeSessionId(
    getHeaderString(req, "x-gemini-router-session")
  );
  const overrideModel = getHeaderString(req, "x-gemini-router-override-model");
  const overrideTier = getHeaderString(req, "x-gemini-router-override-tier");
  const explicitOverride =
    overrideModel || overrideTier
      ? {
          ...(overrideModel ? { model: overrideModel } : {}),
          ...(overrideTier ? { tier: overrideTier } : {}),
        }
      : undefined;

  return { sessionId, explicitOverride };
}

function buildRouterResponseHeaders(
  classification: ClassificationResult,
  executedModel: GeminiModelId,
  requestedModel: string
): Record<string, string> {
  const fallbackTriggered = executedModel !== classification.selectedModel;
  return {
    "X-Gemini-Router-Model": executedModel,
    "X-Gemini-Router-Requested-Model": requestedModel,
    "X-Gemini-Router-Tier": classification.tier,
    "X-Gemini-Router-Score": String(classification.weightedScore),
    "X-Gemini-Router-Fallback": String(fallbackTriggered),
    "X-Gemini-Router-Savings-Pct": String(
      classification.costEstimate.savingsPercent
    ),
  };
}

function buildUpstreamHeaders(
  req: http.IncomingMessage,
  reqUrl: URL,
  configuredApiKey?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": getHeaderString(req, "content-type") ?? "application/json",
  };
  const accept = getHeaderString(req, "accept");
  if (accept) {
    headers["accept"] = accept;
  }
  const clientHeader = getHeaderString(req, "x-goog-api-client");
  if (clientHeader) {
    headers["x-goog-api-client"] = clientHeader;
  }
  const reqApiKey = getHeaderString(req, "x-goog-api-key");
  const queryApiKey = reqUrl.searchParams.get("key")?.trim();
  if (reqApiKey) {
    headers["x-goog-api-key"] = reqApiKey;
  } else if (!queryApiKey) {
    const resolvedKey =
      configuredApiKey?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim();
    if (resolvedKey) {
      headers["x-goog-api-key"] = resolvedKey;
    }
  }
  return headers;
}

function parseUsageFromPayload(payload: unknown): ParsedUsage | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const obj = payload as Record<string, unknown>;

  const usageMeta = obj.usageMetadata;
  if (usageMeta && typeof usageMeta === "object") {
    const m = usageMeta as Record<string, unknown>;
    const inputTokens = Number(m.promptTokenCount ?? 0);
    const outputTokens = Number(m.candidatesTokenCount ?? 0);
    const totalTokens = Number(
      m.totalTokenCount ?? inputTokens + outputTokens
    );
    if (
      Number.isFinite(inputTokens) &&
      Number.isFinite(outputTokens) &&
      Number.isFinite(totalTokens) &&
      (inputTokens > 0 || outputTokens > 0 || totalTokens > 0)
    ) {
      return { inputTokens, outputTokens, totalTokens };
    }
  }

  const usageObj = obj.usage;
  if (usageObj && typeof usageObj === "object") {
    const u = usageObj as Record<string, unknown>;
    const inputTokens = Number(
      u.total_input_tokens ?? u.inputTokens ?? u.promptTokenCount ?? 0
    );
    const outputTokens = Number(
      u.total_output_tokens ?? u.outputTokens ?? u.candidatesTokenCount ?? 0
    );
    const totalTokens = Number(
      u.total_tokens ?? u.totalTokens ?? inputTokens + outputTokens
    );
    if (
      Number.isFinite(inputTokens) &&
      Number.isFinite(outputTokens) &&
      Number.isFinite(totalTokens) &&
      (inputTokens > 0 || outputTokens > 0 || totalTokens > 0)
    ) {
      return { inputTokens, outputTokens, totalTokens };
    }
  }

  return undefined;
}

function tryExtractUsageFromSseBuffer(buffer: string): ParsedUsage | undefined {
  const lines = buffer.split(/\r?\n/);
  let latest: ParsedUsage | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const jsonPart = trimmed.slice(5).trim();
    if (!jsonPart || jsonPart === "[DONE]") continue;
    try {
      const parsed = JSON.parse(jsonPart) as unknown;
      const usage = parseUsageFromPayload(parsed);
      if (usage) latest = usage;
    } catch {
      // Partial SSE JSON line; wait for subsequent chunks
    }
  }
  return latest;
}

function formatPrometheusMetrics(
  snapshot: ProxyMetricsSnapshot,
  circuits: CircuitStoreData
): string {
  const lines: string[] = [
    "# HELP gemini_router_requests_total Total routed requests handled by Gemini Router proxy",
    "# TYPE gemini_router_requests_total counter",
    `gemini_router_requests_total ${snapshot.requestsTotal}`,
    "# HELP gemini_router_fallbacks_total Total requests that fell back to a secondary model",
    "# TYPE gemini_router_fallbacks_total counter",
    `gemini_router_fallbacks_total ${snapshot.fallbacksTotal}`,
    "# HELP gemini_router_errors_total Total failed proxy requests",
    "# TYPE gemini_router_errors_total counter",
    `gemini_router_errors_total ${snapshot.errorsTotal}`,
    "# HELP gemini_router_savings_usd_total Estimated cumulative cost savings in USD vs baseline",
    "# TYPE gemini_router_savings_usd_total counter",
    `gemini_router_savings_usd_total ${snapshot.savingsUsdTotal}`,
    "# HELP gemini_router_requests_by_model Total routed requests broken down by executed Gemini model",
    "# TYPE gemini_router_requests_by_model counter",
  ];

  for (const modelId of ALL_MODEL_IDS) {
    lines.push(
      `gemini_router_requests_by_model{model="${modelId}"} ${snapshot.requestsByModel[modelId] ?? 0}`
    );
  }

  lines.push(
    "# HELP gemini_router_circuit_state Current circuit breaker state per model (0=closed, 0.5=half-open, 1=open)",
    "# TYPE gemini_router_circuit_state gauge"
  );

  for (const modelId of ALL_MODEL_IDS) {
    const state = circuits[modelId]?.state ?? "closed";
    const value = state === "open" ? 1 : state === "half-open" ? 0.5 : 0;
    lines.push(`gemini_router_circuit_state{model="${modelId}"} ${value}`);
  }

  return `${lines.join("\n")}\n`;
}

export function createRouterProxyServer(options?: ProxyServerOptions): {
  server: http.Server;
  router: GeminiRouter;
  getMetrics: () => ProxyMetricsSnapshot;
} {
  const router = options?.router ?? new GeminiRouter({ dataDir: options?.dataDir });
  const upstreamBaseUrl = (
    options?.upstreamBaseUrl ||
    process.env.GEMINI_ROUTER_UPSTREAM_URL ||
    DEFAULT_UPSTREAM_URL
  ).replace(/\/+$/, "");
  const upstreamTimeoutMs = options?.upstreamTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBodyBytes = options?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const startedAt = Date.now();

  let requestsTotal = 0;
  let fallbacksTotal = 0;
  let errorsTotal = 0;
  let savingsUsdTotal = 0;
  const requestsByModel = createEmptyModelCounts();

  const getMetrics = (): ProxyMetricsSnapshot => ({
    requestsTotal,
    fallbacksTotal,
    errorsTotal,
    savingsUsdTotal: Number(savingsUsdTotal.toFixed(6)),
    requestsByModel: { ...requestsByModel },
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
  });

  function buildCandidateQueue(
    classification: ClassificationResult
  ): GeminiModelId[] {
    const rawCandidates: GeminiModelId[] = [
      classification.selectedModel,
      ...classification.fallbackChain,
    ];
    const mapped: GeminiModelId[] = [];
    const seen = new Set<GeminiModelId>();
    for (const c of rawCandidates) {
      const apiId = getModelSpec(c)?.apiModelId ?? c;
      if (!seen.has(apiId)) {
        seen.add(apiId);
        mapped.push(apiId);
      }
    }
    const circuitStore = router.getCircuitStore();
    const eligible = mapped.filter((model) =>
      canAttemptModel(circuitStore, model)
    );
    if (eligible.length > 0) {
      return eligible;
    }
    return mapped.length > 0
      ? [mapped[mapped.length - 1]!]
      : [getModelSpec(classification.selectedModel)?.apiModelId ?? classification.selectedModel];
  }

  function recordRouteTelemetry(params: {
    classification: ClassificationResult;
    executedModel: GeminiModelId;
    sessionId?: string;
    status: "success" | "failed";
    usage?: ParsedUsage;
  }): void {
    const { classification, executedModel, sessionId, status, usage } = params;
    const fallbackTriggered = executedModel !== classification.selectedModel;

    let actualCostUsd: number;
    let totalTokens: number;
    let savingsUsd: number;
    let savingsPercent: number;

    if (usage) {
      actualCostUsd = calculateModelCostUsd(
        executedModel,
        usage.inputTokens,
        usage.outputTokens
      );
      const baselineCost = calculateModelCostUsd(
        "gemini-4-carbon",
        usage.inputTokens,
        usage.outputTokens
      );
      savingsUsd = Number(Math.max(0, baselineCost - actualCostUsd).toFixed(6));
      savingsPercent =
        baselineCost > 0
          ? Math.round((savingsUsd / baselineCost) * 1000) / 10
          : 0;
      totalTokens = usage.totalTokens;
    } else {
      actualCostUsd = classification.costEstimate.selectedModelCostUsd;
      savingsUsd = classification.costEstimate.savingsUsd;
      savingsPercent = classification.costEstimate.savingsPercent;
      totalTokens =
        classification.costEstimate.estimatedInputTokens +
        classification.costEstimate.estimatedOutputTokens;
    }

    if (status === "success") {
      savingsUsdTotal = Number((savingsUsdTotal + savingsUsd).toFixed(6));
      recordBudgetSpendSafe(router, actualCostUsd, totalTokens);
    }

    const entry: TelemetryEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      sessionId,
      promptPreview: classification.promptPreview,
      selectedModel: classification.selectedModel,
      executedModel,
      tier: classification.tier,
      thinkingLevel: classification.thinkingLevel,
      weightedScore: classification.weightedScore,
      dimensions: classification.dimensions,
      overrideApplied: classification.overrideApplied,
      overrideSource: classification.overrideSource,
      fallbackTriggered,
      savingsPercent,
      savingsUsd,
      totalContextTokens: classification.totalContextTokens,
      source: "proxy",
      status,
      actualCostUsd,
      routeCategory: classification.routeCategory,
      budgetAction: classification.budgetAction,
    };

    router.store.appendTelemetry(entry);
  }

  async function executeUpstreamCascade(params: {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    reqUrl: URL;
    classification: ClassificationResult;
    prefs: RouterPreferences;
    buildTarget: (candidateModel: GeminiModelId) => {
      url: string;
      body: string;
    };
  }): Promise<
    | {
        ok: true;
        candidateModel: GeminiModelId;
        upstreamRes: Response;
        abortController: AbortController;
        clearConnectTimeout: () => void;
        clearAttemptTimer: () => void;
      }
    | { ok: false }
  > {
    const { req, res, reqUrl, classification, prefs, buildTarget } = params;
    const candidates = buildCandidateQueue(classification);
    const headers = buildUpstreamHeaders(req, reqUrl, options?.apiKey);

    let lastFailureMessage = "All candidate Gemini upstream models failed";

    for (const candidateModel of candidates) {
      let acquiredHalfOpen = false;
      const preCheck = router.getCircuitStore()[candidateModel];
      if (preCheck && getEffectiveCircuitState(preCheck) === "half-open") {
        let leaseGranted = false;
        updateCircuitStore(router, (store) => {
          const leaseRes = tryAcquireHalfOpenLease(store, candidateModel, 30_000);
          leaseGranted = leaseRes.acquired;
          return leaseRes.store;
        });
        if (!leaseGranted) {
          log("info", "proxy_half_open_busy_skip", { model: candidateModel });
          continue;
        }
        acquiredHalfOpen = true;
      }

      const target = buildTarget(candidateModel);
      const abortController = new AbortController();
      let timedOut = false;
      let clientDisconnected = false;

      const timeoutId =
        upstreamTimeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              abortController.abort(
                new Error(`Upstream timeout after ${upstreamTimeoutMs}ms`)
              );
            }, upstreamTimeoutMs)
          : undefined;

      const onClientClose = () => {
        if (!res.writableFinished) {
          clientDisconnected = true;
          abortController.abort(new Error("Client closed connection"));
        }
      };
      res.on("close", onClientClose);

      const clearConnectTimeout = () => {
        if (timeoutId) clearTimeout(timeoutId);
      };

      const clearAttemptTimer = () => {
        if (timeoutId) clearTimeout(timeoutId);
        res.off("close", onClientClose);
      };

      try {
        const upstreamRes = await fetchFn(target.url, {
          method: "POST",
          headers,
          body: target.body,
          signal: abortController.signal,
        });

        if (RETRYABLE_UPSTREAM_STATUSES.has(upstreamRes.status)) {
          lastFailureMessage = `Upstream returned HTTP ${upstreamRes.status} for ${candidateModel}`;
          await upstreamRes.body?.cancel().catch(() => {});
          clearAttemptTimer();

          updateCircuitStore(router, (store) =>
            recordModelFailure(store, candidateModel, lastFailureMessage, {
              failureThreshold: prefs.fallback.circuitFailureThreshold,
              cooldownMs: prefs.fallback.circuitCooldownMs,
            })
          );

          log("warn", "proxy_upstream_retry", {
            model: candidateModel,
            status: upstreamRes.status,
            message: redactSecrets(lastFailureMessage),
          });
          continue;
        }

        if (upstreamRes.ok) {
          updateCircuitStore(router, (store) =>
            recordModelSuccess(store, candidateModel)
          );
        } else if (acquiredHalfOpen) {
          updateCircuitStore(router, (store) =>
            releaseHalfOpenLease(store, candidateModel)
          );
        }

        return {
          ok: true,
          candidateModel,
          upstreamRes,
          abortController,
          clearConnectTimeout,
          clearAttemptTimer,
        };
      } catch (err) {
        clearAttemptTimer();
        if (clientDisconnected) {
          if (acquiredHalfOpen) {
            updateCircuitStore(router, (store) =>
              releaseHalfOpenLease(store, candidateModel)
            );
          }
          return { ok: false };
        }
        const rawMsg =
          timedOut
            ? `Upstream timeout after ${upstreamTimeoutMs}ms`
            : err instanceof Error
              ? err.message
              : String(err);
        lastFailureMessage = redactSecrets(rawMsg);

        updateCircuitStore(router, (store) =>
          recordModelFailure(store, candidateModel, lastFailureMessage, {
            failureThreshold: prefs.fallback.circuitFailureThreshold,
            cooldownMs: prefs.fallback.circuitCooldownMs,
          })
        );

        log("warn", "proxy_upstream_network_error", {
          model: candidateModel,
          error: lastFailureMessage,
        });
      }
    }

    errorsTotal += 1;
    log("error", "proxy_upstream_exhausted", {
      selectedModel: classification.selectedModel,
      message: redactSecrets(lastFailureMessage),
    });
    sendGeminiError(res, 502, "UNAVAILABLE", lastFailureMessage);
    return { ok: false };
  }

  async function classifyForProxy(params: {
    prompt: string;
    sessionId?: string;
    explicitOverride?: { model?: string; tier?: string };
    res: http.ServerResponse;
  }): Promise<ClassificationResult | null> {
    const { prompt, sessionId, explicitOverride, res } = params;
    try {
      const apiCatalog = getCatalogForSource(
        "gemini-api",
        router.getModelCache()?.models
      );
      const classification = await router.classify(
        { prompt, sessionId, explicitOverride },
        { recordTelemetry: false, catalogOverride: apiCatalog, ignoreQuota: true }
      );
      if (classification.budgetAction === "blocked") {
        errorsTotal += 1;
        sendGeminiError(
          res,
          429,
          "RESOURCE_EXHAUSTED",
          "Request blocked by Gemini Router budget policy"
        );
        return null;
      }
      return classification;
    } catch (err) {
      errorsTotal += 1;
      const errMessage = redactSecrets(
        err instanceof Error ? err.message : String(err)
      );
      if (isBudgetExceededError(err)) {
        sendGeminiError(res, 429, "RESOURCE_EXHAUSTED", errMessage);
        return null;
      }
      if (isPolicyError(err)) {
        sendGeminiError(res, 400, "INVALID_ARGUMENT", errMessage);
        return null;
      }
      log("error", "proxy_classification_failed", { error: errMessage });
      sendGeminiError(res, 500, "INTERNAL", errMessage);
      return null;
    }
  }

  async function handleModelAction(params: {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    reqUrl: URL;
    requestedModel: string;
    action: "generateContent" | "streamGenerateContent";
  }): Promise<void> {
    const { req, res, reqUrl, requestedModel, action } = params;
    const { parsed, rawText } = await readJsonRequestBody(req, maxBodyBytes);
    const prompt = extractPromptFromGenerateContentBody(parsed);
    const { sessionId, explicitOverride } = extractRoutingContext(req);
    const prefs = router.getPreferences();

    const classification = await classifyForProxy({
      prompt,
      sessionId,
      explicitOverride,
      res,
    });
    if (!classification) return;

    const cascade = await executeUpstreamCascade({
      req,
      res,
      reqUrl,
      classification,
      prefs,
      buildTarget: (candidateModel) => ({
        url: `${upstreamBaseUrl}/v1beta/models/${encodeURIComponent(candidateModel)}:${action}${reqUrl.search}`,
        body: rawText,
      }),
    });

    if (!cascade.ok) {
      if (!res.writableFinished && res.headersSent === false) {
        // Already responded or client disconnected
      }
      if (res.statusCode === 502) {
        recordRouteTelemetry({
          classification,
          executedModel: classification.selectedModel,
          sessionId,
          status: "failed",
        });
      }
      return;
    }

    const { candidateModel, upstreamRes, clearConnectTimeout, clearAttemptTimer } = cascade;
    const routerHeaders = buildRouterResponseHeaders(
      classification,
      candidateModel,
      requestedModel
    );

    if (upstreamRes.ok) {
      requestsTotal += 1;
      requestsByModel[candidateModel] =
        (requestsByModel[candidateModel] ?? 0) + 1;
      if (candidateModel !== classification.selectedModel) {
        fallbacksTotal += 1;
      }
    } else {
      errorsTotal += 1;
    }

    if (action === "streamGenerateContent" && upstreamRes.ok) {
      // Upstream headers received; do not cap long streams with initial TTFB connect timeout
      clearConnectTimeout();

      const upstreamContentType = upstreamRes.headers.get("content-type");
      const contentType =
        upstreamContentType &&
        !upstreamContentType.toLowerCase().startsWith("text/plain")
          ? upstreamContentType
          : "text/event-stream; charset=utf-8";

      res.writeHead(upstreamRes.status, {
        "Content-Type": contentType,
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        ...routerHeaders,
      });

      let streamUsage: ParsedUsage | undefined;
      let streamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        if (upstreamRes.body) {
          streamReader = upstreamRes.body.getReader();
          const decoder = new TextDecoder();
          let sseLineBuffer = "";
          try {
            while (true) {
              const { done, value } = await streamReader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                if (!res.writableEnded && !res.destroyed) {
                  const canWrite = res.write(value);
                  if (!canWrite) {
                    await new Promise<void>((resolve) => {
                      const onReady = () => {
                        res.off("drain", onReady);
                        res.off("close", onReady);
                        resolve();
                      };
                      res.once("drain", onReady);
                      res.once("close", onReady);
                    });
                  }
                }
                sseLineBuffer += decoder.decode(value, { stream: true });
                const lines = sseLineBuffer.split(/\r?\n/);
                const tail = lines.pop() ?? "";
                sseLineBuffer = tail.length > 262_144 ? tail.slice(-262_144) : tail;
                if (lines.length > 0) {
                  const parsedUsage = tryExtractUsageFromSseBuffer(lines.join("\n"));
                  if (parsedUsage) {
                    streamUsage = parsedUsage;
                  }
                }
              }
            }
            sseLineBuffer += decoder.decode();
            if (sseLineBuffer.trim().length > 0) {
              const finalUsage = tryExtractUsageFromSseBuffer(sseLineBuffer);
              if (finalUsage) {
                streamUsage = finalUsage;
              }
            }
          } finally {
            streamReader.releaseLock();
          }
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
        recordRouteTelemetry({
          classification,
          executedModel: candidateModel,
          sessionId,
          status: "success",
          usage: streamUsage,
        });
      } catch (err) {
        errorsTotal += 1;
        await streamReader?.cancel().catch(() => {});
        log("warn", "proxy_stream_interrupted", {
          model: candidateModel,
          error: redactSecrets(err instanceof Error ? err.message : String(err)),
        });
        recordRouteTelemetry({
          classification,
          executedModel: candidateModel,
          sessionId,
          status: "failed",
          usage: streamUsage,
        });
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      } finally {
        clearAttemptTimer();
      }
      return;
    }

    let responseText = "";
    try {
      responseText = await upstreamRes.text();
    } finally {
      clearAttemptTimer();
    }

    const upstreamContentType =
      upstreamRes.headers.get("content-type") ?? "application/json; charset=utf-8";

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(responseText);
    } catch {
      parsedPayload = undefined;
    }
    const usage = parseUsageFromPayload(parsedPayload);

    recordRouteTelemetry({
      classification,
      executedModel: candidateModel,
      sessionId,
      status: upstreamRes.ok ? "success" : "failed",
      usage,
    });

    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(upstreamRes.status, {
        "Content-Type": upstreamContentType,
        ...routerHeaders,
      });
      res.end(responseText);
    }
  }

  async function handleInteractions(params: {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    reqUrl: URL;
  }): Promise<void> {
    const { req, res, reqUrl } = params;
    const { parsed } = await readJsonRequestBody(req, maxBodyBytes);
    const requestedModel =
      typeof parsed.model === "string" && parsed.model.trim()
        ? parsed.model.trim()
        : "auto";
    const prompt = extractPromptFromInteractionsBody(parsed);
    const { sessionId, explicitOverride } = extractRoutingContext(req);
    const prefs = router.getPreferences();

    const classification = await classifyForProxy({
      prompt,
      sessionId,
      explicitOverride,
      res,
    });
    if (!classification) return;

    const cascade = await executeUpstreamCascade({
      req,
      res,
      reqUrl,
      classification,
      prefs,
      buildTarget: (candidateModel) => ({
        url: `${upstreamBaseUrl}/v1beta/interactions${reqUrl.search}`,
        body: JSON.stringify({ ...parsed, model: candidateModel }),
      }),
    });

    if (!cascade.ok) {
      if (res.statusCode === 502) {
        recordRouteTelemetry({
          classification,
          executedModel: classification.selectedModel,
          sessionId,
          status: "failed",
        });
      }
      return;
    }

    const { candidateModel, upstreamRes, clearAttemptTimer } = cascade;
    const routerHeaders = buildRouterResponseHeaders(
      classification,
      candidateModel,
      requestedModel
    );

    if (upstreamRes.ok) {
      requestsTotal += 1;
      requestsByModel[candidateModel] =
        (requestsByModel[candidateModel] ?? 0) + 1;
      if (candidateModel !== classification.selectedModel) {
        fallbacksTotal += 1;
      }
    } else {
      errorsTotal += 1;
    }

    let responseText = "";
    try {
      responseText = await upstreamRes.text();
    } finally {
      clearAttemptTimer();
    }

    const upstreamContentType =
      upstreamRes.headers.get("content-type") ?? "application/json; charset=utf-8";

    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(responseText);
    } catch {
      parsedPayload = undefined;
    }
    const usage = parseUsageFromPayload(parsedPayload);

    recordRouteTelemetry({
      classification,
      executedModel: candidateModel,
      sessionId,
      status: upstreamRes.ok ? "success" : "failed",
      usage,
    });

    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(upstreamRes.status, {
        "Content-Type": upstreamContentType,
        ...routerHeaders,
      });
      res.end(responseText);
    }
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();

    try {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = reqUrl.pathname;

      if (method === "GET" && pathname === "/healthz") {
        const snapshot = getMetrics();
        const activeCatalog = router.getActiveCatalog();
        const prefs = router.getPreferences();
        sendJson(res, 200, {
          status: "ok",
          version: PROXY_VERSION,
          uptimeSec: snapshot.uptimeSec,
          catalogSource: prefs.catalogSource ?? "antigravity",
          modelsCount: Object.keys(activeCatalog).length,
          usage: router.getUsageSnapshot(),
          circuits: projectEffectiveCircuits(router.getCircuitStore()),
          budget: readBudgetLedger(router),
        });
        return;
      }

      if (method === "GET" && pathname === "/metrics") {
        const snapshot = getMetrics();
        const circuits = projectEffectiveCircuits(router.getCircuitStore());
        const wantsJson =
          req.headers.accept?.includes("application/json") ||
          reqUrl.searchParams.get("format") === "json";

        if (wantsJson) {
          sendJson(res, 200, { ...snapshot, circuits });
          return;
        }

        const text = formatPrometheusMetrics(snapshot, circuits);
        res.writeHead(200, {
          "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        });
        res.end(text);
        return;
      }

      if (method === "POST") {
        const modelActionMatch = pathname.match(
          /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/
        );
        if (modelActionMatch) {
          let requestedModel: string;
          try {
            requestedModel = decodeURIComponent(modelActionMatch[1]!);
          } catch {
            errorsTotal += 1;
            sendGeminiError(
              res,
              400,
              "INVALID_ARGUMENT",
              "Malformed percent-encoded model name in request path"
            );
            return;
          }
          const action = modelActionMatch[2] as
            | "generateContent"
            | "streamGenerateContent";
          await handleModelAction({
            req,
            res,
            reqUrl,
            requestedModel,
            action,
          });
          return;
        }

        if (pathname === "/v1beta/interactions") {
          await handleInteractions({ req, res, reqUrl });
          return;
        }
      }

      sendGeminiError(
        res,
        404,
        "NOT_FOUND",
        `Unknown route: ${method} ${pathname}`
      );
    } catch (err) {
      if (err instanceof RequestBodyError) {
        errorsTotal += 1;
        sendGeminiError(
          res,
          err.statusCode,
          err.statusCode === 413 ? "RESOURCE_EXHAUSTED" : "INVALID_ARGUMENT",
          err.message
        );
        return;
      }
      if (err instanceof TypeError || err instanceof URIError) {
        errorsTotal += 1;
        sendGeminiError(res, 400, "INVALID_ARGUMENT", "Malformed request URL");
        return;
      }
      errorsTotal += 1;
      const safeMsg = redactSecrets(
        err instanceof Error ? err.message : String(err)
      );
      log("error", "proxy_unhandled_error", {
        method,
        path: redactSecrets(req.url ?? "/"),
        error: safeMsg,
      });
      sendGeminiError(res, 500, "INTERNAL", safeMsg);
    }
  });

  return { server, router, getMetrics };
}

interface CliOptions {
  port: number;
  host: string;
  dataDir?: string;
  upstreamBaseUrl?: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  let portRaw = process.env.GEMINI_ROUTER_PROXY_PORT;
  let host =
    process.env.GEMINI_ROUTER_PROXY_HOST?.trim() || DEFAULT_PROXY_HOST;
  let dataDir: string | undefined;
  let upstreamBaseUrl: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--port" && argv[i + 1]) {
      portRaw = argv[++i];
    } else if (arg.startsWith("--port=")) {
      portRaw = arg.slice("--port=".length);
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[++i]!;
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--upstream" && argv[i + 1]) {
      upstreamBaseUrl = argv[++i];
    } else if (arg.startsWith("--upstream=")) {
      upstreamBaseUrl = arg.slice("--upstream=".length);
    }
  }

  const parsedPort = portRaw ? Number(portRaw) : DEFAULT_PROXY_PORT;
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_PROXY_PORT;

  return {
    port,
    host: host.trim() || DEFAULT_PROXY_HOST,
    dataDir,
    upstreamBaseUrl,
  };
}

function isEntrypointModule(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    const resolvedArgv = fs.realpathSync(path.resolve(argv1));
    const resolvedSelf = fs.realpathSync(fileURLToPath(import.meta.url));
    if (process.platform === "win32") {
      return resolvedArgv.toLowerCase() === resolvedSelf.toLowerCase();
    }
    return resolvedArgv === resolvedSelf;
  } catch {
    return false;
  }
}

async function runCli(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const { server } = createRouterProxyServer({
    dataDir: cli.dataDir,
    upstreamBaseUrl: cli.upstreamBaseUrl,
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    log("info", "proxy_shutdown", { signal });
    server.close(() => {
      process.exit(0);
    });
    server.closeIdleConnections?.();
    const forceTimer = setTimeout(() => process.exit(0), 5_000);
    forceTimer.unref();
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(cli.port, cli.host, () => {
      server.off("error", reject);
      const addr = server.address();
      const boundPort =
        addr && typeof addr === "object" ? addr.port : cli.port;
      log("info", "proxy_listening", {
        host: cli.host,
        port: boundPort,
      });
      resolve();
    });
  });
}

if (isEntrypointModule()) {
  runCli().catch((err) => {
    const safeMsg = redactSecrets(
      err instanceof Error ? err.message : String(err)
    );
    log("error", "proxy_fatal", { error: safeMsg });
    process.stderr.write(`Gemini Router proxy fatal error: ${safeMsg}\n`);
    process.exit(1);
  });
}
