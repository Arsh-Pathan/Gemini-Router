import {
  resolveModelIdentifier,
  resolveTierIdentifier,
} from "../catalog/models.js";
import type {
  GeminiModelId,
  OverrideRule,
  OverrideSource,
  OverrideStoreData,
  ParsedInlineOverride,
  RoutingTier,
  ThinkingLevel,
} from "../types.js";

const VALID_THINKING: ThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

const DIRECTIVE_REGEX =
  /(?:^|\s)(@(?:model|tier|thinking|route):([a-zA-Z0-9._-]+))(?=\s|$)/g;

export function parseInlineDirectives(prompt: string): ParsedInlineOverride {
  const rawDirectives: string[] = [];
  let forceAuto = false;
  let model: GeminiModelId | undefined;
  let tier: RoutingTier | undefined;
  let thinkingLevel: ThinkingLevel | undefined;
  let substitutionNotice: string | undefined;

  const cleanedPrompt = prompt
    .replace(DIRECTIVE_REGEX, (_match, fullDirective: string, value: string) => {
      rawDirectives.push(fullDirective);
      const lowerFull = fullDirective.toLowerCase();
      const lowerVal = value.toLowerCase();

      if (lowerFull.startsWith("@route:")) {
        if (lowerVal === "auto") {
          forceAuto = true;
          model = undefined;
          tier = undefined;
        }
        return " ";
      }

      if (lowerFull.startsWith("@model:")) {
        const res = resolveModelIdentifier(lowerVal);
        if (res.modelId) {
          model = res.modelId;
          forceAuto = false;
        }
        if (res.substitutionNotice) {
          substitutionNotice = res.substitutionNotice;
        }
        return " ";
      }

      if (lowerFull.startsWith("@tier:")) {
        const resolvedTier = resolveTierIdentifier(lowerVal);
        if (resolvedTier) {
          tier = resolvedTier;
          forceAuto = false;
        }
        return " ";
      }

      if (lowerFull.startsWith("@thinking:")) {
        if (VALID_THINKING.includes(lowerVal as ThinkingLevel)) {
          thinkingLevel = lowerVal as ThinkingLevel;
        }
        return " ";
      }

      return ` ${fullDirective} `;
    })
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return {
    cleanedPrompt,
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
}): ResolvedOverride {
  const { inline, explicitOverride, storeData, sessionId } = options;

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
      ? resolveModelIdentifier(explicitOverride.model)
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

  const sessionRule: OverrideRule | undefined = sessionId
    ? storeData.sessions[sessionId]
    : undefined;
  if (sessionRule && (sessionRule.model || sessionRule.tier || sessionRule.thinkingLevel)) {
    return {
      model: sessionRule.model,
      tier: sessionRule.tier,
      thinkingLevel: sessionRule.thinkingLevel,
      source: "session",
    };
  }

  const globalRule = storeData.global;
  if (globalRule && (globalRule.model || globalRule.tier || globalRule.thinkingLevel)) {
    return {
      model: globalRule.model,
      tier: globalRule.tier,
      thinkingLevel: globalRule.thinkingLevel,
      source: "global",
    };
  }

  return { source: "auto" };
}
