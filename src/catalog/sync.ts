import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  CatalogSource,
  LiveUsageSnapshot,
  ModelCacheSnapshot,
  ModelSpec,
  QuotaBucket,
  QuotaGroup,
  ThinkingLevel,
} from "../types.js";
import { log, redactSecrets } from "../utils/logger.js";
import { inferModelSpec } from "./models.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_MODEL_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const DEFAULT_USAGE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export type ExecFileFn = (
  file: string,
  args: string[],
  options: { timeout?: number; windowsHide?: boolean }
) => Promise<{ stdout: string; stderr: string }>;

const EFFORT_SUFFIX_REGEX = /-(minimal|low|medium|high|xhigh)$/i;
const EFFORT_PARENS_REGEX = /\s+\((Minimal|Low|Medium|High|XHigh)\)\s*$/i;
const IGNORED_API_MODEL_REGEX =
  /gemini-(1\.0|1\.5|2\.0|2\.5)-|embedding|imagen|veo|tts|transcribe|live|nano-banana|omni|decision/i;

export function isCacheStale(
  isoTimestamp?: string,
  ttlMs: number = DEFAULT_MODEL_CACHE_TTL_MS,
  nowMs: number = Date.now()
): boolean {
  if (!isoTimestamp) return true;
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed >= ttlMs;
}

/**
 * Parses raw `agy models` stdout into deduplicated base ModelSpec entries,
 * grouping effort variants (`-low`, `-medium`, `-high`, `-xhigh`) onto each
 * base model while preserving orchestrators and partner models distinctly.
 */
export function parseAgyModelsOutput(stdout: string): ModelSpec[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^fetching\b/i.test(l) && !/^usage/i.test(l));

  const grouped = new Map<
    string,
    {
      baseDisplayName: string;
      variants: Partial<Record<ThinkingLevel, string>>;
      order: number;
    }
  >();

  let seq = 0;
  for (const line of lines) {
    // Expect `<model-id>\t<Display Name>` or `<model-id>  <Display Name>`
    const tabSplit = line.includes("\t")
      ? line.split(/\t+/)
      : line.split(/\s{2,}/);
    const rawId = tabSplit[0]?.trim();
    if (!rawId || !/^[a-z0-9][a-z0-9._-]+$/i.test(rawId)) {
      continue;
    }
    const rawName = (tabSplit[1] ?? rawId).trim();

    let baseId = rawId.toLowerCase();
    let effort: ThinkingLevel | undefined;

    const suffixMatch = baseId.match(EFFORT_SUFFIX_REGEX);
    if (suffixMatch) {
      effort = suffixMatch[1]!.toLowerCase() as ThinkingLevel;
      baseId = baseId.slice(0, -suffixMatch[0].length);
    } else if (baseId.includes("orchestrator")) {
      effort = baseId.endsWith("argon") ? "medium" : "high";
    }

    const cleanedDisplay = rawName
      .replace(EFFORT_PARENS_REGEX, "")
      .replace(/[()]+/g, " ")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    let entry = grouped.get(baseId);
    if (!entry) {
      entry = {
        baseDisplayName: cleanedDisplay || rawId,
        variants: {},
        order: seq++,
      };
      grouped.set(baseId, entry);
    }

    if (effort) {
      entry.variants[effort] = rawId;
    }
  }

  const results: ModelSpec[] = [];
  for (const [baseId, data] of grouped.entries()) {
    const spec = inferModelSpec(
      baseId,
      data.baseDisplayName,
      data.variants,
      "antigravity"
    );
    results.push(spec);
  }
  return results;
}

function classifyQuotaGroup(label: string): QuotaGroup {
  const lower = label.toLowerCase();
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("claude") || lower.includes("gpt") || lower.includes("anthropic") || lower.includes("openai")) {
    return "claude_gpt";
  }
  return "other";
}

/**
 * Parses `agy usage` TSV output into structured provider QuotaBuckets.
 */
export function parseAgyUsageOutput(stdout: string): QuotaBucket[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const byLabel = new Map<string, QuotaBucket>();

  for (const line of lines) {
    const parts = line.includes("\t")
      ? line.split(/\t+/)
      : line.split(/\s{2,}/);
    if (parts.length < 3) continue;

    const label = parts[0]!.trim();
    const metric = parts[1]!.trim().toLowerCase();
    const rawVal = parts[2]!.trim();
    const resetAt = parts[3]?.trim() || undefined;

    const group = classifyQuotaGroup(label);
    let bucket = byLabel.get(label);
    if (!bucket) {
      bucket = {
        group,
        label,
        weeklyRemainingPercent: null,
        fiveHourRemainingPercent: null,
        fiveHourDisabled: false,
        exhausted: false,
      };
      byLabel.set(label, bucket);
    }

    const pctMatch = rawVal.match(/^(\d+(?:\.\d+)?)%$/);
    const pct = pctMatch ? Number(pctMatch[1]) : null;
    const isDisabled = rawVal.toLowerCase() === "disabled";

    if (metric.includes("weekly")) {
      bucket.weeklyRemainingPercent = pct;
      if (resetAt) bucket.weeklyResetAt = resetAt;
    } else if (metric.includes("five hour") || metric.includes("5 hour") || metric.includes("5h")) {
      bucket.fiveHourRemainingPercent = pct;
      bucket.fiveHourDisabled = isDisabled;
      if (resetAt) bucket.fiveHourResetAt = resetAt;
    }
  }

  for (const bucket of byLabel.values()) {
    bucket.exhausted =
      bucket.weeklyRemainingPercent === 0 ||
      bucket.fiveHourRemainingPercent === 0 ||
      bucket.fiveHourDisabled === true;
  }

  return Array.from(byLabel.values());
}

