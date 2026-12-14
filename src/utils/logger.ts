export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_GOOGLE_KEY]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED_API_KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [REDACTED_TOKEN]"],
  [/(x-goog-api-key\s*[:=]\s*)\S+/gi, "$1[REDACTED_KEY]"],
  [/([?&](?:key|api_key|token|access_token)=)[^&\s#]+/gi, "$1[REDACTED]"],
  [
    /((?:password|passwd|secret|api[_-]?key|auth[_-]?token|refresh[_-]?token|client[_-]?secret)\s*[:=]\s*["']?)[^\s"',;}\]]+/gi,
    "$1[REDACTED]",
  ],
];

export function redactSecrets(input: string): string {
  if (!input) return input;
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[MAX_DEPTH]";
  if (typeof value === "string") {
    return redactSecrets(value);
  }
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "undefined"
  ) {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSecrets(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        k.toLowerCase().includes("apikey") ||
        k.toLowerCase() === "key" ||
        k.toLowerCase() === "authorization" ||
        k.toLowerCase() === "x-goog-api-key"
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return redactSecrets(String(value));
}

function getConfiguredLevel(): LogLevel {
  const raw = (process.env.GEMINI_ROUTER_LOG_LEVEL ?? "warn").trim().toLowerCase();
  if (
    raw === "debug" ||
    raw === "info" ||
    raw === "warn" ||
    raw === "error" ||
    raw === "silent"
  ) {
    return raw;
  }
  return "warn";
}

export function log(
  level: Exclude<LogLevel, "silent">,
  event: string,
  fields?: Record<string, unknown>
): void {
  const minLevel = getConfiguredLevel();
  if (LEVEL_RANK[level] < LEVEL_RANK[minLevel]) {
    return;
  }
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    event: redactSecrets(event),
  };
  if (fields) {
    const sanitized = sanitizeLogValue(fields);
    if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
      Object.assign(entry, sanitized);
    }
  }
  try {
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  } catch {
    // Ignore stderr write errors in restricted environments
  }
}
