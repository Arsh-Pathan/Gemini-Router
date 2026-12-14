import {
  resolveModelIdentifier,
  resolveTierIdentifier,
} from "../catalog/models.js";
import type {
  GeminiModelId,
  ModelSpec,
  OverrideRule,
  OverrideSource,
  OverrideStoreData,
  ParsedInlineOverride,
  RoutingTier,
  ThinkingLevel,
} from "../types.js";
import { sanitizeSessionId } from "../utils/security.js";

const VALID_THINKING: ReadonlySet<ThinkingLevel> = new Set<ThinkingLevel>([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const DIRECTIVE_STICKY_REGEX =
  /@(model|tier|thinking|route):([a-zA-Z0-9._-]+)(?=\s|$)/y;

function isHorizontalSpace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

function countBackticks(input: string, start: number): number {
  let count = 0;
  while (start + count < input.length && input[start + count] === "`") {
    count++;
  }
  return count;
}

function findLineEnd(input: string, start: number): number {
  const nl = input.indexOf("\n", start);
  return nl === -1 ? input.length : nl + 1;
}

function findClosingInlineBackticks(
  input: string,
  from: number,
  tickLen: number
): number {
  let idx = from;
  while (idx < input.length) {
    const pos = input.indexOf("`", idx);
    if (pos === -1) return -1;
    const runLen = countBackticks(input, pos);
    if (runLen === tickLen) {
      return pos + runLen;
    }
    idx = pos + runLen;
  }
  return -1;
}

function isExpiredRule(rule: OverrideRule | null | undefined): boolean {
  if (!rule?.expiresAt) return false;
  const parsed = Date.parse(rule.expiresAt);
  return !Number.isNaN(parsed) && parsed < Date.now();
}

/**
 * Linear-time parser for inline routing directives outside fenced code blocks
 * and inline code spans. Strips only matched directives and at most one adjacent
 * horizontal space, preserving all newlines and indentation byte-for-byte.
 */
export function parseInlineDirectives(
  prompt: string,
  catalog?: Record<string, ModelSpec>
): ParsedInlineOverride {
  const rawDirectives: string[] = [];
  let forceAuto = false;
  let model: GeminiModelId | undefined;
  let tier: RoutingTier | undefined;
  let thinkingLevel: ThinkingLevel | undefined;
  let substitutionNotice: string | undefined;

  const out: string[] = [];
  const failedInlineLengths = new Set<number>();

  let i = 0;
  let onlyHorizontalWsOnLine = true;
  let fenceLen = 0;

  while (i < prompt.length) {
    if (fenceLen > 0) {
      const lineEnd = findLineEnd(prompt, i);
      let scan = i;
      while (scan < lineEnd && isHorizontalSpace(prompt[scan])) {
        scan++;
      }
      const runLen = countBackticks(prompt, scan);
      if (runLen >= fenceLen) {
        let tail = scan + runLen;
        while (
          tail < lineEnd &&
          (isHorizontalSpace(prompt[tail]) || prompt[tail] === "\r" || prompt[tail] === "\n")
        ) {
          tail++;
        }
        if (tail === lineEnd) {
          fenceLen = 0;
        }
      }
      out.push(prompt.slice(i, lineEnd));
      i = lineEnd;
      onlyHorizontalWsOnLine = true;
      continue;
    }

    const ch = prompt[i];
    if (ch === undefined) break;

    // Check for fenced code block opener at line start (ignoring leading spaces/tabs)
    if (onlyHorizontalWsOnLine && ch === "`") {
      const runLen = countBackticks(prompt, i);
      if (runLen >= 3) {
        const lineEnd = findLineEnd(prompt, i);
        const info = prompt.slice(i + runLen, lineEnd);
        if (!info.includes("`")) {
          fenceLen = runLen;
          out.push(prompt.slice(i, lineEnd));
          i = lineEnd;
          onlyHorizontalWsOnLine = true;
          continue;
        }
      }
    }

    // Inline code span outside fenced code blocks
    if (ch === "`") {
      const runLen = countBackticks(prompt, i);
      if (!failedInlineLengths.has(runLen)) {
        const closeEnd = findClosingInlineBackticks(prompt, i + runLen, runLen);
        if (closeEnd !== -1) {
          const span = prompt.slice(i, closeEnd);
          out.push(span);
          const lastNl = span.lastIndexOf("\n");
          if (lastNl !== -1) {
            onlyHorizontalWsOnLine = /^[ \t]*$/.test(span.slice(lastNl + 1));
          } else {
            onlyHorizontalWsOnLine = false;
          }
          i = closeEnd;
          continue;
        }
        failedInlineLengths.add(runLen);
      }
      out.push(prompt.slice(i, i + runLen));
      i += runLen;
      onlyHorizontalWsOnLine = false;
      continue;
    }

    // Potential inline directive bounded on left by start-of-string or whitespace
    if (ch === "@" && (i === 0 || isWhitespace(prompt[i - 1]))) {
      DIRECTIVE_STICKY_REGEX.lastIndex = i;
      const match = DIRECTIVE_STICKY_REGEX.exec(prompt);
      if (match) {
        const fullDirective = match[0];
        const kind = match[1]?.toLowerCase();
        const rawVal = match[2] ?? "";
        const lowerVal = rawVal.toLowerCase();

        let matched = false;

        if (kind === "route" && lowerVal === "auto") {
          forceAuto = true;
          model = undefined;
          tier = undefined;
          matched = true;
        } else if (kind === "model") {
          const res = resolveModelIdentifier(lowerVal, catalog);
          if (res.modelId) {
            model = res.modelId;
            forceAuto = false;
            matched = true;
          }
          if (res.substitutionNotice) {
            substitutionNotice = res.substitutionNotice;
          }
        } else if (kind === "tier") {
          const resolvedTier = resolveTierIdentifier(lowerVal);
          if (resolvedTier) {
            tier = resolvedTier;
            forceAuto = false;
            matched = true;
          }
        } else if (kind === "thinking") {
          if (VALID_THINKING.has(lowerVal as ThinkingLevel)) {
            thinkingLevel = lowerVal as ThinkingLevel;
            matched = true;
          }
        }

        if (matched) {
          rawDirectives.push(fullDirective);
          let nextIdx = i + fullDirective.length;
          const afterChar = prompt[nextIdx];

          if (isHorizontalSpace(afterChar)) {
            // Strip at most ONE trailing horizontal space
            nextIdx += 1;
          } else if (out.length > 0) {
            // No trailing horizontal space (e.g. before newline or EOF): strip at most ONE preceding horizontal space
            const lastChunk = out[out.length - 1] ?? "";
            const prevChar = lastChunk[lastChunk.length - 1];
            if (isHorizontalSpace(prevChar)) {
              if (lastChunk.length === 1) {
                out.pop();
              } else {
                out[out.length - 1] = lastChunk.slice(0, -1);
              }
            }
          }

          i = nextIdx;
          continue;
        }
      }
    }

    // Regular character emission (track line-start horizontal whitespace state)
    out.push(ch);
    if (ch === "\n") {
      onlyHorizontalWsOnLine = true;
    } else if (!isHorizontalSpace(ch)) {
      onlyHorizontalWsOnLine = false;
    }
    i++;
  }

  return {
    cleanedPrompt: out.join(""),
    forceAuto,
    model,
    tier,
    thinkingLevel,
    rawDirectives,
    substitutionNotice,
  };
}

export interface ResolvedOverride {
  model?: GeminiModelId;
  tier?: RoutingTier;
  thinkingLevel?: ThinkingLevel;
  source: OverrideSource;
  substitutionNotice?: string;
}

export function resolveEffectiveOverride(options: {
  inline: ParsedInlineOverride;
  explicitOverride?: {
    model?: string;
    tier?: string;
    thinkingLevel?: ThinkingLevel;
  };
  storeData: OverrideStoreData;
  sessionId?: string;
  catalog?: Record<string, ModelSpec>;
}): ResolvedOverride {
  const { inline, explicitOverride, storeData, sessionId, catalog } = options;

  if (inline.forceAuto) {
    return {
      source: "auto",
      thinkingLevel: inline.thinkingLevel,
    };
  }

  if (inline.model || inline.tier || inline.thinkingLevel) {
    return {
      model: inline.model,
      tier: inline.tier,
      thinkingLevel: inline.thinkingLevel,
      source: "inline",
      substitutionNotice: inline.substitutionNotice,
    };
  }

  if (
    explicitOverride &&
    (explicitOverride.model || explicitOverride.tier || explicitOverride.thinkingLevel)
  ) {
    const modelRes = explicitOverride.model
      ? resolveModelIdentifier(explicitOverride.model, catalog)
      : {};
    const tierRes = explicitOverride.tier
      ? resolveTierIdentifier(explicitOverride.tier)
      : undefined;

    if (modelRes.modelId || tierRes || explicitOverride.thinkingLevel) {
      return {
        model: modelRes.modelId,
        tier: tierRes,
        thinkingLevel: explicitOverride.thinkingLevel,
        source: "request",
        substitutionNotice: modelRes.substitutionNotice,
      };
    }
  }

  const sanitizedSid = sanitizeSessionId(sessionId);
  let sessionRule: OverrideRule | undefined;

  if (
    sanitizedSid &&
    Object.hasOwn(storeData.sessions, sanitizedSid) &&
    !isExpiredRule(storeData.sessions[sanitizedSid])
  ) {
    sessionRule = storeData.sessions[sanitizedSid];
  } else if (
    Object.hasOwn(storeData.sessions, "default") &&
    !isExpiredRule(storeData.sessions["default"])
  ) {
    sessionRule = storeData.sessions["default"];
  }

  if (
    sessionRule &&
    (sessionRule.model || sessionRule.tier || sessionRule.thinkingLevel)
  ) {
    return {
      model: sessionRule.model,
      tier: sessionRule.tier,
      thinkingLevel: sessionRule.thinkingLevel,
      source: "session",
    };
  }

  const globalRule = storeData.global;
  if (
    globalRule &&
    !isExpiredRule(globalRule) &&
    (globalRule.model || globalRule.tier || globalRule.thinkingLevel)
  ) {
    return {
      model: globalRule.model,
      tier: globalRule.tier,
      thinkingLevel: globalRule.thinkingLevel,
      source: "global",
    };
  }

  return { source: "auto" };
}
