const FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "toLocaleString",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const SAFE_SESSION_ID_REGEX = /^[a-zA-Z0-9._:@-]{1,128}$/;

export function isSafeKey(key: string): boolean {
  if (!key || typeof key !== "string") return false;
  return !FORBIDDEN_KEYS.has(key);
}

export function sanitizeSessionId(raw?: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_SESSION_ID_REGEX.test(trimmed) || !isSafeKey(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function rejectUnexpandedEnvPath(val?: string): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  if (/\$\{[^}]+\}/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