/**
 * Parses Gemini Developer API `GET /v1beta/models` payload into active ModelSpec items,
 * filtering out deprecated (`1.5`/`2.0`/`2.5`) and non-text utility endpoints.
 */
export function parseGeminiApiModelsResponse(payload: unknown): ModelSpec[] {
  if (!payload || typeof payload !== "object") return [];
  const modelsArr = (payload as { models?: unknown }).models;
  if (!Array.isArray(modelsArr)) return [];

  const specs: ModelSpec[] = [];
  for (const item of modelsArr) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const rawName = typeof m.name === "string" ? m.name : "";
    const id = rawName.replace(/^models\//, "").trim().toLowerCase();
    if (!id || IGNORED_API_MODEL_REGEX.test(id)) continue;

    const supportedMethods = Array.isArray(m.supportedGenerationMethods)
      ? m.supportedGenerationMethods.filter((s): s is string => typeof s === "string")
      : [];
    if (
      supportedMethods.length > 0 &&
      !supportedMethods.includes("generateContent") &&
      !supportedMethods.includes("createInteraction")
    ) {
      continue;
    }

    const displayName =
      typeof m.displayName === "string" && m.displayName.trim()
        ? m.displayName.trim()
        : id;
    const spec = inferModelSpec(id, displayName, undefined, "gemini-api");
    if (typeof m.inputTokenLimit === "number" && Number.isFinite(m.inputTokenLimit) && m.inputTokenLimit > 0) {
      spec.contextWindow = m.inputTokenLimit;
    }
    if (typeof m.outputTokenLimit === "number" && Number.isFinite(m.outputTokenLimit) && m.outputTokenLimit > 0) {
      spec.maxOutputTokens = m.outputTokenLimit;
    }
    specs.push(spec);
  }

  return specs;
}

const defaultExecFile: ExecFileFn = (file, args, options) =>
  execFileAsync(file, args, options);

export async function syncLiveModels(options: {
  source: CatalogSource;
  apiKey?: string;
  execFileFn?: ExecFileFn;
  fetchFn?: typeof fetch;
}): Promise<ModelCacheSnapshot | null> {
  const exec = options.execFileFn ?? defaultExecFile;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const collected = new Map<string, ModelSpec>();

  if (options.source === "antigravity" || options.source === "all") {
    try {
      const { stdout } = await exec("agy", ["models"], {
        timeout: 15_000,
        windowsHide: true,
      });
      for (const spec of parseAgyModelsOutput(stdout)) {
        collected.set(spec.id, spec);
      }
    } catch (err) {
      log("warn", "agy_models_sync_failed", {
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  const resolvedApiKey =
    options.apiKey ?? (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  if (
    (options.source === "gemini-api" || options.source === "all") &&
    resolvedApiKey
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetchImpl(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
        {
          headers: { "x-goog-api-key": resolvedApiKey },
          signal: controller.signal,
        }
      );
      if (res.ok) {
        const json = await res.json();
        for (const spec of parseGeminiApiModelsResponse(json)) {
          if (!collected.has(spec.id) || options.source === "gemini-api") {
            collected.set(spec.id, spec);
          }
        }
      }
    } catch (err) {
      log("warn", "gemini_api_models_sync_failed", {
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  if (collected.size === 0) {
    return null;
  }

  return {
    schemaVersion: 1,
    fetchedAt: new Date().toISOString(),
    source: options.source,
    models: Array.from(collected.values()),
  };
}

export async function syncLiveUsage(options?: {
  execFileFn?: ExecFileFn;
}): Promise<LiveUsageSnapshot | null> {
  const exec = options?.execFileFn ?? defaultExecFile;
  try {
    const { stdout } = await exec("agy", ["usage"], {
      timeout: 12_000,
      windowsHide: true,
    });
    const buckets = parseAgyUsageOutput(stdout);
    if (buckets.length === 0) {
      return null;
    }
    return {
      fetchedAt: new Date().toISOString(),
      source: "agy-cli",
      buckets,
    };
  } catch (err) {
    log("warn", "agy_usage_sync_failed", {
      error: redactSecrets(err instanceof Error ? err.message : String(err)),
    });
    return null;
  }
}
